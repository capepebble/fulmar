"""Carte sur table (conception 2026-11-26-carte-sur-table) : agent.access montre ce que Fulmar
fait sur le NAS sans secret ni adresse d'appelant. Depuis le bloc 1 du 2026-12-08, le NAS se lit
par son releveur : ni compte de DSM, ni écriture, ni détachement."""

import re
from dataclasses import replace
from datetime import UTC, datetime

from nas_agent.app_factory import build_runtime
from nas_agent.config import SynologySettings
from tests.conftest import needs_relay
from tests.test_hub import (  # noqa: F401
    CIDR,
    CONSOLE,
    add,
    client_of,
    deposit,
    headers,
    hub,
    member_headers,
    survey_body,
)


def a_phone(runtime, name="iPhone de test"):
    from nas_agent.relay import protocol as p

    k = p.KeyPair.generate()
    runtime.relay.store.add_device(
        k.id, k.sign_public, k.box_public, name, "direct", datetime.now(UTC), 0
    )
    return k.id


def linked(c, runtime, project):
    """Un NAS relié, et son premier relevé déposé."""
    got = add(c, project).json()
    member_id = got["nas"]["id"]
    token = re.search(r"^T='([^']+)'$", got["text"], re.MULTILINE).group(1)
    deposit(runtime, "survey", survey_body(), token=token)
    return member_id, runtime.fleet.runtimes()[member_id]


@needs_relay
def test_access_of_a_linked_nas_shows_everything_but_secrets(hub):  # noqa: F811
    project, _pin = hub
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        member_id, member = linked(c, runtime, project)
        _info, claude = member.tokens.create("claude-mcp", ["system:read"], cidrs=["100.64.0.0/10"])
        a_phone(member)
        mine = member_headers(project, member_id)
        c.get(f"/nas/{member_id}/v1/system/info", headers=mine)
        r = c.get(f"/nas/{member_id}/v1/agent/access", headers=mine)
    assert r.status_code == 200, r.text
    data = r.json()["data"]
    assert data["link"] == "releveur"
    # Rien de l'ancien compte de service : ni DSM joint, ni écriture, ni détachement.
    assert not {"dsm", "writes", "read_only", "can_detach"} & set(data)
    # Le jeton de la console pour ce NAS n'a ni l'installation ni le journal : il ne voit que
    # lui-même ; les autres se comptent.
    labels = {t["label"]: t for t in data["tokens"]}
    assert set(labels) == {"console-projet"} and data["tokens_others"] == 1
    assert "changes_dsm" not in labels["console-projet"]
    assert "100.64.0.0/10" not in r.text
    assert data["reads"]["system:read"] > 0
    assert data["phones"] == 1
    assert data["outbound"] == [{"to": "www.synology.com", "why": "synology_advisories"}]
    assert data["fleet_members"] is None and data["journal_ok"] is True
    lines = [e for e in data["journal"] if e["op"] == "system.info"]
    assert lines and lines[0]["token"] == "console-projet"
    # Jamais un secret, jamais l'adresse d'un appelant.
    text = r.text
    secret = (project.console_token_file.parent / "nas" / member_id).read_text().strip()
    # La partie secrète entière : un morceau coupé à un « _ » du secret peut tenir en une lettre.
    assert secret.split("_", 2)[2] not in text and claude.split("_", 2)[2] not in text
    assert CONSOLE[0] not in text and "secret_hash" not in text and "client_ip" not in text


def test_the_root_of_a_hub_reads_no_nas(hub):  # noqa: F811
    project, _pin = hub
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        linked(c, runtime, project)
        data = c.get("/v1/agent/access", headers=headers(project)).json()["data"]
    assert data["link"] == "none" and data["fleet_members"] == 1


def test_no_outbound_when_advisories_are_off(hub):  # noqa: F811
    project, _pin = hub
    runtime = build_runtime(replace(project, synology=SynologySettings(enabled=False)))
    with client_of(runtime) as c:
        member_id, _member = linked(c, runtime, project)
        mine = member_headers(project, member_id)
        data = c.get(f"/nas/{member_id}/v1/agent/access", headers=mine).json()["data"]
    assert data["outbound"] == []


def test_a_read_token_sees_only_itself_and_its_own_calls(hub):  # noqa: F811
    """Sans agent:setup ni audit:read, ni les autres jetons ni leurs appels : ce que garde
    agent.audit (droit audit:read) ne s'ouvre pas par system:read."""
    project, _pin = hub
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        member_id, member = linked(c, runtime, project)
        _info, raw = member.tokens.create("lecture", ["system:read"], cidrs=[CIDR])
        member.tokens.create("autre", ["system:read"], cidrs=["192.168.0.0/16"])
        mine = {"Authorization": f"Bearer {raw}"}
        c.get(f"/nas/{member_id}/v1/system/info", headers=member_headers(project, member_id))
        c.get(f"/nas/{member_id}/v1/system/info", headers=mine)
        r = c.get(f"/nas/{member_id}/v1/agent/access", headers=mine)
    data = r.json()["data"]
    assert [t["label"] for t in data["tokens"]] == ["lecture"]
    assert data["tokens_others"] == 2 and data["journal_all"] is False
    assert {line["token"] for line in data["journal"]} == {"lecture"}
    assert "192.168.0.0/16" not in r.text and "console-projet" not in r.text


def test_the_installer_sees_every_token_and_call(hub):  # noqa: F811
    project, _pin = hub
    runtime = build_runtime(project)
    runtime.tokens.create("autre", ["system:read"])
    with client_of(runtime) as c:
        data = c.get("/v1/agent/access", headers=headers(project)).json()["data"]
    assert data["tokens_others"] == 0 and data["journal_all"] is True
    assert {t["label"] for t in data["tokens"]} == {"console-projet", "autre"}
