"""Le dépôt du hub et le moteur qui le lit (plan 2026-12-06-releveur, tâches 4 et 5)."""

from __future__ import annotations

import gzip
import hashlib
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
from nas_agent.dsm.gateway import (
    DsmError,
    DsmFirstReading,
    DsmNeverLinked,
    DsmNoAnswer,
    DsmNotKept,
    DsmUnreachable,
    DsmUnsupported,
)
from nas_agent.engine import Engine, OpError
from nas_agent.history import HistoryStore
from nas_agent.releveur import protocol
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


def survey_body(seq=1, reads=None, boot=BOOT, epoch=None):
    body = {"v": 1, "k": "survey", "b": boot, "n": seq, "h": TEXT, "r": reads or []}
    return body if epoch is None else body | {"e": epoch}


def vitals_body(seq=1, samples=None, boot=BOOT, epoch=None):
    body = {"v": 1, "k": "vitals", "b": boot, "n": seq, "h": TEXT, "s": samples or []}
    return body if epoch is None else body | {"e": epoch}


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


def test_a_deposit_from_an_earlier_run_is_refused(store, clock):
    # Revue du 2026-12-16 : par le relais, qui garde les enveloppes, un dépôt d'une marche passée
    # du programme (avant un redémarrage) ne doit pas revenir remettre un état périmé à l'écran.
    # Le NAS numérote ses marches (`e`, qui ne fait que croître) : le hub refuse tout recul.
    store.authenticate(SECRET, store.issue("nas00001"))
    first, second, unknown = BOOT, BOOT[:-1] + "2", BOOT[:-1] + "9"

    def vitals(seq, boot, epoch):
        return store.accept("nas00001", parse_vitals(vitals_body(seq=seq, boot=boot, epoch=epoch)))

    def survey(seq, boot, epoch):
        return store.accept("nas00001", parse_survey(survey_body(seq=seq, boot=boot, epoch=epoch)))

    assert vitals(500, first, 1000) == 204
    assert survey(400, first, 1000) == 204
    clock.t += 700
    # Le NAS redémarre : nouvelle marche, compteurs repartis.
    assert vitals(1, second, 2000) == 204
    # Un relevé de l'ancienne marche, retenu puis relâché, jamais vu, au compteur plus grand.
    assert survey(450, first, 1000) == 409
    assert survey(2, second, 2000) == 204
    clock.t += 700
    assert vitals(900, first, 1000) == 409
    # Un démarrage que ce hub n'a jamais vu, d'une marche plus ancienne : il ne prend pas la
    # place du démarrage en cours, et ne le fait pas refuser ensuite.
    assert vitals(5, unknown, 500) == 409
    assert vitals(3, second, 2000) == 204
    clock.t += 700
    # Le programme relancé sans redémarrage (mise à jour) : nouvelle marche, même démarrage.
    assert vitals(4, second, 2001) == 204
    clock.t += 700
    assert vitals(9, second, 2000) == 409


def test_a_program_without_run_number_keeps_the_old_rules_until_one_is_known(store, clock):
    # Un programme d'avant (texte 0.3) : accepté comme avant tant que le hub ne connaît aucun
    # numéro de marche pour ce NAS.
    store.authenticate(SECRET, store.issue("nas00001"))
    assert store.accept("nas00001", parse_vitals(vitals_body(seq=1))) == 204
    clock.t += 700
    assert store.accept("nas00001", parse_vitals(vitals_body(seq=2, epoch=2000))) == 204
    clock.t += 700
    # Dès qu'il en connaît un, un dépôt sans numéro est un rejeu ou un retour en arrière : un
    # programme ne redevient jamais plus ancien.
    assert store.accept("nas00001", parse_vitals(vitals_body(seq=3))) == 409
    assert store.accept("nas00001", parse_vitals(vitals_body(seq=3, boot=BOOT[:-1] + "2"))) == 409
    assert store.accept("nas00001", parse_vitals(vitals_body(seq=3, epoch=1999))) == 409
    assert store.accept("nas00001", parse_vitals(vitals_body(seq=3, epoch=2000))) == 204


def test_a_replaced_text_keeps_the_run_number_of_the_same_nas(store, clock):
    # Le texte remplacé sur le même NAS (même secret, même fichier de numéro) : le numéro connu
    # reste, aucune fenêtre ne s'ouvre où un ancien dépôt scellé avec ce secret reviendrait.
    store.authenticate(SECRET, store.issue("nas00001"))
    assert store.accept("nas00001", parse_vitals(vitals_body(seq=1, epoch=2000))) == 204
    clock.t += 700
    assert store.authenticate(SECRET, store.issue("nas00001")) == ("nas00001", 204)
    assert store.accept("nas00001", parse_vitals(vitals_body(seq=2))) == 409
    assert store.accept("nas00001", parse_vitals(vitals_body(seq=2, epoch=1999))) == 409
    assert store.accept("nas00001", parse_vitals(vitals_body(seq=2, epoch=2001))) == 204


def test_a_new_enrollment_restarts_the_run_numbers(store, clock):
    # Un NAS dont l'horloge a été très en avance, puis réinstallé et relié de nouveau.
    store.authenticate(SECRET, store.issue("nas00001"))
    assert store.accept("nas00001", parse_vitals(vitals_body(seq=1, epoch=10**12))) == 204
    clock.t += 700
    assert store.authenticate(OTHER, store.issue("nas00001")) == ("nas00001", 204)
    assert (
        store.accept("nas00001", parse_vitals(vitals_body(seq=1, boot=BOOT[:-1] + "2", epoch=1000)))
        == 204
    )


@pytest.mark.parametrize("bad", [0, -1, 2**53, 1.5, "12", True, None])
def test_a_run_number_is_a_positive_integer(bad):
    with pytest.raises(Invalid):
        parse_vitals(vitals_body(epoch=bad) | {"e": bad})


def test_too_frequent_deposits_are_refused(store, clock):
    store.authenticate(SECRET, store.issue("nas00001"))
    assert store.accept("nas00001", parse_vitals(vitals_body(seq=1))) == 204
    clock.t += 5
    assert store.accept("nas00001", parse_vitals(vitals_body(seq=2))) == 429
    clock.t += 6
    assert store.accept("nas00001", parse_vitals(vitals_body(seq=3))) == 204


def test_a_survey_soon_after_the_last_one_is_kept(store, clock):
    """Telnet fermé 17 secondes après un relevé, essai réel du 2026-12-24 : le relevé d'après
    l'ordre était refusé, et la console gardait « Telnet ouvert » jusqu'à dix minutes."""
    store.authenticate(SECRET, store.issue("nas00001"))
    assert store.accept("nas00001", parse_survey(survey_body(seq=1))) == 204
    clock.t += 5
    assert store.accept("nas00001", parse_survey(survey_body(seq=2))) == 429
    clock.t += 12
    assert store.ready("nas00001", "survey") == 204
    assert store.accept("nas00001", parse_survey(survey_body(seq=3))) == 204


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


async def test_a_personal_read_missing_after_a_restart_is_pending_not_unsupported(tmp_path, clock):
    """Vu le 2026-12-11 sur le DS1821+ : après un redémarrage du hub, les contrôles des comptes
    disaient « users.list n'est pas pris en charge par ce NAS ». La lecture n'est pas absente du
    NAS : le hub ne la garde qu'en mémoire, elle revient au relevé suivant (jusqu'à six heures
    quand les disques sont au repos)."""
    reads = [
        ["Core.System", "info", 3, {}, 1, {"model": "DS420+"}],
        ["Core.User", "list", 1, {}, 1, {"users": [{"name": "alice.martin"}]}],
    ]
    path = tmp_path / "deposit.db"
    store = DepositStore(path, clock=clock)
    store.authenticate(SECRET, store.issue("nas00001"))
    assert store.accept("nas00001", parse_survey(survey_body(reads=reads))) == 204
    store.close()
    again = DepositStore(path, clock=clock)
    caller = DepositCaller(
        lambda: again.latest_survey("nas00001"), clock=clock, transient=again.transient
    )
    with pytest.raises(DsmNotKept):
        await caller.call("SYNO.Core.User", "list", max_version=1)
    # Une lecture que le releveur n'a pas faite, elle, reste « non prise en charge ».
    with pytest.raises(DsmUnsupported):
        await caller.call("SYNO.Core.Share", "list", max_version=1)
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


def test_an_unreadable_deposit_says_which_check_failed(client, store, clock, caplog):
    """Retour d'essai du 2026-12-21 : un NAS refusé en 400 à chaque dépôt, et rien pour dire quel
    contrôle avait échoué. Le journal nomme le contrôle (une étiquette du hub), jamais une valeur
    envoyée par le NAS."""
    c, _ = client
    store.authenticate(SECRET, store.issue("nas00001"))
    body = vitals_body()
    body["u"] = [1, "a" * 64, "Not-A-Reason:with:colons"]
    with caplog.at_level("WARNING", logger="nas_agent.deposit"):
        assert post(c, "vitals", body) == 400
    assert "reason=update reason" in caplog.text
    assert "Not-A-Reason" not in caplog.text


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


async def test_a_bare_list_is_not_lost(store, clock):
    # DSM répond aux prises réseau par une liste nue ; perdue de la 0.3.0 à la 0.6.0.
    store.authenticate(SECRET, store.issue("nas00001"))
    port = {"ifname": "eth0", "status": "connected"}
    reads = [["Core.Network.Interface", "list", 1, {}, 1, [port]]]
    store.accept("nas00001", parse_survey(survey_body(reads=reads)))
    caller = DepositCaller(lambda: store.latest_survey("nas00001"), clock=clock)
    got = await caller.call("SYNO.Core.Network.Interface", "list", max_version=1)
    assert got == {"items": [port]}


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
    with pytest.raises(DsmUnreachable) as mute:
        await caller.call("SYNO.Core.System", "info", max_version=3)
    # Muet depuis son dernier dépôt, pas depuis que le hub s'en aperçoit.
    assert mute.value.since == datetime.fromtimestamp(clock.t - 310, UTC)
    # Des constantes arrivent : il répond de nouveau, sur le même relevé.
    store.accept("nas00001", parse_vitals(vitals_body(seq=1)))
    assert await caller.call("SYNO.Core.System", "info", max_version=3) == {}


def _first_caller(store, clock):
    return DepositCaller(
        lambda: store.latest_survey("nas00001"),
        clock=clock,
        seen=lambda: store.seen("nas00001"),
        mute_s=300,
        refused=lambda: store.last_refusal("nas00001"),
    )


async def test_a_nas_heard_from_but_not_yet_surveyed_is_on_its_first_reading(store, clock):
    """Vu le 2026-12-17 : un NAS qu'on vient de relier dépose ses constantes, puis son premier
    relevé complet une minute plus tard. Entre les deux, il n'est pas injoignable : son premier
    relevé est en route."""
    store.authenticate(SECRET, store.issue("nas00001"))
    caller = _first_caller(store, clock)
    with pytest.raises(DsmUnreachable) as nothing:
        await caller.call("SYNO.Core.System", "info", max_version=3)
    assert not isinstance(nothing.value, DsmFirstReading)
    store.accept("nas00001", parse_vitals(vitals_body(seq=1)))
    with pytest.raises(DsmFirstReading):
        await caller.call("SYNO.Core.System", "info", max_version=3)
    # Plus rien depuis cinq minutes, toujours sans relevé : il ne vient plus, injoignable.
    clock.t += 310
    with pytest.raises(DsmUnreachable) as silent:
        await caller.call("SYNO.Core.System", "info", max_version=3)
    assert not isinstance(silent.value, DsmFirstReading)
    # Le relevé arrive : il se lit.
    store.accept(
        "nas00001", parse_survey(survey_body(reads=[["Core.System", "info", 3, {}, 1, {}]]))
    )
    assert await caller.call("SYNO.Core.System", "info", max_version=3) == {}


async def test_a_nas_added_but_never_linked_is_not_said_down(store, clock, audit, settings):
    """Vu le 2026-12-24, premier lancement rejoué : ajouté, son texte pas encore collé, un NAS se
    disait en panne (« ne répond plus », « regardez s'il est allumé »)."""
    store.authenticate(SECRET, store.issue("nas00001"))
    caller = _first_caller(store, clock)
    with pytest.raises(DsmNeverLinked):
        await caller.call("SYNO.Core.System", "info", max_version=3)
    engine = Engine(build_catalog(), caller, audit, settings)
    for op, scope in (("system.info", "system:read"), ("audit.checks", "audit:checks")):
        with pytest.raises(OpError) as err:
            await run_op(engine, op, scope)
        assert (err.value.code, err.value.status) == ("never_linked", 503)
    # Un signe de lui, puis le silence : là, oui, il ne répond plus.
    store.accept("nas00001", parse_vitals(vitals_body(seq=1)))
    clock.t += 310
    with pytest.raises(DsmUnreachable) as silent:
        await caller.call("SYNO.Core.System", "info", max_version=3)
    assert not isinstance(silent.value, DsmNeverLinked)


async def test_a_refused_first_survey_is_not_on_its_way(store, clock):
    """Un relevé refusé (trop gros, mal formé) n'arrivera pas : le NAS n'est pas « en route »."""
    store.authenticate(SECRET, store.issue("nas00001"))
    store.accept("nas00001", parse_vitals(vitals_body(seq=1)))
    store.refuse("nas00001", "survey", 413)
    with pytest.raises(DsmUnreachable) as got:
        await _first_caller(store, clock).call("SYNO.Core.System", "info", max_version=3)
    assert not isinstance(got.value, DsmFirstReading)
    # Un refus de constantes ne dit rien du relevé : il reste en route.
    store.refuse("nas00001", "vitals", 400)
    with pytest.raises(DsmFirstReading):
        await _first_caller(store, clock).call("SYNO.Core.System", "info", max_version=3)


async def test_the_engine_says_the_first_reading_is_on_its_way(store, clock, audit, settings):
    store.authenticate(SECRET, store.issue("nas00001"))
    store.accept("nas00001", parse_vitals(vitals_body(seq=1)))
    engine = Engine(build_catalog(), _first_caller(store, clock), audit, settings)
    for op, scope in (("system.info", "system:read"), ("audit.checks", "audit:checks")):
        with pytest.raises(OpError) as err:
            await run_op(engine, op, scope)
        assert (err.value.code, err.value.status) == ("first_reading", 503)


async def test_a_nas_read_from_its_survey_is_not_throttled_like_dsm(audit, settings, monkeypatch):
    """Retour d'essai du 2026-12-21 : « 429: rate limited » sur tous les contrôles,
    l'onglet changé vite. La limite de 60 appels par minute protégeait DSM ; un NAS relié par le
    releveur se lit dans la mémoire du hub : 1 200 par minute, garde-fou contre l'abus seulement."""
    survey, _ = nas_survey(monkeypatch)
    now = READ_AT + timedelta(minutes=1)
    engine = engine_at(deposited(survey, READ_AT, now), audit, settings, now)
    for _ in range(200):
        await run_op(engine, "system.info", "system:read")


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


# --- Les programmes servis aux chargeurs (plan 2026-12-12-ecritures-ordre-signe, tâche 4) ---


def test_program_is_served_by_its_fingerprint(client):
    from nas_agent.releveur.text import program, program_fingerprint

    c, _history = client
    got = c.get(f"/v1/program/{program_fingerprint()}")
    assert got.status_code == 200 and got.content == program()
    assert got.headers["cache-control"] == "no-store"
    assert got.headers["content-type"].startswith("text/x-python")


def test_program_route_needs_no_secret(client):
    from nas_agent.releveur.text import program_fingerprint

    c, _history = client
    assert c.get(f"/v1/program/{program_fingerprint()}", headers={}).status_code == 200


@pytest.mark.parametrize("sha", ["0" * 64, "A" * 64, "../../etc/passwd", "0" * 63])
def test_unknown_fingerprint_is_404(client, sha):
    c, _history = client
    assert c.get(f"/v1/program/{sha}").status_code == 404


def test_published_program_of_an_earlier_version_is_served(store, tmp_path, clock):
    old = b"# Fulmar, un ancien programme\n"
    sha = hashlib.sha256(old).hexdigest()
    published = tmp_path / "published"
    published.mkdir()
    (published / f"{sha}.py").write_bytes(old)
    with TestClient(deposit_app(store, lambda m: None, clock=clock, published=published)) as c:
        got = c.get(f"/v1/program/{sha}")
    assert got.status_code == 200 and got.content == old


def test_published_file_whose_content_does_not_match_is_not_served(store, tmp_path, clock):
    published = tmp_path / "published"
    published.mkdir()
    sha = hashlib.sha256(b"le vrai").hexdigest()
    (published / f"{sha}.py").write_bytes(b"un autre")
    with TestClient(deposit_app(store, lambda m: None, clock=clock, published=published)) as c:
        assert c.get(f"/v1/program/{sha}").status_code == 404


# --- Actions et clés du texte collé (plan 2026-12-12-ecritures-ordre-signe, tâche 5) ---


def _key() -> str:
    from tests.orders_signer import Signer

    return Signer().text_key()


def test_allow_and_keys_become_active_only_when_the_token_serves(store):
    key = _key()
    token = store.issue("nas00001", allow="access.close", keys=key, text_fp="f" * 64)
    assert store.writer("nas00001") is None and store.active_text("nas00001") is None
    assert store.authenticate(SECRET, token) == ("nas00001", 204)
    allow, keys = store.writer("nas00001")
    assert allow == frozenset({"access.close"}) and keys == protocol.parse_keys(key)
    assert store.active_text("nas00001") == "f" * 64


def test_replacing_the_text_keeps_the_old_writer_until_the_new_one_is_pasted(store):
    key = _key()
    store.authenticate(SECRET, store.issue("nas00001", "access.close", key, "a" * 64))
    second = store.issue("nas00001", allow="", keys="", text_fp="b" * 64)
    assert store.writer("nas00001")[0] == frozenset({"access.close"})
    assert store.active_text("nas00001") == "a" * 64
    # Le même NAS recolle le nouveau texte : son releveur garde son secret, le jeton sert.
    assert store.authenticate(SECRET, second) == ("nas00001", 204)
    assert store.writer("nas00001") is None
    assert store.active_text("nas00001") == "b" * 64


def test_read_only_member_is_not_a_writer(store):
    store.authenticate(SECRET, store.issue("nas00001", text_fp="c" * 64))
    assert store.writer("nas00001") is None
    assert store.writer("unknown0") is None


def test_revoked_key_is_remembered_across_restart(tmp_path, clock):
    from tests.orders_signer import Signer

    gone, kept = Signer(), Signer()
    path = tmp_path / "deposit.db"
    s = DepositStore(path, clock=clock)
    s.revoke_key(protocol.b64e(gone.raw))
    s.close()
    s = DepositStore(path, clock=clock)
    assert s.is_revoked(gone.raw) and not s.is_revoked(kept.raw)
    s.close()


def test_an_older_deposit_database_gains_the_writer_columns(tmp_path, clock):
    path = tmp_path / "deposit.db"
    DepositStore(path, clock=clock).close()
    c = sqlite3.connect(path)
    for column in ("allow_pending", "keys_pending", "text_pending", "allow", "keys", "text_active"):
        c.execute(f"ALTER TABLE member DROP COLUMN {column}")
    c.commit()
    c.close()
    s = DepositStore(path, clock=clock)
    s.authenticate(SECRET, s.issue("nas00001", "dsm.update", _key(), "d" * 64))
    assert s.writer("nas00001")[0] == frozenset({"dsm.update"})
    s.close()


# --- Ordres en réponse aux dépôts, issues dans les constantes (plan …ordre-signe, tâche 7) ---

OID = "0d" * 32


def _queued(store, clock, member="nas00001", text=TEXT, oid=OID, na_in=600):
    """Un NAS relié par un texte qui écrit, d'empreinte `text`, et un ordre en attente pour lui."""
    store.authenticate(SECRET, store.issue(member, "access.close", _key(), text))
    store.add_order(
        oid,
        '{"act":"access.close"}',
        json.dumps({"id": "i", "cd": "c", "ad": "a", "sig": "s"}),
        "access.close",
        clock.t + na_in,
        {member: ("queued", None)},
    )


def _deposit_app(store, clock, **kw):
    return TestClient(deposit_app(store, lambda m: None, clock=clock, **kw))


def test_deposit_answers_200_with_queued_orders(store, clock):
    _queued(store, clock)
    with _deposit_app(store, clock) as c:
        r = c.post(
            "/v1/vitals",
            content=gzip.compress(json.dumps(vitals_body()).encode()),
            headers={"Authorization": f"Fulmar {SECRET}", "Content-Encoding": "gzip"},
        )
    assert r.status_code == 200
    assert r.json() == {
        "o": [
            {
                "order": '{"act":"access.close"}',
                "asr": {"id": "i", "cd": "c", "ad": "a", "sig": "s"},
            }
        ]
    }
    assert store.recent_orders()[0]["targets"][0]["state"] == "sent"


def test_orders_are_sent_once(store, clock):
    _queued(store, clock)
    hd = {"Authorization": f"Fulmar {SECRET}", "Content-Encoding": "gzip"}
    with _deposit_app(store, clock) as c:
        assert (
            c.post(
                "/v1/vitals", content=gzip.compress(json.dumps(vitals_body()).encode()), headers=hd
            ).status_code
            == 200
        )
        clock.t += 30
        again = c.post(
            "/v1/vitals", content=gzip.compress(json.dumps(vitals_body(seq=2)).encode()), headers=hd
        )
    assert again.status_code == 204


def test_no_order_goes_to_a_releveur_of_another_version(store, clock):
    _queued(store, clock, text="ee" * 32)
    with _deposit_app(store, clock) as c:
        r = c.post(
            "/v1/vitals",
            content=gzip.compress(json.dumps(vitals_body()).encode()),
            headers={"Authorization": f"Fulmar {SECRET}", "Content-Encoding": "gzip"},
        )
    assert r.status_code == 204
    assert store.recent_orders()[0]["targets"][0]["state"] == "queued"


def test_expired_orders_are_not_sent(store, clock):
    _queued(store, clock, na_in=-400)
    with _deposit_app(store, clock) as c:
        r = c.post(
            "/v1/vitals",
            content=gzip.compress(json.dumps(vitals_body()).encode()),
            headers={"Authorization": f"Fulmar {SECRET}", "Content-Encoding": "gzip"},
        )
    assert r.status_code == 204


def test_outcomes_in_vitals_are_recorded(store, clock):
    _queued(store, clock)
    seen = []
    hd = {"Authorization": f"Fulmar {SECRET}", "Content-Encoding": "gzip"}
    with _deposit_app(store, clock, on_outcome=lambda *a: seen.append(a)) as c:
        c.post("/v1/vitals", content=gzip.compress(json.dumps(vitals_body()).encode()), headers=hd)
        clock.t += 30
        body = vitals_body(seq=2) | {"o": [[OID, "done", None, "telnet closed"]]}
        assert (
            c.post(
                "/v1/vitals", content=gzip.compress(json.dumps(body).encode()), headers=hd
            ).status_code
            == 204
        )
    target = store.recent_orders()[0]["targets"][0]
    assert (target["state"], target["code"], target["detail"]) == ("done", None, "telnet closed")
    assert seen == [("nas00001", OID, "done", None, "telnet closed")]


def test_an_outcome_for_an_order_of_another_nas_changes_nothing(store, clock):
    _queued(store, clock, member="nas00002")
    store.authenticate(SECRET, store.issue("nas00001", text_fp=TEXT))
    body = vitals_body() | {"o": [[OID, "done", None, ""]]}
    with _deposit_app(store, clock) as c:
        c.post(
            "/v1/vitals",
            content=gzip.compress(json.dumps(body).encode()),
            headers={"Authorization": f"Fulmar {SECRET}", "Content-Encoding": "gzip"},
        )
    assert store.recent_orders()[0]["targets"][0]["state"] == "queued"


@pytest.mark.parametrize(
    "outcomes",
    [
        [["x", "done", None, ""]],
        [[OID, "exploded", None, ""]],
        [[OID, "done", "1", ""]],
        [[OID, "done", None, "x" * 201]],
        [[OID, "done", None, "a\nb"]],
        [[OID, "done", None]],
        [[OID, "done", None, ""]] * 17,
        "nope",
    ],
)
def test_malformed_outcomes_refuse_the_deposit_400(outcomes):
    with pytest.raises(Invalid):
        parse_vitals(vitals_body() | {"o": outcomes})


def test_unanswered_order_expires(store, clock):
    _queued(store, clock)
    store.deliver("nas00001", TEXT)
    clock.t += 600 + 901
    assert store.recent_orders()[0]["targets"][0]["state"] == "expired"


def test_an_order_never_taken_ends_at_its_time(store, clock):
    """NAS muet quand on signe, revenu quatorze minutes plus tard : l'ordre partait encore, à la
    faveur des cinq minutes laissées aux horloges des NAS (essai réel du 2026-12-24). Le hub a
    écrit lui-même l'heure de fin : passé dix minutes, il ne l'envoie plus, et le dit."""
    _queued(store, clock)
    clock.t += 599
    assert store.recent_orders()[0]["targets"][0]["state"] == "queued"
    clock.t += 2
    assert store.deliver("nas00001", TEXT) == []
    assert store.recent_orders()[0]["targets"][0]["state"] == "expired"


def test_an_order_taken_in_time_keeps_waiting_for_its_answer(store, clock):
    _queued(store, clock)
    clock.t += 590
    assert len(store.deliver("nas00001", TEXT)) == 1
    clock.t += 60
    assert store.recent_orders()[0]["targets"][0]["state"] == "sent"


def test_an_order_running_for_a_day_without_news_expires(store, clock):
    """Un NAS éteint pendant l'action, ou son issue perdue : « en cours » ne reste pas pour
    toujours ; une issue arrivée plus tard compte encore."""
    _queued(store, clock)
    store.deliver("nas00001", TEXT)
    store.outcome("nas00001", OID, "running", None, "")
    clock.t += 86400 - 60
    assert store.recent_orders()[0]["targets"][0]["state"] == "running"
    clock.t += 120
    assert store.recent_orders()[0]["targets"][0]["state"] == "expired"
    store.outcome("nas00001", OID, "done", None, "closed")
    assert store.recent_orders()[0]["targets"][0]["state"] == "done"


# La table des actions des programmes des actions 0.4.0 à 0.4.2, envoyée à la place de leur
# empreinte (retour d'essai du 2026-12-21).
FIRST_ACTIONS_TABLE = {
    "access.close": "run_close",
    "packages.update": "run_packages",
    "dsm.update": "run_dsm",
}


def test_the_first_actions_programs_deposit_with_an_unknown_program():
    """Un NAS qui tourne un programme des actions publié avant le correctif dépose `p=[N, table]` :
    lu comme un programme inconnu, pour qu'il continue de déposer et puisse recevoir le programme
    corrigé. Toute autre valeur que cette table exacte reste refusée."""
    body = vitals_body() | {"z": 0, "p": [4002, dict(FIRST_ACTIONS_TABLE)]}
    assert parse_vitals(body).program is None
    for other in (
        {"access.close": "run_close"},
        FIRST_ACTIONS_TABLE | {"x": "y"},
        ["run_close"],
        4002,
    ):
        with pytest.raises(Invalid):
            parse_vitals(body | {"p": [4002, other]})


def _answer(c, kind, body):
    headers = {"Authorization": f"Fulmar {SECRET}", "Content-Encoding": "gzip"}
    reply = c.post(f"/v1/{kind}", content=gzip.compress(json.dumps(body).encode()), headers=headers)
    return reply.status_code, (reply.json() if reply.status_code == 200 else None)


def test_a_recheck_rides_once_on_the_next_vitals_answer(client, store, clock):
    """« Revérifier maintenant » (2026-12-21) : gardé en mémoire, joint une fois (« s ») à la
    réponse aux constantes suivantes ; un relevé complet arrivé entre-temps l'efface."""
    c, _ = client
    store.authenticate(SECRET, store.issue("nas00001"))
    assert store.ask_again("nas00001") == 0
    assert store.again_pending("nas00001") is True
    assert _answer(c, "vitals", vitals_body(seq=1)) == (200, {"o": [], "s": 1})
    assert store.again_pending("nas00001") is False
    clock.t += 30
    assert _answer(c, "vitals", vitals_body(seq=2)) == (204, None)
    # Un relevé complet arrivé avant la demande servie : la demande n'a plus d'objet.
    clock.t += 400
    assert store.ask_again("nas00001") == 0
    assert post(c, "survey", survey_body(seq=3)) == 204
    assert store.again_pending("nas00001") is False


def test_a_recheck_waits_five_minutes_between_two_asks(store, clock):
    assert store.ask_again("nas00001") == 0
    clock.t += 60
    assert store.ask_again("nas00001") == 240
    clock.t += 240
    assert store.ask_again("nas00001") == 0


def test_a_removed_nas_deposits_nothing_even_when_already_recognised(store):
    """Reconnu, puis retiré pendant que son dépôt arrive (corps lent, relève en cours)."""
    store.authenticate(SECRET, store.issue("nas00001"))
    store.revoke("nas00001")
    assert store.accept("nas00001", parse_survey(survey_body())) == 403
    assert store._conn.execute("SELECT COUNT(*) FROM survey").fetchone() == (0,)
