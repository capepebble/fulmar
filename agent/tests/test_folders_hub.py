"""Le poids des dossiers, au hub (conception 2026-12-23-pour-la-0.7.0, section 8) : demandé par la
console seule, remis ensemble tranche par tranche, gardé jusqu'à ce qu'on l'efface."""

from __future__ import annotations

import json
import re

import pytest

from nas_agent.deposit import folders as hub_folders
from nas_agent.deposit.model import Invalid, parse_vitals
from nas_agent.releveur import releveur as rv
from tests.test_hub import add, client_of, deposit, headers, member_headers, survey_body
from tests.test_orders_hub import hub, licensed  # noqa: F401
from tests.test_releveur_folders import finish
from tests.test_releveur_folders import nas as shares  # noqa: F401

BOOT = "0123456789abcdef"
ROOT = [-1, "", 900, 3, 100, 1_700_000_000]


class Bench:
    """Un NAS relié en gratuit, qui permet la lecture du poids des dossiers."""

    def __init__(self, c, runtime, project, folders=True):
        self.c, self.runtime, self.project, self.seq = c, runtime, project, 0
        got = add(c, project, folders=folders).json()
        self.id = got["nas"]["id"]
        token = re.search(r"^T='([^']+)'$", got["text"], re.MULTILINE).group(1)
        self.secret = self.id.ljust(64, "0")
        assert deposit(runtime, "survey", survey_body(), token=token, secret=self.secret)

    def vitals(self, f=None):
        """Des constantes, et ce que le hub répond pour les dossiers."""
        self.seq += 1
        text = self.runtime.deposit_store.active_text(self.id) or "ab" * 32
        body = {"v": 1, "k": "vitals", "b": BOOT, "n": self.seq, "h": text, "s": []}
        if f is not None:
            body["f"] = f
        self.runtime.deposit_store._conn.execute("UPDATE member SET vitals_at = NULL")
        got = deposit(self.runtime, "vitals", body, secret=self.secret)
        assert got.status_code in (200, 204), got.status_code
        return got.json().get("f") if got.status_code == 200 else None

    def url(self, rest=""):
        return f"/v1/fleet/{self.id}/folders{rest}"

    def state(self):
        got = self.c.get(self.url(), headers=headers(self.project))
        assert got.status_code == 200
        return got.json()

    def ask(self, share="photos", files=False):
        body = {"share": share, "files": files}
        return self.c.post(self.url(), json=body, headers=headers(self.project))

    def result(self, share="photos"):
        return self.c.get(
            self.url("/result"), params={"share": share}, headers=headers(self.project)
        )


@pytest.fixture
def bench(hub):  # noqa: F811
    project, _pin = hub
    runtime = licensed(project)
    with client_of(runtime) as c:
        yield Bench(c, runtime, project)


def said(scan, **more):
    return {"i": scan, "n": 3, "b": 900, "d": 1, "no": 0, "c": 0, "t": 12, **more}


def test_asked_then_read_then_kept(bench):
    assert bench.state() == {"allowed": True, "scan": None, "results": []}
    assert bench.vitals() is None
    assert bench.ask(files=True).status_code == 202
    ask = bench.vitals()
    assert ask == {"id": ask["id"], "share": "photos", "files": 1}
    # Pas encore pris (réponse perdue) : redit.
    assert bench.vitals() == ask
    assert bench.vitals(said(ask["id"])) is None
    scan = bench.state()["scan"]
    assert scan["state"] == "running" and scan["said"]["files"] == 3 and not scan["said"]["sending"]
    first = said(ask["id"], of=2, k=0, r=[ROOT, [0, "été", 800, 2, 800, 1_700_000_000]])
    assert bench.vitals(first) is None
    assert bench.state()["scan"]["said"]["sending"] is True
    done = bench.vitals(said(ask["id"], of=2, k=1, r=[["été", "a.raw", 700, 1_700_000_000]]))
    assert done == {"id": ask["id"], "ok": 1}
    state = bench.state()
    assert state["scan"] is None
    (kept,) = state["results"]
    assert kept["share"] == "photos" and kept["bytes"] == 900 and kept["at"].startswith("20")
    got = bench.result().json()
    assert got["rows"] == [ROOT, [0, "été", 800, 2, 800, 1_700_000_000]]
    assert got["biggest"] == [["été", "a.raw", 700, 1_700_000_000]]


def test_a_hub_that_restarted_asks_for_the_slices_again(bench):
    bench.ask()
    scan = bench.vitals()["id"]
    bench.vitals(said(scan, of=2, k=0, r=[ROOT]))
    bench.runtime.deposit_store.folders._parts.clear()
    # Le NAS envoie la suite, puis croit avoir tout dit.
    assert bench.vitals(said(scan, of=2, k=1, r=[[0, "a", 5, 1, 5, 0]])) is None
    assert bench.vitals(said(scan, of=2)) == {"id": scan, "k": 0}
    assert bench.vitals(said(scan, of=2, k=0, r=[ROOT])) == {"id": scan, "ok": 1}
    assert len(bench.result().json()["rows"]) == 2


def test_a_nas_that_forgot_says_the_reading_was_interrupted(bench):
    bench.ask()
    bench.vitals(said(bench.vitals()["id"]))
    assert bench.vitals() is None
    scan = bench.state()["scan"]
    assert (scan["state"], scan["why"]) == ("failed", "interrupted")
    # On peut redemander aussitôt.
    assert bench.ask().status_code == 202
    assert bench.state()["scan"]["state"] == "asked"


def test_what_the_nas_refuses_is_told(bench):
    bench.ask()
    scan = bench.vitals()["id"]
    assert bench.vitals({"i": scan, "x": "locked"}) == {"id": scan, "ok": 1}
    assert bench.state()["scan"]["why"] == "locked"


def test_stopping_tells_the_nas_and_forgets(bench):
    bench.ask()
    scan = bench.vitals()["id"]
    bench.vitals(said(scan))
    stop = bench.c.delete(bench.url("/scan"), headers=headers(bench.project))
    assert stop.status_code == 204 and bench.state()["scan"] is None
    assert bench.vitals(said(scan)) == {"id": scan, "ok": 1}
    assert bench.vitals() is None
    # Un autre, demandé avant que le NAS ne lâche le premier.
    bench.ask("films")
    assert bench.vitals(said(scan))["share"] == "films"


def test_one_at_a_time_and_a_silent_nas_does_not_hold_it_for_ever(bench, monkeypatch):
    assert bench.ask().status_code == 202
    again = bench.ask("films")
    assert again.status_code == 409 and again.json()["code"] == "busy"
    monkeypatch.setattr(hub_folders, "ASK_FOR_S", -1)
    assert bench.state()["scan"]["why"] == "no_answer"
    assert bench.vitals() is None
    assert bench.ask("films").status_code == 202


def test_slices_are_bounded_as_they_come(bench):
    bench.ask()
    scan = bench.vitals()["id"]
    bench.vitals(said(scan))
    held = bench.runtime.deposit_store.folders._parts
    folder = [0, "x", 1, 1, 1, 1]
    bench.vitals(said(scan, of=9, k=0, r=[[-1, "", 9, 9, 9, 9], *[folder] * 2000]))
    assert held
    # La même tranche, redite, ne compte qu'une fois.
    bench.vitals(said(scan, of=9, k=0, r=[[-1, "", 9, 9, 9, 9], *[folder] * 2000]))
    assert bench.state()["scan"]["state"] == "running"
    bench.vitals(said(scan, of=9, k=1, r=[folder] * 2000))
    assert bench.state()["scan"]["why"] == "error" and not held


def test_the_number_of_slices_never_changes(bench):
    bench.ask()
    scan = bench.vitals()["id"]
    bench.vitals(said(scan, of=3, k=0, r=[[-1, "", 9, 9, 9, 9]]))
    bench.vitals(said(scan, of=200, k=1, r=[]))
    assert bench.state()["scan"]["why"] == "error"


def test_a_reading_does_not_last_for_ever(bench, monkeypatch):
    bench.ask()
    scan = bench.vitals()["id"]
    bench.vitals(said(scan, of=3, k=0, r=[[-1, "", 9, 9, 9, 9]]))
    folders = bench.runtime.deposit_store.folders
    late = folders._clock() + 86_401
    monkeypatch.setattr(folders, "_clock", lambda: late)
    assert bench.state()["scan"]["why"] == "interrupted"
    assert not folders._parts


def test_a_new_result_replaces_the_last_one_which_stays_until_then(bench):
    for weight in (900, 500):
        bench.ask()
        scan = bench.vitals()["id"]
        if weight == 500:
            assert bench.result().json()["bytes"] == 900
        root = [-1, "", weight, 1, weight, 0]
        bench.vitals(said(scan, of=1, k=0, r=[root]) | {"b": weight})
    assert len(bench.state()["results"]) == 1 and bench.result().json()["bytes"] == 500


def test_erased_on_demand_and_with_the_nas(bench):
    for share in ("photos", "films"):
        bench.ask(share)
        bench.vitals(said(bench.vitals()["id"], of=1, k=0, r=[ROOT]))
    erase = {"params": {"share": "photos"}, "headers": headers(bench.project)}
    assert bench.c.delete(bench.url("/result"), **erase).status_code == 204
    assert bench.c.delete(bench.url("/result"), **erase).status_code == 404
    assert bench.result().status_code == 404 and bench.result("films").status_code == 200
    bench.ask("films")
    gone = bench.c.delete(f"/v1/fleet/{bench.id}", headers=headers(bench.project))
    assert gone.status_code == 204
    conn = bench.runtime.deposit_store._conn
    for table in ("folder_scan", "folder_result"):
        assert conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone() == (0,)  # noqa: S608


def test_a_nas_that_does_not_allow_it_is_never_asked(hub):  # noqa: F811
    project, _pin = hub
    runtime = licensed(project)
    with client_of(runtime) as c:
        bench = Bench(c, runtime, project, folders=False)
        assert bench.state()["allowed"] is False
        refused = bench.ask()
        assert refused.status_code == 403 and refused.json()["code"] == "not_allowed"
        assert bench.vitals() is None


@pytest.mark.parametrize("share", ["", "a/b", "../etc", "a\nb", "x" * 65])
def test_only_a_plain_name_is_asked(bench, share):
    assert bench.ask(share).status_code == 422


def test_only_the_console_sees_folder_names(bench):
    body = {"label": "ia"}
    url = f"/v1/fleet/{bench.id}/tokens"
    token = bench.c.post(url, json=body, headers=headers(bench.project)).json()["token"]
    for bad in ({}, {"Authorization": f"Bearer {token}"}, member_headers(bench.project, bench.id)):
        assert bench.c.get(bench.url(), headers=bad).status_code in (401, 403)
        asked = bench.c.post(bench.url(), json={"share": "photos"}, headers=bad)
        assert asked.status_code in (401, 403)
    ops = bench.c.get("/openapi.json", headers=headers(bench.project)).text
    assert "/folders" not in ops


ID = "0123456789abcdef"


@pytest.mark.parametrize(
    "f",
    [
        [],
        {"i": "x"},
        {"i": ID},
        {"i": ID, "x": "Un mot"},
        said(ID, n=-1),
        said(ID, n=True),
        said(ID, c=2),
        said(ID, of=0),
        said(ID, of=9999),
        said(ID, k=0, r=[ROOT]),
        said(ID, of=1, k=1, r=[ROOT]),
        said(ID, of=1, k=0, r=[[0, "a\nb", 1, 1, 1, 0]]),
        said(ID, of=1, k=0, r=[[0, "\ud800", 1, 1, 1, 0]]),
        said(ID, of=1, k=0, r=[[0, "x" * 256, 1, 1, 1, 0]]),
        said(ID, of=1, k=0, r=[[0, "a", 1, 1, 1, 2**60]]),
        said(ID, of=1, k=0, r=[[0, "a", 1.5, 1, 1, 0]]),
        said(ID, of=1, k=0, r=[[0, "a", 1]]),
        said(ID, of=1, k=0, r="tout"),
    ],
)
def test_strange_slices_are_refused(f):
    body = {"v": 1, "k": "vitals", "b": BOOT, "n": 1, "h": "ab" * 32, "s": [], "f": f}
    with pytest.raises(Invalid):
        parse_vitals(body)


@pytest.mark.parametrize(
    "rows",
    [
        [],
        [[0, "a", 1, 1, 1, 0]],  # pas de racine
        [ROOT, [1, "a", 1, 1, 1, 0]],  # son propre parent
        [ROOT, ROOT],
        [ROOT, ["", "f", 1, 0], [0, "a", 1, 1, 1, 0]],  # un dossier après les fichiers
        [ROOT] + [["", "f", 1, 0]] * 51,
    ],
)
def test_slices_that_do_not_hold_together_are_an_error(bench, rows):
    bench.ask()
    scan = bench.vitals()["id"]
    assert bench.vitals(said(scan, of=1, k=0, r=rows)) == {"id": scan, "ok": 1}
    assert bench.state()["scan"]["why"] == "error"
    assert bench.result().status_code == 404


def test_the_real_program_and_the_real_hub_understand_each_other(bench, shares, monkeypatch):  # noqa: F811
    """Le parcours du programme, porté tel quel au hub, constantes après constantes."""
    monkeypatch.setattr(rv, "FS_CHUNK", 300)
    for i in range(12):
        shares.put(f"annee {i:02d}/été/f{i}", (i + 1) * 4096)
    bench.ask(files=True)
    f = None
    for _turn in range(60):
        answer = bench.vitals(f)
        if answer is not None:
            rv.fs_ask(json.dumps({"o": [], "f": answer}))
            finish()
        elif f is not None:
            rv.fs_sent(f)
        f = rv.fs_said().get("f")
        if f is None:
            break
    got = bench.result().json()
    assert len(got["rows"]) == 25 and len(got["biggest"]) == 12
    assert got["rows"][0][2] == got["bytes"] == sum((i + 1) * 4096 for i in range(12))
    assert bench.state()["scan"] is None and rv.fs_said() == {}
