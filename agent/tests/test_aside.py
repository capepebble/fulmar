"""« Ignorer » et « Plus tard » tenus par le hub (revue du 2026-12-21) : un choix fait dans la
console vaut aussi pour les alertes et les téléphones."""

from __future__ import annotations

import json
import re
import time
from datetime import UTC, datetime, timedelta

import pytest

from nas_agent.app_factory import build_runtime
from nas_agent.aside import Aside, Fact, ItemRule, Later, dump, item_key, read_items, situation
from nas_agent.relay.alerts import Memory, detect
from nas_agent.relay.state import BuiltState
from tests.test_checks_2026_11_26 import smart_with
from tests.test_hub import add, client_of, deposit, headers, hub, member_headers, survey_body

__all__ = ["hub"]

NOW = datetime(2026, 12, 22, 8, 0, tzinfo=UTC)


class Clock:
    now = time.time()

    def __call__(self):
        return self.now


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


# --- Un disque seul (2026-12-23) ---


DISKS = "storage.disk_wear"


def test_a_rule_holds_until_a_counter_rises():
    rule = ItemRule("ignored", None, "", "failed", {"reallocated": 287, "pending": 3})
    fact = Fact("Drive 7", "k", "failed", {"reallocated": 287, "pending": 0})
    assert not rule.worse(fact)
    more = Fact("Drive 7", "k", "failed", {"reallocated": 295, "pending": 0})
    assert rule.worse(more)
    assert rule.risen(more) == ("reallocated", 287, 295)
    # Un compteur de plus que ce qu'on savait compter, ou une gravité qui monte.
    assert rule.worse(Fact("Drive 7", "k", "failed", {"cable": 1}))
    softer = ItemRule("ignored", None, "", "warning", {})
    assert softer.worse(Fact("Drive 7", "k", "failed", {}))


def test_the_file_keeps_items_and_drops_what_is_over(tmp_path):
    key = item_key("serial:X")
    rules = {
        DISKS: {
            key: ItemRule("later", NOW + timedelta(days=3), "mars", "failed", {"pending": 2}),
            item_key("serial:Y"): ItemRule("later", NOW - timedelta(days=3), "", "failed", {}),
        }
    }
    (tmp_path / "aside.json").write_text(dump((), {}, NOW, rules))
    assert "serial" not in (tmp_path / "aside.json").read_text()
    kept = read_items(tmp_path)
    assert list(kept[DISKS]) == [key]
    assert kept[DISKS][key].counts == {"pending": 2}
    # Abîmée, une règle ne met rien de côté.
    raw = json.loads((tmp_path / "aside.json").read_text())
    raw["items"][DISKS][key]["counts"] = {"pending": "2"}
    (tmp_path / "aside.json").write_text(json.dumps(raw))
    assert read_items(tmp_path) == {}


def worn_body(seq, **smart):
    """Le relevé du NAS d'essai, son disque abîmé."""
    body = survey_body(seq)
    read = next(r for r in body["r"] if r[:2] == ["Storage.CGI.Smart", "get_health_info"])
    read[5] = smart_with(**smart)
    return body


def test_a_disk_is_set_aside_through_the_hub(hub, monkeypatch):
    project, _pin = hub
    runtime = build_runtime(project)
    monkeypatch.setattr(runtime.deposit_store, "_clock", clock := Clock())
    with client_of(runtime) as c:
        got = add(c, project).json()
        token = re.search(r"^T='([^']+)'$", got["text"], re.MULTILINE).group(1)
        secret, nas = "ab" * 32, got["nas"]["id"]

        def survey(seq, **smart):
            clock.now += 600
            body = worn_body(seq, **smart)
            assert deposit(runtime, "survey", body, token, secret).status_code == 204
            return checks(c, project, nas)[1][DISKS]

        def aside(**body):
            return c.put(
                f"/v1/fleet/{nas}/aside/item",
                json={"check_id": DISKS, "name": "Drive 1", "kind": "ignored", **body},
                headers=headers(project),
            )

        assert survey(1, reallocated=12)["status"] == "warning"
        assert aside(note=" déjà\n vu ").status_code == 200
        check = checks(c, project, nas)[1][DISKS]
        assert (check["status"], check["aside"]["kind"]) == ("warning", "ignored")
        assert check["items_aside"] == [
            {
                "name": "Drive 1",
                "kind": "ignored",
                "level": "warning",
                "until": None,
                "note": "déjà vu",
            }
        ]
        # Rien du NAS n'est écrit, que ses compteurs et une empreinte.
        kept = (project.data_dir / "nas" / nas / "aside.json").read_text()
        assert "Drive" not in kept
        # Le même compte : toujours de côté. Un secteur de plus : il revient.
        assert survey(2, reallocated=12)["aside"] is not None
        back = survey(3, reallocated=13)
        assert (back["aside"], back["items_aside"]) == (None, [])
        assert "12, then 13 reallocated sectors" in back["observed"]
        # « Plus tard » demande une date, et elle seule.
        until = (datetime.now(UTC) + timedelta(days=30)).isoformat()
        assert aside(kind="later").status_code == 422
        assert aside(until=until).status_code == 422
        assert aside(kind="later", until=until).status_code == 200
        assert checks(c, project, nas)[1][DISKS]["aside"]["kind"] == "later"
        # Suivi de nouveau, par le disque ou par le contrôle entier.
        assert aside(kind="follow").status_code == 200
        assert checks(c, project, nas)[1][DISKS]["aside"] is None
        assert aside().status_code == 200
        body = {"scope": nas, "check_id": DISKS, "ignored": False}
        r = c.put("/v1/fleet/aside/ignored", json=body, headers=headers(project))
        assert r.status_code == 200
        assert checks(c, project, nas)[1][DISKS]["aside"] is None
        # Refusés : un disque qui n'est pas en cause, un contrôle inconnu.
        assert aside(name="Drive 9").status_code == 409
        assert aside(check_id="no.such").status_code == 404
