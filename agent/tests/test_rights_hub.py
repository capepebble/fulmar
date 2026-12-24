"""Les droits d'un NAS, vus du hub (conception 2026-12-23-pour-la-0.7.0, section 7) : ceux que dit
le NAS lui-même, ceux qui attendent, et l'ordre qui les change."""

from __future__ import annotations

import json
import time

import pytest

from nas_agent.deposit.model import Invalid, parse_vitals
from nas_agent.orders import outcome_event
from nas_agent.releveur import protocol as rv
from nas_agent.releveur.text import (
    build_text,
    current_text_fingerprint,
    text_fingerprint,
    text_values,
)
from tests.orders_signer import Signer
from tests.test_hub import add, client_of, deposit, headers
from tests.test_orders_hub import hub, licensed, prepare, submit, writer  # noqa: F401
from tests.test_releveur_program import _text
from tests.test_releveur_program import rv as program

TEXT = ("access.close", "packages.update", "rights.change")
BOOT = "0123456789abcdef"


def vitals(runtime, nas, seq=1, rights=None, text=None, samples=()):
    """Des constantes de ce NAS, avec ses droits s'il les dit."""
    text = text or runtime.fleet.deposits.active_text(nas)
    body = {"v": 1, "k": "vitals", "b": BOOT, "n": seq, "h": text, "s": list(samples)}
    if rights is not None:
        body["a"] = rights
    runtime.fleet.deposits._conn.execute("UPDATE member SET vitals_at = NULL")
    return deposit(runtime, "vitals", body, secret=nas.ljust(64, "0"))


def state(c, project, nas):
    listed = c.get("/v1/fleet", headers=headers(project)).json()["nas"]
    return next(n for n in listed if n["id"] == nas)["deposit"]


def test_the_nas_says_which_rights_it_applies(hub):  # noqa: F811
    project, _pin = hub
    runtime = licensed(project)
    until = int(time.time()) + 86400
    with client_of(runtime) as c:
        nas = writer(c, runtime, project, Signer(), TEXT)
        got = state(c, project, nas)
        assert got["allow"] == sorted(TEXT)
        assert got["rights_pending"] == [] and got["folders"] is False
        vitals(runtime, nas, rights=[["access.close", "rights.change"], {"folders.read": until}])
        got = state(c, project, nas)
        assert got["allow"] == ["access.close", "rights.change"]
        assert [p["right"] for p in got["rights_pending"]] == ["folders.read"]
        assert got["rights_pending"][0]["from"].startswith("20")
        # Un ordre qu'un droit retiré refuserait ne se prépare plus.
        refused = prepare(c, project, act="packages.update", nas=[nas]).json()["refused"]
        assert refused == [{"nas": nas, "reason": "not_allowed"}]
        # Et le NAS reste à mettre à jour par clé d'accès, même sans aucune action.
        vitals(runtime, nas, 2, rights=[[], {}])
        assert state(c, project, nas)["allow"] == []
        assert runtime.fleet.deposits.text_writer(nas)[1]
        # Un programme d'avant n'en dit rien : ce que dit le texte.
        vitals(runtime, nas, 3, samples=[[0, [["cpu", "", 3]]]])
        assert state(c, project, nas)["allow"] == sorted(TEXT)


def test_a_nas_that_just_started_keeps_the_rights_it_said(hub):  # noqa: F811
    """Son premier dépôt ne fait que l'annoncer, sans constante ni droit : le hub ne revient pas à
    ceux du texte en attendant le suivant (vu sur le NAS d'essai, 2026-12-23)."""
    project, _pin = hub
    runtime = licensed(project)
    until = int(time.time()) + 86400
    with client_of(runtime) as c:
        nas = writer(c, runtime, project, Signer(), TEXT)
        vitals(runtime, nas, rights=[["rights.change"], {"folders.read": until}])
        vitals(runtime, nas, 2)
        got = state(c, project, nas)
        assert got["allow"] == ["rights.change"]
        assert [p["right"] for p in got["rights_pending"]] == ["folders.read"]


def test_a_new_text_forgets_the_rights_of_the_last_one(hub):  # noqa: F811
    project, _pin = hub
    runtime = licensed(project)
    signer = Signer()
    with client_of(runtime) as c:
        nas = writer(c, runtime, project, signer, TEXT)
        vitals(runtime, nas, rights=[["rights.change"], {}])
        store = runtime.fleet.deposits
        token = store.issue(nas, "access.close", signer.text_key(), "a" * 64)
        assert state(c, project, nas)["allow"] == ["rights.change"]
        store.authenticate(nas.ljust(64, "0"), token)
        assert state(c, project, nas)["allow"] == ["access.close"]


def test_prepare_signs_the_whole_list_in_the_order_of_the_protocol(hub):  # noqa: F811
    project, _pin = hub
    runtime = licensed(project)
    signer = Signer()
    with client_of(runtime) as c:
        nas = writer(c, runtime, project, signer, TEXT)
        wanted = ["folders.read", "rights.change", "access.open", "access.close"]
        got = prepare(c, project, act="rights.change", nas=[nas], rights=wanted).json()
        assert json.loads(got["order"])["args"] == {
            nas: ["access.close", "access.open", "rights.change", "folders.read"]
        }
        sent = submit(c, project, got["order"], signer.sign(got["order"].encode())).json()
        assert sent["queued"] == [nas]


def test_prepare_has_nothing_to_do_when_nothing_changes(hub):  # noqa: F811
    project, _pin = hub
    runtime = licensed(project)
    until = int(time.time()) + 86400
    with client_of(runtime) as c:
        nas = writer(c, runtime, project, Signer(), TEXT)
        got = prepare(c, project, act="rights.change", nas=[nas], rights=list(TEXT)).json()
        assert got["refused"] == [{"nas": nas, "reason": "nothing_to_do"}]
        # Un droit qui attend déjà compte comme voulu ; le laisser de côté l'annule.
        vitals(runtime, nas, rights=[list(TEXT), {"folders.read": until}])
        same = prepare(
            c, project, act="rights.change", nas=[nas], rights=[*TEXT, "folders.read"]
        ).json()
        assert same["order"] is None
        assert prepare(c, project, act="rights.change", nas=[nas], rights=list(TEXT)).json()[
            "order"
        ]


@pytest.mark.parametrize(
    "extra",
    [
        {},
        {"rights": ["reboot"]},
        {"rights": ["program.update"]},
        {"rights": ["access.open"]},
        {"rights": ["access.close", "access.close"]},
    ],
)
def test_prepare_refuses_other_rights(hub, extra):  # noqa: F811
    project, _pin = hub
    with client_of(licensed(project)) as c:
        got = prepare(c, project, act="rights.change", nas=["abcd1234"], **extra)
        assert got.status_code in (400, 422)


def test_a_text_without_that_word_never_changes_its_rights(hub):  # noqa: F811
    project, _pin = hub
    runtime = licensed(project)
    with client_of(runtime) as c:
        nas = writer(c, runtime, project, Signer(), ("access.close",))
        got = prepare(c, project, act="rights.change", nas=[nas], rights=["access.close"]).json()
        assert got["refused"] == [{"nas": nas, "reason": "not_allowed"}]


def test_an_added_right_rings_a_removed_one_does_not():
    now = 1_800_000_000.0
    detail = f"rights:{int(now) + 86400}:access.open,folders.read"
    event = outcome_event("rights.change", "done", None, detail, "fr", now)
    assert event["ring"] is True and event["key"] == "order:rights.change"
    assert event["title"] == "Des droits de plus sur ce NAS dans 24 h"
    assert "ouvrir SSH" in event["observed"] and "lire le poids des dossiers" in event["observed"]
    assert "Fulmar" in event["advice"]
    english = outcome_event("rights.change", "done", None, detail, "en", now)
    assert "open SSH" in english["observed"]
    assert outcome_event("rights.change", "done", None, "rights", "fr", now) is None


@pytest.mark.parametrize(
    "a",
    [
        {},
        [[]],
        [["access.close"], []],
        [["access.close", "access.close"], {}],
        [["Pas un mot"], {}],
        [[1], {}],
        [["access.close"], {"access.open": "demain"}],
        [["access.close"], {"access.open": True}],
        [["access.close"], {"access.open": -1}],
        [["access.close"], {"access.open": 2**39}],  # une date que rien ne sait écrire
        [["a.b"] * 40, {}],
    ],
)
def test_strange_rights_are_refused(a):
    with pytest.raises(Invalid):
        parse_vitals({"v": 1, "k": "vitals", "b": BOOT, "n": 1, "h": "a" * 64, "s": [], "a": a})


def test_a_right_of_a_newer_program_is_ignored_not_refused():
    raw = {"v": 1, "k": "vitals", "b": BOOT, "n": 1, "h": "a" * 64, "s": []}
    got = parse_vitals(raw | {"a": [["access.close", "new.right"], {}]})
    assert got.rights == (("access.close",), {})


# --- Lire le poids des dossiers : la ligne S du texte ---


def built(folders: bool) -> str:
    return build_text(
        "hub.example:1", ["ab" * 32], "t" * 43, "abcd1234", hub_key="K" * 43, folders=folders
    )


def test_the_folders_line_is_absent_by_default_and_leaves_the_fingerprint_alone():
    without, with_line = built(False), built(True)
    assert "S='" not in without
    assert with_line.replace("S='folder-sizes'\n", "") == without
    assert text_fingerprint(with_line) == text_fingerprint(without) == current_text_fingerprint()
    assert text_values(with_line)["S"] == "folder-sizes" and "S" not in text_values(without)


def test_the_program_computes_the_same_fingerprint_and_reads_the_permission():
    program.load(built(True))
    assert program.F == current_text_fingerprint() and program.folders_allowed()
    program.load(built(False))
    assert program.F == current_text_fingerprint() and not program.folders_allowed()
    # Une autre valeur n'est ni la permission, ni passée sous silence.
    program.load(built(True).replace("folder-sizes", "everything"))
    assert program.F != current_text_fingerprint() and not program.folders_allowed()
    program.load(_text())


def test_a_text_may_allow_reading_folder_sizes_without_any_action(hub):  # noqa: F811
    project, _pin = hub
    runtime = licensed(project)
    with client_of(runtime) as c:
        got = add(c, project, folders=True).json()
        nas, text = got["nas"]["id"], got["text"]
        assert "\nS='folder-sizes'\n" in text and "\nA=''\n" in text
        assert state(c, project, nas)["folders"] is False  # pas encore collé
        runtime.fleet.deposits.authenticate(nas.ljust(64, "0"), text_values(text)["T"])
        assert state(c, project, nas)["folders"] is True


def test_rights_are_the_actions_and_one_reading():
    assert rv.RIGHTS == (*rv.ACTS, "folders.read")
