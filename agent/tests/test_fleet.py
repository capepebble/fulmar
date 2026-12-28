"""Le parc du hub (conception 2026-11-26-parc-du-moteur), depuis le bloc 1 du 2026-12-08 : des
NAS reliés par le releveur seulement. Ce qui vaut pour tout NAS du parc ; l'ajout par le texte à
coller et les dépôts sont dans test_hub.py."""

import json
from dataclasses import replace
from pathlib import Path

from fastapi.testclient import TestClient

from nas_agent.app_factory import build_runtime
from nas_agent.config import AuditThresholds, NotifySettings, NtfySettings
from nas_agent.fleet import member_settings
from nas_agent.setup import MEMBER_SCOPES
from tests.test_hub import CIDR, add, client_of, headers, hub, member_headers  # noqa: F401

FIXTURES = Path(__file__).parent / "fixtures" / "dsm"


def test_member_token_reads_and_pairs_but_does_not_manage(hub):  # noqa: F811
    project, _pin = hub
    with client_of(build_runtime(project)) as c:
        member_id = add(c, project).json()["nas"]["id"]
        mine = member_headers(project, member_id)
        assert c.get("/v1/fleet", headers=mine).status_code == 401
    assert "fleet:manage" not in MEMBER_SCOPES and "agent:setup" not in MEMBER_SCOPES
    assert {"system:read", "audit:checks", "devices:pair"} <= MEMBER_SCOPES


def test_fleet_needs_the_fleet_right(hub):  # noqa: F811
    project, _pin = hub
    runtime = build_runtime(project)
    _, raw = runtime.tokens.create("lecture", ["system:read"], cidrs=[CIDR])
    reader = {"Authorization": f"Bearer {raw}"}
    with client_of(runtime) as c:
        assert c.get("/v1/fleet").status_code == 401
        r = c.get("/v1/fleet", headers=reader)
        assert r.status_code == 403 and r.json()["code"] == "forbidden"
        body = {"name": "Bureau", "deposit": "192.168.1.10:3420"}
        assert c.post("/v1/fleet/releveur", json=body, headers=reader).status_code == 403


def test_the_password_routes_are_gone(hub):  # noqa: F811
    """Ni ajout par l'adresse et le mot de passe d'un DSM, ni lecture de son certificat, ni
    mises à jour du parc : le hub n'a plus que l'ajout par le releveur."""
    project, _pin = hub
    with client_of(build_runtime(project)) as c:
        h = headers(project)
        body = {"host": "192.168.1.20", "port": 5001, "username": "u", "password": "p"}
        assert c.post("/v1/fleet", json=body, headers=h).status_code in (404, 405)
        assert c.post("/v1/fleet/certificate", json=body, headers=h).status_code in (404, 405)
        assert c.get("/v1/fleet/rollouts", headers=h).status_code in (404, 405)
        assert c.post("/v1/setup/enroll", json=body, headers=h).status_code in (404, 405)


def test_removal_of_an_unknown_nas_is_refused_and_journaled(hub):  # noqa: F811
    project, _pin = hub
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        member_id = add(c, project).json()["nas"]["id"]
        mine = member_headers(project, member_id)
        assert c.delete(f"/v1/fleet/{member_id}", headers=headers(project)).status_code == 204
        assert c.get(f"/nas/{member_id}/v1/system/info", headers=mine).status_code == 404
        again = c.delete(f"/v1/fleet/{member_id}", headers=headers(project))
        assert again.status_code == 404 and again.json()["code"] == "not_found"
        assert c.delete("/v1/fleet/..", headers=headers(project)).status_code == 404
    shared = project.console_token_file.parent
    assert json.loads((shared / "fleet.json").read_text()) == {"hub": True, "nas": []}
    removed = [e for e in runtime.audit.tail(50) if e.op == "agent.fleet.remove"]
    assert len(removed) == 1 and removed[0].params == {"id": member_id, "kind": "releveur"}


def test_a_member_that_cannot_start_stays_listed(hub):  # noqa: F811
    project, _pin = hub
    with client_of(build_runtime(project)) as c:
        member_id = add(c, project).json()["nas"]["id"]
    db = project.data_dir / "nas" / member_id / "agent.db"
    for suffix in ("", "-wal", "-shm"):
        Path(f"{db}{suffix}").unlink(missing_ok=True)
    db.mkdir()  # une base illisible : ce NAS ne démarre plus, les autres si
    with client_of(build_runtime(project)) as c:
        listed = c.get("/v1/fleet", headers=headers(project)).json()["nas"]
        assert [(n["id"], n["running"]) for n in listed] == [(member_id, False)]
        r = c.get(f"/nas/{member_id}/v1/system/info", headers=headers(project))
        assert r.status_code == 404


def test_tokens_of_unknown_nas_are_removed(hub):  # noqa: F811
    project, _pin = hub
    stale = project.console_token_file.parent / "nas" / "0badc0de"
    stale.parent.mkdir(parents=True)
    stale.write_text("nag_old\n")
    with client_of(build_runtime(project)):
        pass
    assert not stale.exists()


def test_member_settings_keep_the_hub_settings(hub):  # noqa: F811
    project, _pin = hub
    own_hub = replace(
        project,
        audit=AuditThresholds(volume_warning_pct=70),
        public_hosts=["agent", "agent.example.org"],
    )
    with client_of(build_runtime(own_hub)) as c:
        member_id = add(c, own_hub).json()["nas"]["id"]
    own = member_settings(own_hub, own_hub.data_dir / "nas" / member_id, member_id)
    assert own.audit.volume_warning_pct == 70 and own.language == own_hub.language
    # Pas de jeton de projet, pas de parc, pas de hub : ceux-là restent à la racine.
    assert own.console_token_file is None and own.hub is False
    assert own.data_dir == own_hub.data_dir / "nas" / member_id
    assert own.direct_urls == [f"https://agent.example.org/nas/{member_id}"]


def test_nas_of_the_hub_read_its_alert_secrets(hub):  # noqa: F811
    # Les alertes se règlent une fois, sur le hub, avec des secrets en chemin relatif
    # (« secrets/ntfy-token », comme le README) : un NAS du parc les lit dans le dossier du hub,
    # pas dans le sien, sinon il ne démarre plus dès que les alertes ont un jeton.
    project, _pin = hub
    (project.data_dir / "secrets").mkdir()
    (project.data_dir / "secrets" / "ntfy-token").write_text("tk_test\n")
    own_hub = replace(
        project,
        notify=NotifySettings(
            ntfy=NtfySettings(
                url="https://ntfy.sh/fulmar-essai", token_file=Path("secrets/ntfy-token")
            )
        ),
    )
    with client_of(build_runtime(own_hub)) as c:
        member_id = add(c, own_hub).json()["nas"]["id"]
    own = member_settings(own_hub, own_hub.data_dir / "nas" / member_id, member_id)
    assert own.notify.ntfy.token_file == own_hub.data_dir / "secrets" / "ntfy-token"
    with client_of(build_runtime(own_hub)) as c:
        listed = c.get("/v1/fleet", headers=headers(own_hub)).json()["nas"]
        assert [(n["id"], n["running"]) for n in listed] == [(member_id, True)]


def test_no_fleet_outside_the_engine_project(settings):
    runtime = build_runtime(settings, fixtures=FIXTURES)
    assert runtime.fleet is None
    _, raw = runtime.tokens.create("t", ["system:read"])
    with TestClient(runtime.app, base_url="http://127.0.0.1") as c:
        assert c.get("/v1/fleet", headers={"Authorization": f"Bearer {raw}"}).status_code == 404
