"""« Ignorer » et « Plus tard » tenus par le hub (revue du 2026-12-21) : un choix fait dans la
console vaut aussi pour les alertes et les téléphones."""

from __future__ import annotations

import json
import re
from datetime import UTC, datetime, timedelta

import pytest

from nas_agent.app_factory import build_runtime
from nas_agent.aside import Aside, Later, situation
from nas_agent.relay.alerts import Memory, detect
from nas_agent.relay.state import BuiltState
from tests.test_hub import add, client_of, deposit, headers, hub, member_headers, survey_body

__all__ = ["hub"]

NOW = datetime(2026, 12, 22, 8, 0, tzinfo=UTC)
CHECK = "accounts.two_factor"


def checks(client, project, member_id, lang="en"):
    r = client.get(
        f"/nas/{member_id}/v1/audit/checks",
        headers={**member_headers(project, member_id), "Accept-Language": lang},
    )
    assert r.status_code == 200, r.text
    data = r.json()["data"]
    return data["summary"], {c["id"]: c for c in data["checks"]}


def linked(client, project, runtime, **body):
    got = add(client, project, **body).json()
    token = re.search(r"^T='([^']+)'$", got["text"], re.MULTILINE).group(1)
    secret = body.get("name", "Bureau").encode().hex().ljust(64, "0")[:64]
    assert deposit(runtime, "survey", survey_body(), token, secret).status_code == 204
    return got["nas"]["id"]


# --- La situation : l'état et les sujets en cause, sans leurs valeurs ---


def test_a_situation_ignores_values_and_order():
    a = situation("warning", ["/volume1: 83 %", "/volume2: 91 %"])
    assert a == situation("warning", ["/volume2 : 92 %", "/volume1 : 84 %"])
    assert a != situation("failed", ["/volume1: 83 %", "/volume2: 91 %"])
    assert a != situation("warning", ["/volume1: 83 %"])


def test_a_pause_holds_until_its_date_or_a_new_situation():
    key = situation("warning", ["Disk 3"])
    rules = Aside(later={"storage.disks": Later(NOW + timedelta(days=30), "budget", key)})
    held = rules.of("storage.disks", "warning", lambda: key, NOW)
    assert (held.kind, held.note) == ("later", "budget")
    assert rules.of("storage.disks", "warning", lambda: key, NOW + timedelta(days=31)) is None
    other = situation("warning", ["Disk 3", "Disk 4"])
    assert rules.of("storage.disks", "warning", lambda: other, NOW) is None
    # Un contrôle revenu au vert n'est plus en pause.
    assert rules.of("storage.disks", "ok", lambda: key, NOW) is None
    assert rules.of("storage.volumes", "warning", lambda: key, NOW) is None


def test_ignoring_says_its_scope():
    rules = Aside(everywhere=frozenset({"ups.configured"}), here=frozenset({"access.ssh"}))
    assert rules.of("ups.configured", "warning", str, NOW).scope == "fleet"
    assert rules.of("access.ssh", "ok", str, NOW).scope == "nas"


# --- Au hub ---


def test_ignoring_a_check_takes_it_out_of_the_count(hub):
    project, _pin = hub
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        one = linked(c, project, runtime)
        two = linked(c, project, runtime, name="Atelier")
        before, seen = checks(c, project, one)
        bad = next(
            k for k, x in seen.items() if x["status"] == "failed" and x["severity"] != "info"
        )
        assert seen[bad]["aside"] is None
        url = "/v1/fleet/aside/ignored"
        r = c.put(
            url, json={"scope": one, "check_id": bad, "ignored": True}, headers=headers(project)
        )
        assert r.status_code == 200
        assert r.json()["nas"][one]["ignored"] == [bad]
        after, seen = checks(c, project, one)
        assert seen[bad]["aside"] == {
            "kind": "ignored",
            "scope": "nas",
            "until": None,
            "note": "",
        }
        # Il se lit encore, il ne compte plus.
        assert seen[bad]["status"] == "failed"
        assert after["failed"] == before["failed"] - 1
        assert after["aside"] == before["aside"] + 1
        assert (
            sum(after[k] for k in ("ok", "warning", "failed", "unknown", "aside"))
            == (after["total"])
        )
        assert checks(c, project, two)[1][bad]["aside"] is None
        # Sur tout le parc.
        body = {"scope": "*", "check_id": bad, "ignored": True}
        assert c.put(url, json=body, headers=headers(project)).json()["everywhere"] == [bad]
        assert checks(c, project, two)[1][bad]["aside"]["scope"] == "fleet"
        # Refusés : un contrôle inconnu, un NAS inconnu, un jeton qui ne gère pas le parc.
        for scope, check, code in ((one, "no.such", 404), ("ffff0000", bad, 404)):
            body = {"scope": scope, "check_id": check, "ignored": True}
            assert c.put(url, json=body, headers=headers(project)).status_code == code
    # Retrouvé au démarrage suivant, et repris d'un geste.
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        got = c.get("/v1/fleet/aside", headers=headers(project)).json()
        assert (got["everywhere"], got["nas"][one]["ignored"]) == ([bad], [bad])
        assert runtime.fleet.runtimes()[two].engine.settings.aside.everywhere == {bad}
        for scope in ("*", one):
            body = {"scope": scope, "check_id": bad, "ignored": False}
            assert c.put(url, json=body, headers=headers(project)).status_code == 200
        assert c.get("/v1/fleet/aside", headers=headers(project)).json() == {
            "everywhere": [],
            "nas": {},
        }


def test_later_holds_in_every_language_and_ends_by_itself(hub):
    project, _pin = hub
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        nas = linked(c, project, runtime)
        _summary, seen = checks(c, project, nas)
        bad = next(k for k, x in seen.items() if x["status"] in ("failed", "warning"))
        good = next(k for k, x in seen.items() if x["status"] == "ok")
        until = (datetime.now(UTC) + timedelta(days=30)).isoformat()
        url = f"/v1/fleet/{nas}/aside/later"

        def later(**body):
            return c.put(
                url,
                json={"check_id": bad, "until": until, "note": "", **body},
                headers=headers(project),
            )

        assert later(note="  budget\n en mars ").status_code == 200
        for lang in ("en", "fr"):
            mark = checks(c, project, nas, lang)[1][bad]["aside"]
            assert (mark["kind"], mark["note"]) == ("later", "budget en mars")
        # Rien du NAS n'est écrit : une empreinte, la date et la note.
        kept = json.loads((project.data_dir / "nas" / nas / "aside.json").read_text())
        assert set(kept["later"][bad]) == {"until", "note", "key"}
        assert re.fullmatch(r"[0-9a-f]{64}", kept["later"][bad]["key"])
        # Refusés : rien à mettre en pause, une date passée ou trop loin.
        assert later(check_id=good).status_code == 409
        past = (datetime.now(UTC) - timedelta(days=1)).isoformat()
        far = (datetime.now(UTC) + timedelta(days=400)).isoformat()
        assert later(until=past).status_code == 422
        assert later(until=far).status_code == 422
        # Repris d'un geste.
        assert c.delete(f"{url}/{bad}", headers=headers(project)).status_code == 204
        assert checks(c, project, nas)[1][bad]["aside"] is None


def test_a_damaged_file_sets_nothing_aside(hub):
    project, _pin = hub
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        nas = linked(c, project, runtime)
    (project.data_dir / "nas" / nas / "aside.json").write_text("{not json")
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        assert c.get("/v1/fleet/aside", headers=headers(project)).json()["nas"] == {}


# --- Les alertes ---


def built(status, *, muted=(), failed=False, run="1"):
    return BuiltState(
        content={"checks": []},
        digest="",
        checks={"access.ssh": (status, "SSH", "SSH open.")},
        backups={"7": {"name": "Cloud", "failed": failed, "run": run, "error": None}},
        muted=frozenset(muted),
    )


@pytest.mark.parametrize("muted", [(), ("access.ssh",)])
def test_a_check_set_aside_does_not_ring(muted):
    memory = Memory()
    detect(built("ok"), memory, NOW)
    events = detect(built("failed", muted=muted), memory, NOW)
    assert [e["id"] for e in events] == ([] if muted else ["access.ssh"])
    # Repris alors qu'il va toujours mal : déjà connu, il ne sonne pas ; un retour au vert, si.
    assert detect(built("failed"), memory, NOW) == []
    assert [e["level"] for e in detect(built("ok"), memory, NOW)] == ["recovered"]


def test_failed_backups_set_aside_do_not_ring_at_each_run():
    memory = Memory()
    detect(built("ok"), memory, NOW)
    muted = ("backup.last_result",)
    assert detect(built("ok", failed=True, run="2", muted=muted), memory, NOW) == []
    assert detect(built("ok", failed=True, run="3", muted=muted), memory, NOW) == []
    events = detect(built("ok", failed=True, run="4"), memory, NOW)
    assert [e["kind"] for e in events] == ["backup"]
