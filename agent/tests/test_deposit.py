"""Le dépôt du hub et le moteur qui le lit (plan 2026-12-06-releveur, tâches 4 et 5)."""

from __future__ import annotations

import gzip
import json
import sqlite3
import tracemalloc
from dataclasses import replace
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from nas_agent.catalog.ops import build_catalog
from nas_agent.deposit.caller import TOO_LARGE, DepositCaller
from nas_agent.deposit.model import MAX_STRING, Invalid, parse_survey, parse_vitals
from nas_agent.deposit.server import TooLarge, deposit_app, gunzip
from nas_agent.deposit.store import TOKEN_TTL_S, DepositStore
from nas_agent.dsm.gateway import DsmError, DsmNoAnswer, DsmUnreachable, DsmUnsupported
from nas_agent.engine import Engine, OpError
from nas_agent.history import HistoryStore
from nas_agent.releveur import releveur as rv
from nas_agent.releveur.reads import encode, personal_calls, read_list
from tests.conftest import FakeDsm, principal
from tests.real_nas import SynologyPages, nas_responses
from tests.test_releveur_program import fake_api, info_for

SECRET = "5e" * 32
OTHER = "0f" * 32
TEXT = "ab" * 32
BOOT = "5d0c3e0a-0000-4000-8000-000000000001"


class Clock:
    def __init__(self) -> None:
        self.t = 1_800_000_000.0

    def __call__(self) -> float:
        return self.t


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def store(tmp_path, clock):
    s = DepositStore(tmp_path / "deposit.db", clock=clock)
    yield s
    s.close()


def survey_body(seq=1, reads=None, boot=BOOT):
    return {"v": 1, "k": "survey", "b": boot, "n": seq, "h": TEXT, "r": reads or []}


def vitals_body(seq=1, samples=None, boot=BOOT):
    return {"v": 1, "k": "vitals", "b": boot, "n": seq, "h": TEXT, "s": samples or []}


# --- Jetons et secrets ---


def test_token_enrolls_a_secret_once(store):
    token = store.issue("nas00001")
    assert store.authenticate(SECRET, token) == ("nas00001", 204)
    assert store.authenticate(SECRET, None) == ("nas00001", 204)
    # Le même jeton rejoué avec un autre secret : refusé, le premier secret vaut toujours.
    assert store.authenticate(OTHER, token) == (None, 401)
    assert store.authenticate(SECRET, None) == ("nas00001", 204)


def test_unknown_secret_without_token_is_refused(store):
    store.issue("nas00001")
    assert store.authenticate(SECRET, None) == (None, 401)
    assert store.authenticate(SECRET, "x" * 43) == (None, 401)


def test_revoked_nas_is_told_so(store):
    token = store.issue("nas00001")
    store.authenticate(SECRET, token)
    store.revoke("nas00001")
    assert store.authenticate(SECRET, None) == (None, 403)


def test_showing_a_new_text_does_not_cut_the_running_releveur(store):
    """Revue du 2026-12-07 (B2) : l'ancien secret vaut tant que le nouveau jeton n'a pas servi."""
    store.authenticate(SECRET, store.issue("nas00001"))
    token = store.issue("nas00001")
    assert store.authenticate(SECRET, None) == ("nas00001", 204)
    # Le texte est recollé sur le même NAS : même secret, le jeton est consommé.
    assert store.authenticate(SECRET, token) == ("nas00001", 204)
    assert store.authenticate(OTHER, token) == (None, 401)


def test_a_new_text_on_a_nas_that_lost_its_secret_replaces_it(store):
    store.authenticate(SECRET, store.issue("nas00001"))
    token = store.issue("nas00001")
    assert store.authenticate(OTHER, token) == ("nas00001", 204)
    assert store.authenticate(OTHER, None) == ("nas00001", 204)
    assert store.authenticate(SECRET, None) == (None, 401)


def test_a_removed_nas_comes_back_under_another_id(store):
    """Revue du 2026-12-07 (B4) : un jeton neuf l'emporte sur un secret révoqué."""
    store.authenticate(SECRET, store.issue("nas00001"))
    store.revoke("nas00001")
    assert store.authenticate(SECRET, None) == (None, 403)
    token = store.issue("nas00002")
    assert store.authenticate(SECRET, token) == ("nas00002", 204)
    assert store.authenticate(SECRET, None) == ("nas00002", 204)


def test_adding_a_removed_nas_again_does_not_revive_its_old_secret(store):
    store.authenticate(SECRET, store.issue("nas00001"))
    store.revoke("nas00001")
    token = store.issue("nas00001")
    # Le releveur d'avant le retrait n'est pas repris sans le nouveau texte.
    assert store.authenticate(SECRET, None) == (None, 401)
    assert store.authenticate(SECRET, token) == ("nas00001", 204)


def test_an_enrollment_token_lives_one_day(store, clock):
    """Relecture de sécurité du 2026-12-07 : un jeton d'ajout qui traîne ne vaut pas pour
    toujours. Passé un jour, il faut afficher un nouveau texte."""
    token = store.issue("nas00001")
    clock.t += TOKEN_TTL_S + 1
    assert store.authenticate(SECRET, token) == (None, 401)
    fresh = store.issue("nas00001")
    clock.t += TOKEN_TTL_S - 1
    assert store.authenticate(SECRET, fresh) == ("nas00001", 204)
    # Un texte réaffiché pour un NAS déjà relié, jamais collé : au bout d'un jour, son jeton ne
    # permet plus de prendre la place du releveur en marche.
    stale = store.issue("nas00001")
    clock.t += TOKEN_TTL_S + 1
    assert store.authenticate(OTHER, stale) == (None, 401)
    assert store.authenticate(SECRET, None) == ("nas00001", 204)
    assert TOKEN_TTL_S == 24 * 3600


def test_replacing_the_secret_of_a_linked_nas_is_logged(store, caplog):
    with caplog.at_level("WARNING", logger="nas_agent.deposit"):
        store.authenticate(SECRET, store.issue("nas00001"))
        assert caplog.text == ""
        # Même NAS, même secret, nouveau texte : rien à signaler.
        store.authenticate(SECRET, store.issue("nas00001"))
        assert caplog.text == ""
        store.authenticate(OTHER, store.issue("nas00001"))
    assert "nas00001" in caplog.text and "replaced" in caplog.text
    assert SECRET not in caplog.text and OTHER not in caplog.text


def test_a_token_moves_a_nas_added_twice(store):
    store.authenticate(SECRET, store.issue("nas00001"))
    token = store.issue("nas00002")
    assert store.authenticate(SECRET, token) == ("nas00002", 204)
    # Le jeton d'un NAS retiré ne vaut plus rien.
    gone = store.issue("nas00003")
    store.revoke("nas00003")
    assert store.authenticate(OTHER, gone) == (None, 401)


def test_the_database_holds_no_token_nor_secret(store, tmp_path):
    token = store.issue("nas00001")
    store.authenticate(SECRET, token)
    raw = (tmp_path / "deposit.db").read_bytes()
    assert token.encode() not in raw and SECRET.encode() not in raw
    assert (tmp_path / "deposit.db").stat().st_mode & 0o077 == 0


# --- Ordre et cadence ---


def test_order_follows_the_counter_per_kind(store, clock):
    store.authenticate(SECRET, store.issue("nas00001"))
    assert store.accept("nas00001", parse_vitals(vitals_body(seq=10))) == 204
    clock.t += 30
    assert store.accept("nas00001", parse_vitals(vitals_body(seq=10))) == 409
    assert store.accept("nas00001", parse_vitals(vitals_body(seq=9))) == 409
    # Le relevé a son propre compteur : un relevé parti avant des constantes passe.
    assert store.accept("nas00001", parse_survey(survey_body(seq=5))) == 204
    # Nouveau démarrage du NAS : le compteur repart.
    assert store.accept("nas00001", parse_vitals(vitals_body(seq=1, boot=BOOT[:-1] + "2"))) == 204


def test_too_frequent_deposits_are_refused(store, clock):
    store.authenticate(SECRET, store.issue("nas00001"))
    assert store.accept("nas00001", parse_vitals(vitals_body(seq=1))) == 204
    clock.t += 5
    assert store.accept("nas00001", parse_vitals(vitals_body(seq=2))) == 429
    clock.t += 6
    assert store.accept("nas00001", parse_vitals(vitals_body(seq=3))) == 204


def test_slow_reads_stay_until_new_ones_arrive(store, clock):
    store.authenticate(SECRET, store.issue("nas00001"))
    slow = ["Core.Upgrade.Server", "check", 1, {}, 1, {"update": {"available": False}}]
    plain = ["Core.System", "info", 3, {}, 1, {"model": "DS420+"}]
    store.accept("nas00001", parse_survey(survey_body(seq=1, reads=[plain, slow])))
    clock.t += 600
    store.accept("nas00001", parse_survey(survey_body(seq=2, reads=[plain])))
    _at, survey = store.latest_survey("nas00001")
    assert {(r.api, r.method) for r in survey.reads} == {
        ("SYNO.Core.System", "info"),
        ("SYNO.Core.Upgrade.Server", "check"),
    }
    # Six heures plus tard, une lecture lente neuve remplace l'ancienne, sans doublon.
    clock.t += 21600
    newer = [*slow[:5], {"update": {"available": True}}]
    store.accept("nas00001", parse_survey(survey_body(seq=3, reads=[plain, newer])))
    _at, survey = store.latest_survey("nas00001")
    checks = [r.data for r in survey.reads if r.method == "check"]
    assert checks == [{"update": {"available": True}}]


def test_latest_survey_survives_a_restart(tmp_path, clock):
    first = DepositStore(tmp_path / "d.db", clock=clock)
    first.authenticate(SECRET, first.issue("nas00001"))
    first.accept(
        "nas00001", parse_survey(survey_body(reads=[["Core.System", "info", 3, {}, 1, {"a": 1}]]))
    )
    first.close()
    again = DepositStore(tmp_path / "d.db", clock=clock)
    _at, survey = again.latest_survey("nas00001")
    assert survey.reads[0].data == {"a": 1}
    assert again.text_of("nas00001") == TEXT


def test_slow_reads_never_pile_up_across_deposits(store, clock):
    """Un NAS pris qui varie les paramètres d'un appel lent ne fait pas grossir le relevé gardé."""
    store.authenticate(SECRET, store.issue("nas00001"))

    def slow(tag):
        return [["Core.Upgrade.Server", "check", 1, {"x": f"{tag}{i}"}, 1, {}] for i in range(64)]

    for seq, reads in enumerate([slow("a"), [], slow("b"), [], slow("c")], start=1):
        clock.t += 600
        assert store.accept("nas00001", parse_survey(survey_body(seq=seq, reads=reads))) == 204
    _at, survey = store.latest_survey("nas00001")
    assert len(survey.reads) == 64
    assert {r.params["x"][0] for r in survey.reads} == {"c"}


def test_one_deposit_holds_each_call_once_and_at_most_64_times():
    same = ["Core.System", "info", 3, {}, 1, {}]
    with pytest.raises(Invalid):
        parse_survey(survey_body(reads=[same, same]))
    many = [["Core.Share.Snapshot", "list", 1, {"name": f"s{i}"}, 1, {}] for i in range(65)]
    with pytest.raises(Invalid):
        parse_survey(survey_body(reads=many))
    assert len(parse_survey(survey_body(reads=many[:64])).reads) == 64


def test_personal_reads_are_never_kept_at_rest(tmp_path, clock):
    """Décision du 2026-12-07 (revue, C1) : les journaux et les comptes servent aux contrôles,
    en mémoire ; le hub n'en écrit rien sur son disque, donc rien dans ses sauvegardes."""
    assert personal_calls(build_catalog()) == {
        "SYNO.Core.CurrentConnection.get",
        "SYNO.Core.Group.Member.list",
        "SYNO.Core.SyslogClient.FileTransfer.get",
        "SYNO.Core.SyslogClient.Log.list",
        "SYNO.Core.User.list",
    }
    reads = [
        ["Core.System", "info", 3, {}, 1, {"model": "DS420+"}],
        [
            "Core.SyslogClient.Log",
            "list",
            1,
            {"logtype": "ftp"},
            1,
            {"items": [{"descr": "Bilan-Dupont.xlsx"}]},
        ],
        ["Core.User", "list", 1, {}, 1, {"users": [{"name": "alice.martin"}]}],
    ]
    path = tmp_path / "deposit.db"
    store = DepositStore(path, clock=clock)
    store.authenticate(SECRET, store.issue("nas00001"))
    assert store.accept("nas00001", parse_survey(survey_body(reads=reads))) == 204
    # En mémoire, tout est là : les contrôles se calculent.
    _at, live = store.latest_survey("nas00001")
    assert {r.method for r in live.reads} == {"info", "list"} and len(live.reads) == 3
    store.close()
    # Sur le disque, rien de personnel, ni en clair ni dans le relevé compressé.
    conn = sqlite3.connect(path)
    stored = gzip.decompress(conn.execute("SELECT body FROM survey").fetchone()[0]).decode()
    conn.close()
    assert "DS420+" in stored
    for private in ("Bilan-Dupont", "alice.martin", "SyslogClient", "Core.User"):
        assert private not in stored and private.encode() not in path.read_bytes()
    # Après un redémarrage du hub, ces lectures manquent jusqu'au relevé suivant.
    again = DepositStore(path, clock=clock)
    _at, kept = again.latest_survey("nas00001")
    assert [(r.api, r.method) for r in kept.reads] == [("SYNO.Core.System", "info")]
    again.close()


# --- Formes hostiles ---


@pytest.mark.parametrize(
    "body",
    [
        [],
        {**survey_body(), "v": 2},
        {**survey_body(), "k": "vitals"},
        {**survey_body(), "b": "x" * 100},
        {**survey_body(), "n": -1},
        {**survey_body(), "n": True},
        {**survey_body(), "h": "nothex"},
        survey_body(reads=[["Core.System", "info", 3, {}, 1]]),
        survey_body(reads=[["Core;rm -rf", "info", 3, {}, 1, {}]]),
        survey_body(reads=[["Core.System", "info", 3, {"a": [1]}, 1, {}]]),
        survey_body(reads=[["Core.System", "info", 3, {}, 0, "oops"]]),
        survey_body(reads=[["Core.System", "info", 3, {}, 1, {}]] * 1001),
    ],
)
def test_hostile_surveys_are_refused(body):
    with pytest.raises(Invalid):
        parse_survey(body)


def test_hostile_texts_are_truncated_and_depth_bounded():
    long = "A" * (MAX_STRING + 50)
    got = parse_survey(survey_body(reads=[["Core.System", "info", 3, {}, 1, {"log": long}]]))
    assert len(got.reads[0].data["log"]) == MAX_STRING
    deep: object = 1
    for _ in range(40):
        deep = [deep]
    with pytest.raises(Invalid):
        parse_survey(survey_body(reads=[["Core.System", "info", 3, {}, 1, deep]]))


def test_vitals_keep_known_metrics_only():
    got = parse_vitals(
        vitals_body(
            samples=[
                [3.5, [["cpu_pct", "", 12], ["rm -rf", "", 1], ["disk_read_bps", "sata1", 9.5]]]
            ]
        )
    )
    assert got.samples == ((3.5, (("cpu_pct", "", 12.0), ("disk_read_bps", "sata1", 9.5))),)
    with pytest.raises(Invalid):
        parse_vitals(vitals_body(samples=[[1, [["cpu_pct", "../x", 1]]]]))
    with pytest.raises(Invalid):
        parse_vitals(vitals_body(samples=[[1e9, []]]))


# --- L'adresse de dépôt ---


@pytest.fixture
def client(store, tmp_path, clock):
    history = HistoryStore(tmp_path / "history.db")
    app = deposit_app(store, lambda member: history if member == "nas00001" else None, clock=clock)
    with TestClient(app) as c:
        yield c, history
    history.close()


def post(c, kind, body, secret=SECRET, token=None, raw=None, encoding="gzip"):
    headers = {"Authorization": f"Fulmar {secret}", "Content-Encoding": encoding}
    if token:
        headers["Fulmar-Enroll"] = token
    data = raw if raw is not None else gzip.compress(json.dumps(body).encode())
    return c.post(f"/v1/{kind}", content=data, headers=headers).status_code


def test_first_deposit_enrolls_and_writes_history(client, store, clock):
    c, history = client
    token = store.issue("nas00001")
    samples = [[30.0, [["cpu_pct", "", 40]]], [0.0, [["cpu_pct", "", 60]]]]
    assert post(c, "vitals", vitals_body(samples=samples), token=token) == 204
    points = history.read("1m", datetime.fromtimestamp(clock.t - 3600, UTC))
    values = [p.avg for p in points[("cpu_pct", "")]]
    assert sorted(values) in ([40.0, 60.0], [50.0])
    clock.t += 30
    assert post(c, "vitals", vitals_body(seq=2)) == 204


def test_deposit_refusals(client, store):
    c, _ = client
    token = store.issue("nas00001")
    assert post(c, "vitals", vitals_body(), secret="nope") == 401
    assert post(c, "vitals", vitals_body()) == 401
    assert post(c, "survey", vitals_body(), token=token) == 400
    assert post(c, "vitals", vitals_body(), encoding="identity") == 415
    assert post(c, "vitals", None, raw=b"not gzip") == 400
    assert post(c, "other", vitals_body()) == 404


def test_too_soon_is_refused_before_reading_the_body(client, store, clock):
    c, _ = client
    store.authenticate(SECRET, store.issue("nas00001"))
    assert post(c, "vitals", vitals_body(seq=1)) == 204
    clock.t += 1
    # Un corps illisible : refusé pour la cadence, sans avoir été décodé.
    assert post(c, "vitals", None, raw=b"garbage") == 429


def test_a_refused_deposit_leaves_a_trace(client, store, clock, caplog):
    """Revue du 2026-12-07 (B7) : un NAS dont le relevé est refusé n'est pas un NAS éteint."""
    c, _ = client
    store.authenticate(SECRET, store.issue("nas00001"))
    assert store.last_refusal("nas00001") is None
    with caplog.at_level("WARNING", logger="nas_agent.deposit"):
        assert post(c, "survey", None, raw=gzip.compress(b" " * (5 * 1024 * 1024))) == 413
    assert store.last_refusal("nas00001") == ("survey", 413, clock.t)
    assert "nas00001" in caplog.text and "413" in caplog.text
    clock.t += 5
    assert post(c, "vitals", {"v": 1}) == 400
    assert store.last_refusal("nas00001") == ("vitals", 400, clock.t)
    # Un dépôt accepté de la même sorte efface la trace ; d'une autre sorte, non.
    assert post(c, "survey", survey_body()) == 204
    assert store.last_refusal("nas00001") == ("vitals", 400, clock.t)
    clock.t += 60
    assert post(c, "vitals", vitals_body()) == 204
    assert store.last_refusal("nas00001") is None


async def test_a_read_too_large_for_a_deposit_is_an_error_of_that_read(store, clock):
    store.authenticate(SECRET, store.issue("nas00001"))
    reads = [["Core.Share.Snapshot", "list", 1, {}, 0, -2]]
    store.accept("nas00001", parse_survey(survey_body(reads=reads)))
    caller = DepositCaller(lambda: store.latest_survey("nas00001"), clock=clock)
    with pytest.raises(DsmError) as err:
        await caller.call("SYNO.Core.Share.Snapshot", "list", max_version=1)
    assert err.value.code == TOO_LARGE == -2


def test_compression_bomb_and_huge_bodies_are_refused(client, store):
    c, _ = client
    store.authenticate(SECRET, store.issue("nas00001"))
    bomb = gzip.compress(b"[" + b" " * (20 * 1024 * 1024) + b"]")
    assert len(bomb) < 2 * 1024 * 1024
    assert post(c, "vitals", None, raw=bomb) == 413
    assert post(c, "vitals", None, raw=b"\x1f\x8b" + b"\x00" * (65 * 1024)) == 413
    # Les constantes n'ont droit qu'à 256 Ko une fois décompressées.
    assert post(c, "vitals", None, raw=gzip.compress(b" " * (300 * 1024))) == 413


def test_decompression_never_inflates_past_its_limit():
    """Une bombe de 200 Mo s'arrête à la limite, en mémoire aussi."""
    bomb = gzip.compress(b"\0" * (200 * 1024 * 1024))
    tracemalloc.start()
    try:
        with pytest.raises(TooLarge):
            gunzip(bomb, limit=1024 * 1024)
        _now, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert peak < 16 * 1024 * 1024


# --- Le moteur lit un dépôt ---


async def _checks(dsm, audit, settings):
    engine = Engine(build_catalog(), dsm, audit, settings)
    engine.synology = SynologyPages()
    env = await engine.run(
        "audit.checks", {}, principal("audit:checks"), channel="rest", client_ip=None
    )
    return {c["id"]: (c["status"], c.get("detail")) for c in env.data["checks"]}


async def test_engine_gives_the_same_verdicts_from_a_deposit(
    audit, settings, monkeypatch, store, clock
):
    responses = nas_responses()
    rv.R = encode(read_list(build_catalog()))
    api, _calls = fake_api(responses)
    monkeypatch.setattr(rv, "api", api)
    body = survey_body(reads=rv.survey(info_for(responses), slow=True))
    # Le dépôt fait l'aller et retour complet : JSON, validation, base, relecture.
    store.authenticate(SECRET, store.issue("nas00001"))
    assert store.accept("nas00001", parse_survey(json.loads(json.dumps(body)))) == 204
    caller = DepositCaller(lambda: store.latest_survey("nas00001"), clock=clock)
    from_deposit = await _checks(caller, audit, settings)
    direct = await _checks(FakeDsm(responses), audit, settings)
    assert len(direct) >= 47
    assert from_deposit == direct


async def test_missing_reads_are_unknown_never_good(store, clock):
    store.authenticate(SECRET, store.issue("nas00001"))
    reads = [
        ["Core.System", "info", 3, {}, 1, {"model": "DS420+"}],
        ["ActiveBackup.Activation", "get", 0, {}, 0, -1],
        ["Core.Share", "list", 1, {}, 0, 105],
        ["Core.Terminal", "get", 3, {}, 0, -1],
    ]
    store.accept("nas00001", parse_survey(survey_body(reads=reads)))
    caller = DepositCaller(lambda: store.latest_survey("nas00001"), clock=clock)
    assert await caller.call("SYNO.Core.System", "info", max_version=3) == {"model": "DS420+"}
    with pytest.raises(DsmUnsupported):
        await caller.call("SYNO.Core.System", "info", max_version=2)
    with pytest.raises(DsmUnsupported):
        await caller.call("SYNO.ActiveBackup.Activation", "get", max_version=1)
    with pytest.raises(DsmUnsupported):
        await caller.call("SYNO.Core.System", "info", max_version=3, params={"x": 1})
    with pytest.raises(DsmError) as err:
        await caller.call("SYNO.Core.Share", "list", max_version=1)
    assert err.value.code == 105
    with pytest.raises(DsmNoAnswer):
        await caller.call("SYNO.Core.Terminal", "get", max_version=3)
    with pytest.raises(DsmUnreachable):
        await DepositCaller(lambda: None).call("SYNO.Core.System", "info", max_version=3)


# --- Revue du 2026-12-07 : fenêtres de temps, fraîcheur, heure de lecture ---

READ_AT = datetime(2026, 11, 9, 9, 37, 57, tzinfo=UTC)  # lecture du NAS d'essai
NAS_CLOCK = READ_AT.timestamp() + 37  # l'horloge du NAS n'est pas celle du hub


def nas_survey(monkeypatch, info=None):
    """Un relevé fait par le releveur à l'heure du NAS, passé par le JSON et la validation."""
    responses = nas_responses()
    rv.R = encode(read_list(build_catalog()))
    api, calls = fake_api(responses)
    monkeypatch.setattr(rv, "api", api)
    monkeypatch.setattr(rv.time, "time", lambda: NAS_CLOCK)
    reads = rv.survey(info_for(responses) if info is None else info, slow=True)
    monkeypatch.undo()
    return parse_survey(json.loads(json.dumps(survey_body(reads=reads)))), calls


def engine_at(caller, audit, settings, at):
    engine = Engine(build_catalog(), caller, audit, settings, wall_clock=lambda: at)
    engine.synology = SynologyPages()
    return engine


async def run_op(engine, op, *scopes):
    who = principal(*(scopes or ("audit:checks",)))
    return await engine.run(op, {}, who, channel="rest", client_ip=None)


def deposited(survey, received: datetime, now: datetime) -> DepositCaller:
    return DepositCaller(lambda: (received.timestamp(), survey), clock=now.timestamp)


async def test_same_verdicts_nine_minutes_after_the_survey(audit, settings, monkeypatch):
    """Le texte est fabriqué un jour, le relevé fait plus tard à l'heure du NAS, lu par le hub
    neuf minutes après : les contrôles à fenêtre de temps trouvent quand même leur lecture."""
    survey, calls = nas_survey(monkeypatch)
    later = READ_AT + timedelta(minutes=9)
    env = await run_op(
        engine_at(deposited(survey, READ_AT, later), audit, settings, later), "audit.checks"
    )
    got = {c["id"]: c["status"] for c in env.data["checks"]}
    direct = await run_op(
        engine_at(FakeDsm(nas_responses()), audit, settings, READ_AT), "audit.checks"
    )
    want = {c["id"]: c["status"] for c in direct.data["checks"]}
    assert got["access.logins"] == want["access.logins"] != "unknown"
    assert got["shares.file_activity"] == want["shares.file_activity"] != "unknown"
    assert got == want
    # La fenêtre est calculée sur le NAS, au moment de la lecture, à la minute.
    start = int(NAS_CLOCK) - int(NAS_CLOCK) % 60 - 24 * 3600
    logs = [p for a, m, _v, p in calls if a == "Core.SyslogClient.Log" and p["limit"] >= 1000]
    assert [p["date_from"] for p in logs] == [start, start]


def test_the_text_carries_windows_not_dates():
    reads = read_list(build_catalog())
    windowed = [r for r in reads if r.since]
    assert {(r.params["logtype"], tuple(r.since.items())) for r in windowed} == {
        ("connection", (("date_from", 86400),)),
        ("ftp,filestation,webdav,cifs,afp,tftp", (("date_from", 86400),)),
    }
    assert all("date_from" not in r.params for r in windowed)
    # Aucune date d'aujourd'hui écrite dans le texte.
    assert str(int(datetime.now(UTC).timestamp()))[:5] not in json.dumps(encode(reads))


async def test_a_stale_deposit_is_an_unreachable_nas(audit, settings, monkeypatch):
    survey, _ = nas_survey(monkeypatch)
    for minutes, reachable in ((24, True), (26, False)):
        now = READ_AT + timedelta(minutes=minutes)
        engine = engine_at(deposited(survey, READ_AT, now), audit, settings, now)
        if reachable:
            env = await run_op(engine, "audit.checks")
            assert {c["id"]: c["status"] for c in env.data["checks"]}["system.reachable"] == "ok"
        else:
            with pytest.raises(OpError) as err:
                await run_op(engine, "audit.checks")
            assert err.value.code == "dsm_unreachable"


async def test_read_time_is_the_time_of_the_deposit(audit, settings, monkeypatch):
    survey, _ = nas_survey(monkeypatch)
    now = READ_AT + timedelta(minutes=9)
    engine = engine_at(deposited(survey, READ_AT, now), audit, settings, now)
    env = await run_op(engine, "system.time", "system:read")
    assert env.data["utc_offset_minutes"] == 60
    assert env.fetched_at == READ_AT


async def test_a_new_deposit_replaces_cached_answers(audit, settings, monkeypatch):
    survey, _ = nas_survey(monkeypatch)
    current = {"at": READ_AT, "survey": survey}
    caller = DepositCaller(
        lambda: (current["at"].timestamp(), current["survey"]),
        clock=lambda: current["at"].timestamp(),
    )
    engine = Engine(build_catalog(), caller, audit, settings, wall_clock=lambda: current["at"])
    first = await run_op(engine, "packages.list", "system:read")
    assert first.cached is False
    assert (await run_op(engine, "packages.list", "system:read")).cached is True
    # Un relevé suivant arrive : le cache du moteur ne sert plus l'ancien.
    newer = replace(survey, seq=survey.seq + 1)
    current.update(at=READ_AT + timedelta(minutes=10), survey=newer)
    again = await run_op(engine, "packages.list", "system:read")
    assert again.cached is False and again.fetched_at == READ_AT + timedelta(minutes=10)


def test_survey_entries_say_their_window():
    entry = ["Core.SyslogClient.Log", "list", 1, {"logtype": "connection", "date_from": 5}, 1, {}]
    got = parse_survey(survey_body(reads=[[*entry, {"date_from": 86400}]]))
    assert got.reads[0].since == {"date_from": 86400}
    assert parse_survey(survey_body(reads=[entry])).reads[0].since == {}
    for bad in ({"date_from": -1}, {"other": 60}, {"date_from": "x"}, [1], {"date_from": True}):
        with pytest.raises(Invalid):
            parse_survey(survey_body(reads=[[*entry, bad]]))


async def test_a_silent_releveur_is_an_unreachable_nas(store, clock):
    """Plan 2026-12-08, décision 4 : un relevé encore frais, mais plus aucune constante depuis
    cinq minutes (le releveur s'est tu), et le NAS est injoignable."""
    store.authenticate(SECRET, store.issue("nas00001"))
    store.accept(
        "nas00001", parse_survey(survey_body(reads=[["Core.System", "info", 3, {}, 1, {}]]))
    )
    caller = DepositCaller(
        lambda: store.latest_survey("nas00001"),
        clock=clock,
        seen=lambda: store.seen("nas00001"),
        mute_s=300,
    )
    clock.t += 290
    assert await caller.call("SYNO.Core.System", "info", max_version=3) == {}
    clock.t += 20
    with pytest.raises(DsmUnreachable):
        await caller.call("SYNO.Core.System", "info", max_version=3)
    # Des constantes arrivent : il répond de nouveau, sur le même relevé.
    store.accept("nas00001", parse_vitals(vitals_body(seq=1)))
    assert await caller.call("SYNO.Core.System", "info", max_version=3) == {}


# --- Veille des disques (conception du 2026-12-09) : « au repos », sans alerte ---


def test_vitals_may_say_the_disks_rest():
    assert parse_vitals(vitals_body() | {"z": 1}).rest is True
    assert parse_vitals(vitals_body() | {"z": 0}).rest is False
    assert parse_vitals(vitals_body()).rest is False
    for bad in (2, -1, "1", True, None, 1.5):
        with pytest.raises(Invalid):
            parse_vitals(vitals_body() | {"z": bad})


def test_the_hub_keeps_when_the_disks_went_to_rest(store, clock):
    store.authenticate(SECRET, store.issue("nas00001"))
    assert store.rest_since("nas00001") is None
    store.accept("nas00001", parse_vitals(vitals_body(seq=1) | {"z": 1}))
    first = clock.t
    assert store.rest_since("nas00001") == first
    clock.t += 30
    store.accept("nas00001", parse_vitals(vitals_body(seq=2) | {"z": 1}))
    assert store.rest_since("nas00001") == first
    clock.t += 30
    store.accept("nas00001", parse_vitals(vitals_body(seq=3)))
    assert store.rest_since("nas00001") is None
    clock.t += 30
    store.accept("nas00001", parse_vitals(vitals_body(seq=4) | {"z": 1}))
    assert store.rest_since("nas00001") == clock.t
    clock.t += 60
    store.accept("nas00001", parse_survey(survey_body(seq=1)))
    assert store.rest_since("nas00001") is None


def test_an_older_deposit_database_gains_the_rest_column(tmp_path, clock):
    path = tmp_path / "deposit.db"
    DepositStore(path, clock=clock).close()
    c = sqlite3.connect(path)
    c.execute("ALTER TABLE member DROP COLUMN rest_since")
    c.commit()
    c.close()
    s = DepositStore(path, clock=clock)
    s.authenticate(SECRET, s.issue("nas00001"))
    s.accept("nas00001", parse_vitals(vitals_body() | {"z": 1}))
    assert s.rest_since("nas00001") == clock.t
    s.close()


def _one_read_survey():
    return parse_survey(survey_body(reads=[["Core.System", "info", 3, {}, 1, {"model": "DS420+"}]]))


@pytest.mark.parametrize(
    ("age_h", "resting", "heard_s", "served"),
    [
        (0.2, False, 10, True),
        (2, False, 10, False),
        (2, True, 10, True),
        (6.3, True, 10, True),
        (6.5, True, 10, False),
        (2, True, 3600, False),
    ],
)
async def test_resting_disks_keep_the_last_survey_without_alarm(age_h, resting, heard_s, served):
    """Au repos, le dernier relevé reste servi jusqu'à 6 heures 25 minutes, au lieu de 25 :
    pas d'alerte « injoignable » tant que les constantes arrivent. Un NAS muet l'est toujours."""
    now = 1_800_000_000.0
    caller = DepositCaller(
        lambda: (now - age_h * 3600, _one_read_survey()),
        clock=lambda: now,
        seen=lambda: now - heard_s,
        mute_s=300,
        resting=lambda: (now - 3600) if resting else None,
    )
    if served:
        got = await caller.call("SYNO.Core.System", "info", max_version=3)
        assert got["model"] == "DS420+"
    else:
        with pytest.raises(DsmUnreachable):
            await caller.call("SYNO.Core.System", "info", max_version=3)
