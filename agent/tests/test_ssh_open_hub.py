"""SSH ouvert pour un temps, vu du hub (conception 2026-12-22-ouvrir-ssh, section 5) : préparer
l'ordre, savoir jusqu'à quand, le contrôle et les alertes. L'heure vient du NAS, jamais du hub."""

from __future__ import annotations

import json
import time

import pytest

from nas_agent.app_factory import build_runtime
from nas_agent.orders import outcome_event
from nas_agent.releveur.signing import sign_program
from tests.licence_fakes import RELEASE, FakeRelay, claimed
from tests.orders_signer import Signer
from tests.test_deposit import vitals_body
from tests.test_hub import add, client_of, deposit, headers, member_headers, survey_body
from tests.test_orders_hub import hub, licensed, prepare, submit, writer  # noqa: F401

BOTH = ("access.close", "access.open")


def ssh_survey(enabled: bool, seq: int = 1) -> dict:
    body = survey_body(seq)
    for entry in body["r"]:
        if entry[0] == "Core.Terminal":
            entry[5] = {**entry[5], "enable_ssh": enabled, "ssh_port": 6922}
    return body


def reading(c, project, nas, lang="en") -> dict:
    h = {**member_headers(project, nas), "Accept-Language": lang}
    r = c.get(f"/nas/{nas}/v1/audit/checks", headers=h)
    return next(x for x in r.json()["data"]["checks"] if x["id"] == "access.ssh")


def deposited(c, project, nas) -> dict:
    fleet = c.get("/v1/fleet", headers=headers(project)).json()["nas"]
    return next(n for n in fleet if n["id"] == nas)["deposit"]


def opening(store, nas, *, state="sent", detail=None, minutes=60, oid="a" * 64) -> str:
    """Un ordre d'ouverture dans la mémoire du hub, à cet état."""
    body = json.dumps({"args": {nas: ["ssh", minutes]}})
    store.add_order(oid, body, "{}", "access.open", time.time() + 600, {nas: (state, detail)})
    return oid


# --- Permettre et préparer ---


def test_a_text_can_allow_opening_only_with_closing(hub):  # noqa: F811
    project, _pin = hub
    key = Signer().text_key()
    relay = claimed(project.data_dir, FakeRelay(places=50))
    with client_of(build_runtime(project, licence=relay)) as c:
        got = add(c, project, allow=["access.open", "access.close"], keys=[key])
        assert "A='access.close,access.open'" in got.json()["text"].splitlines()
        assert add(c, project, allow=["access.open"], keys=[key]).status_code == 422
        every = [*BOTH, "packages.update", "dsm.update"]
        assert add(c, project, allow=every, keys=[key]).status_code == 201


def test_a_program_that_cannot_open_ssh_gives_no_text_to_open_it(hub):  # noqa: F811
    """Un programme des actions d'avant cette action ne la connaît pas : le dire tout de suite,
    plutôt qu'un texte à coller pour rien."""
    project, _pin = hub
    relay = FakeRelay(places=50)
    relay.program = b'ACTS=("access.close","packages.update","dsm.update")\n'
    relay.sig = sign_program(relay.program, RELEASE)
    key = Signer().text_key()
    with client_of(build_runtime(project, licence=claimed(project.data_dir, relay))) as c:
        got = add(c, project, allow=[*BOTH], keys=[key])
        assert (got.status_code, got.json()["code"]) == (409, "program_too_old")
        assert add(c, project, allow=["access.close"], keys=[key]).status_code == 201


def test_prepare_writes_the_time_in_the_order(hub):  # noqa: F811
    project, _pin = hub
    signer = Signer()
    runtime = licensed(project)
    with client_of(runtime) as c:
        nas = writer(c, runtime, project, signer, BOTH, ssh_survey(False))
        got = prepare(c, project, act="access.open", nas=[nas], minutes=240).json()
        assert json.loads(got["order"])["args"] == {nas: ["ssh", 240]}
        sent = submit(c, project, got["order"], signer.sign(got["order"].encode())).json()
        assert sent["queued"] == [nas]


@pytest.mark.parametrize("extra", [{}, {"minutes": 61}, {"minutes": 0}, {"minutes": None}])
def test_prepare_needs_one_of_the_three_times(hub, extra):  # noqa: F811
    project, _pin = hub
    with client_of(licensed(project)) as c:
        got = prepare(c, project, act="access.open", nas=["abcd1234"], **extra)
        assert got.status_code in (400, 422)


def test_prepare_opens_a_single_nas(hub):  # noqa: F811
    project, _pin = hub
    with client_of(licensed(project)) as c:
        two = ["abcd1234", "abcd1235"]
        assert prepare(c, project, act="access.open", nas=two, minutes=15).status_code == 400


def test_prepare_leaves_an_ssh_opened_in_dsm_alone_but_extends_its_own(hub):  # noqa: F811
    project, _pin = hub
    runtime = licensed(project)
    with client_of(runtime) as c:
        nas = writer(c, runtime, project, Signer(), BOTH, ssh_survey(True))
        got = prepare(c, project, act="access.open", nas=[nas], minutes=60).json()
        assert got["order"] is None
        assert got["refused"] == [{"nas": nas, "reason": "already_open"}]
        until = int(time.time()) + 900
        opening(runtime.fleet.deposits, nas, state="done", detail=f"open:{until}:6922")
        again = prepare(c, project, act="access.open", nas=[nas], minutes=60).json()
        assert json.loads(again["order"])["args"] == {nas: ["ssh", 60]}


def test_a_text_that_only_closes_cannot_open(hub):  # noqa: F811
    project, _pin = hub
    runtime = licensed(project)
    with client_of(runtime) as c:
        nas = writer(c, runtime, project, Signer(), ("access.close",), ssh_survey(False))
        got = prepare(c, project, act="access.open", nas=[nas], minutes=60).json()
        assert got["refused"] == [{"nas": nas, "reason": "not_allowed"}]


# --- Jusqu'à quand ---


@pytest.fixture
def opened(hub):  # noqa: F811
    """Un NAS relié, SSH ouvert à son dernier relevé, et la mémoire des ordres du hub."""
    project, _pin = hub
    runtime = licensed(project)
    with client_of(runtime) as c:
        nas = writer(c, runtime, project, Signer(), BOTH, ssh_survey(True))
        yield c, project, runtime, nas, runtime.fleet.deposits


def test_ssh_opened_in_dsm_has_no_deadline(opened):
    c, project, _runtime, nas, _store = opened
    check = reading(c, project, nas)
    assert (check["status"], check["observed"]) == ("warning", "SSH open, port 6922.")
    assert deposited(c, project, nas)["ssh_closes_at"] is None


def test_ssh_opened_by_an_order_is_fine_until_its_time(opened):
    c, project, _runtime, nas, store = opened
    opening(store, nas, state="done", detail=f"open:{int(time.time()) + 42 * 60 + 5}:6922")
    check = reading(c, project, nas)
    assert check["status"] == "ok"
    assert check["observed"] == (
        "SSH open on a signed order, port 6922: the NAS closes it in 42 min."
    )
    assert reading(c, project, nas, "fr")["observed"] == (
        "SSH ouvert par un ordre signé, port 6922 : le NAS le referme dans 42 min."
    )
    assert deposited(c, project, nas)["ssh_closes_at"] is not None


def test_ssh_still_open_ten_minutes_after_its_time_is_said(opened):
    c, project, _runtime, nas, store = opened
    oid = opening(store, nas, state="done", detail=f"open:{int(time.time()) - 540}:6922")
    assert reading(c, project, nas)["status"] == "ok"
    store.outcome(nas, oid, "done", None, f"open:{int(time.time()) - 660}:6922")
    check = reading(c, project, nas)
    assert check["status"] == "warning"
    assert check["observed"] == ("SSH open, port 6922: the NAS should have closed it 11 min ago.")


@pytest.mark.parametrize("state", ["sent", "running"])
def test_an_order_on_its_way_already_counts(opened, state):
    """Le relevé qui montre SSH ouvert peut arriver avant l'issue de l'ordre : pas d'alerte."""
    c, project, _runtime, nas, store = opened
    opening(store, nas, state=state, minutes=15)
    check = reading(c, project, nas)
    assert check["status"] == "ok" and "closes it in 15 min" in check["observed"]


@pytest.mark.parametrize("detail", ["closed"])
def test_closed_since_the_last_reading_counts_as_closed(opened, detail):
    """Et l'issue de la fermeture, avant le relevé qui la montre."""
    c, project, runtime, nas, store = opened
    opening(store, nas, state="done", detail=detail)
    check = reading(c, project, nas)
    assert (check["status"], check["observed"]) == ("ok", "SSH off.")
    assert deposited(c, project, nas)["ssh_closed"] is True
    # Un relevé bien postérieur qui dit SSH ouvert l'emporte : quelqu'un l'a rouvert dans DSM.
    assert runtime.fleet.deposits is store
    store._conn.execute("UPDATE order_target SET updated = updated - 3600")
    assert reading(c, project, nas)["status"] == "warning"


@pytest.mark.parametrize(
    ("state", "detail"),
    [
        ("refused", "action"),
        ("failed", "already_open"),
        ("expired", None),
        ("queued", None),
        ("done", "extended"),
        ("done", "open:soon:6922"),
        ("done", "open:99999999999:6922"),
        ("done", "open:1000:6922"),
    ],
)
def test_nothing_else_gives_a_deadline(opened, state, detail):
    """Ni un ordre refusé, ni une heure hors des quatre heures permises, ni une vieille échéance."""
    c, project, _runtime, nas, store = opened
    opening(store, nas, state=state, detail=detail)
    assert reading(c, project, nas)["status"] == "warning"


@pytest.mark.parametrize(("service", "status"), [("ssh", "ok"), ("telnet", "warning")])
def test_a_signed_closing_counts_before_the_next_reading(opened, service, status):
    """SSH ouvert dans DSM, fermé par un ordre : le relevé d'avant ne le dit plus ouvert."""
    c, project, _runtime, nas, store = opened
    body = json.dumps({"args": {nas: service}})
    states = {nas: ("done", "closed")}
    store.add_order("c" * 64, body, "{}", "access.close", time.time() + 600, states)
    assert reading(c, project, nas)["status"] == status


def test_closed_by_a_stopped_program_leaves_the_reading_to_say(opened):
    """Refermé quand le programme s'arrêtait, dit à son démarrage : SSH ouvert depuis l'a été dans
    DSM. Ni heure de fermeture, ni « fermé »."""
    c, project, _runtime, nas, store = opened
    opening(store, nas, state="done", detail="stopped")
    assert store.ssh_hold(nas) is None
    check = reading(c, project, nas)
    assert check["status"] == "warning" and "closes" not in check["observed"]
    got = prepare(c, project, act="access.open", nas=[nas], minutes=15).json()
    assert got["refused"] == [{"nas": nas, "reason": "already_open"}]


@pytest.mark.parametrize(("said_ago", "held"), [(120, False), (10, True)])
def test_a_later_reading_of_a_closed_ssh_forgets_the_deadline(opened, said_ago, held):
    """Le NAS n'a rien pu dire (texte recollé sans actions) : le relevé qui montre SSH fermé
    solde l'ouverture. Un SSH rouvert ensuite dans DSM n'a pas d'heure de fermeture. Un relevé
    parti avant l'ouverture ne solde rien."""
    c, project, runtime, nas, store = opened
    opening(store, nas, state="done", detail=f"open:{int(time.time()) + 3600}:6922")
    for seq, enabled in ((8, False), (9, True)):
        store._conn.execute("UPDATE member SET survey_at = survey_at - 3600")
        if not enabled:
            store._conn.execute("UPDATE order_target SET updated = updated - ?", (said_ago,))
        body = ssh_survey(enabled, seq)
        got = deposit(runtime, "survey", body, secret=nas.ljust(64, "0"))
        assert got.status_code in (200, 204)
    store._conn.execute("UPDATE order_target SET updated = updated - 3600")
    assert (store.ssh_hold(nas)[0] is not None) is held
    assert (reading(c, project, nas)["status"] == "ok") is held


def test_a_refused_extension_keeps_the_first_deadline(opened):
    c, project, _runtime, nas, store = opened
    opening(store, nas, state="done", detail=f"open:{int(time.time()) + 1805}:6922")
    opening(store, nas, state="refused", detail="time", oid="b" * 64)
    assert "in 30 min" in reading(c, project, nas)["observed"]


def test_the_console_hears_the_deadline_from_a_deposit(opened):
    _c, _project, runtime, nas, store = opened
    oid = opening(store, nas)
    until = int(time.time()) + 3600
    said = [[oid, "running", None, ""], [oid, "done", None, f"open:{until}:6922"]]
    body = vitals_body() | {"o": said}
    assert deposit(runtime, "vitals", body, secret=nas.ljust(64, "0")).status_code in (200, 204)
    closes_at, said_at = store.ssh_hold(nas)
    assert closes_at == until and said_at == pytest.approx(time.time(), abs=30)


# --- Les alertes ---


def test_an_opening_is_told_even_when_asked_for():
    event = outcome_event("access.open", "done", None, "open:4600:6922", "fr", now=1000.0)
    assert (event["level"], event["ring"]) == ("notice", True)
    assert event["title"] == "SSH ouvert par un ordre signé"
    assert event["observed"] == "Port 6922 ; le NAS le referme lui-même dans 60 min."
    assert "opened" in outcome_event("access.open", "done", None, "open:4600:22", "en")["title"]


@pytest.mark.parametrize("detail", ["closed", "extended", "open:x:22"])
def test_a_closing_on_time_is_not_an_alert(detail):
    assert outcome_event("access.open", "done", None, detail, "en") is None


def test_an_ssh_that_would_not_close_is_critical():
    event = outcome_event("access.open", "failed", 117, "still_open", "fr")
    assert event["level"] == "critical"
    assert event["title"] == "SSH ne s'est pas refermé à l'heure"
    assert "réessaie chaque minute" in event["observed"] and "117" in event["observed"]
    refused = outcome_event("access.open", "refused", None, "action", "fr")
    assert refused["title"] == "Ordre signé : l'ouverture de SSH refusée par le NAS"
