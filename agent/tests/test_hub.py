"""Le moteur sans aucun mot de passe (plan 2026-12-08-bloc-1, tâches 1 et 2) : un hub qui ne
lit aucun DSM, et des NAS reliés par le releveur, servis sous /nas/<id>/."""

from __future__ import annotations

import gzip
import json
import re
import time
from dataclasses import replace
from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient

from nas_agent.app_factory import build_runtime
from nas_agent.catalog.ops import build_catalog
from nas_agent.config import ConfigError, load_settings
from nas_agent.deposit.server import deposit_app
from nas_agent.releveur import protocol
from nas_agent.releveur import releveur as rv
from nas_agent.releveur.reads import encode, read_list
from nas_agent.releveur.text import text_fingerprint
from tests.licence_fakes import FakeRelay, claimed
from tests.orders_signer import Signer
from tests.real_nas import nas_responses
from tests.test_releveur_program import _certificate, fake_api, info_for

CIDR = "172.29.54.0/24"
CONSOLE = ("172.29.54.3", 50000)
SECRET = "5e" * 32


@pytest.fixture
def hub(settings, tmp_path):
    cert, _key, pin = _certificate(tmp_path)
    return replace(
        settings,
        hub=True,
        console_token_file=tmp_path / "shared" / "console-token",
        console_cidrs=[CIDR],
        public_hosts=["agent"],
        deposit_cert=cert,
    ), pin


def client_of(runtime):
    return TestClient(runtime.app, base_url="http://agent", client=CONSOLE)


def headers(project):
    return {"Authorization": f"Bearer {project.console_token_file.read_text().strip()}"}


def member_headers(project, member_id):
    path = project.console_token_file.parent / "nas" / member_id
    return {"Authorization": f"Bearer {path.read_text().strip()}"}


def add(client, project, **body):
    payload = {"name": "Bureau", "place": "Salle serveur", "deposit": "192.168.1.10:3420", **body}
    return client.post("/v1/fleet/releveur", json=payload, headers=headers(project))


def survey_body(seq=1):
    """Un relevé du NAS d'essai, fait par le releveur sur les réponses enregistrées."""
    responses = nas_responses()
    keep = rv.R, rv.api
    rv.R = encode(read_list(build_catalog()))
    rv.api, _calls = fake_api(responses)
    try:
        reads = rv.survey(info_for(responses), slow=True)
    finally:
        rv.R, rv.api = keep
    return {"v": 1, "k": "survey", "b": "5d0c3e0a-0000", "n": seq, "h": "ab" * 32, "r": reads}


def deposit(runtime, kind, body, token=None, secret=SECRET):
    app = deposit_app(runtime.deposit_store, runtime.fleet.history_for)
    hd = {"Authorization": f"Fulmar {secret}", "Content-Encoding": "gzip"}
    if token:
        hd["Fulmar-Enroll"] = token
    with TestClient(app) as c:
        return c.post(f"/v1/{kind}", content=gzip.compress(json.dumps(body).encode()), headers=hd)


# --- Tâche 1 : un hub sans DSM ---


def test_hub_settings_need_no_dsm(tmp_path):
    env = {"NAS_AGENT_HUB": "1", "NAS_AGENT_DATA_DIR": str(tmp_path)}
    assert load_settings(None, env).hub is True


def test_the_old_dsm_settings_are_refused_in_words(tmp_path):
    """La configuration de l'ancien moteur ([dsm], read_only) dit ce qui a changé, au lieu de
    démarrer un agent qui n'aurait rien à lire."""
    config = tmp_path / "config.toml"
    for text in ('[dsm]\nhost = "nas.local"\n', "read_only = true\n"):
        config.write_text(text)
        with pytest.raises(ConfigError, match="releveur"):
            load_settings(config, {})


def test_without_hub_nor_recorded_answers_there_is_nothing_to_read(settings):
    with pytest.raises(ConfigError, match="NAS_AGENT_HUB"):
        build_runtime(settings)


def test_hub_reads_no_dsm_and_keeps_no_password(hub, tmp_path):
    project, _pin = hub
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        assert c.get("/v1/setup", headers=headers(project)).json() == {
            "enrolled": True,
            "mode": "hub",
        }
        # La racine n'est pas un NAS : rien ne s'y lit.
        r = c.get("/v1/system/info", headers=headers(project))
        assert r.status_code == 503
        # La console le lit dans le parc qu'il lui partage : sa racine ne s'y liste pas.
        manifest = json.loads((project.console_token_file.parent / "fleet.json").read_text())
        assert manifest == {"hub": True, "nas": []}
    assert not (project.data_dir / "secrets").exists()


# --- Tâche 2 : un NAS relié par le releveur ---


def test_add_gives_the_text_to_paste(hub):
    project, pin = hub
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        r = add(c, project)
        assert r.status_code == 201
        got = r.json()
        member_id, text = got["nas"]["id"], got["text"]
        assert re.fullmatch(r"[0-9a-f]{8}", member_id)
        assert "H='192.168.1.10:3420'" in text and f"P='{pin}'" in text
        assert got["fingerprint"] == text_fingerprint(text)
        assert got["characters"] == len(text) <= 8192
        expires = datetime.fromisoformat(got["expires_at"])
        assert 23 * 3600 < (expires - datetime.now(UTC)).total_seconds() <= 24 * 3600
        assert got["nas"] == {
            "id": member_id,
            "kind": "releveur",
            "name": "Bureau",
            "place": "Salle serveur",
            "added_at": got["nas"]["added_at"],
        }
        # La console lit le parc dans le volume partagé, et le jeton de ce NAS à côté.
        manifest = json.loads((project.console_token_file.parent / "fleet.json").read_text())
        assert [n["id"] for n in manifest["nas"]] == [member_id]
        assert (project.console_token_file.parent / "nas" / member_id).exists()
        # Avant le premier dépôt, le NAS est injoignable, pas « bon ».
        r = c.get(f"/nas/{member_id}/v1/system/info", headers=member_headers(project, member_id))
        assert r.status_code == 503


def test_a_deposit_feeds_its_nas(hub):
    project, _pin = hub
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        got = add(c, project).json()
        member_id = got["nas"]["id"]
        token = re.search(r"^T='([^']+)'$", got["text"], re.MULTILINE).group(1)
        assert deposit(runtime, "survey", survey_body(), token=token).status_code == 204
        h = member_headers(project, member_id)
        r = c.get(f"/nas/{member_id}/v1/system/info", headers=h)
        assert r.status_code == 200 and r.json()["data"]["model"]
        checks = c.get(f"/nas/{member_id}/v1/audit/checks", headers=h).json()["data"]
        assert checks["summary"]["total"] >= 47
        # Le parc dit où en est chaque NAS : dernier dépôt, texte en marche.
        listed = c.get("/v1/fleet", headers=headers(project)).json()["nas"][0]
        assert listed["deposit"]["last_at"] is not None
        assert listed["deposit"]["text"] == "ab" * 32
        assert listed["deposit"]["refused"] is None


def test_a_nas_on_its_first_reading_says_so_until_its_survey_comes(hub):
    """Vu le 2026-12-17 : entre les premières constantes et le premier relevé complet, le NAS
    n'est pas hors ligne. Ses lectures le disent (« first_reading »), et le parc dit si un
    relevé complet est arrivé."""
    project, _pin = hub
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        got = add(c, project).json()
        member_id = got["nas"]["id"]
        token = re.search(r"^T='([^']+)'$", got["text"], re.MULTILINE).group(1)
        listed = c.get("/v1/fleet", headers=headers(project)).json()["nas"][0]
        assert listed["deposit"]["survey_at"] is None
        vitals = {"v": 1, "k": "vitals", "b": "5d0c3e0a-0000", "n": 1, "h": "ab" * 32, "s": []}
        assert deposit(runtime, "vitals", vitals, token=token).status_code == 204
        h = member_headers(project, member_id)
        r = c.get(f"/nas/{member_id}/v1/system/info", headers=h)
        assert (r.status_code, r.json()["code"]) == (503, "first_reading")
        listed = c.get("/v1/fleet", headers=headers(project)).json()["nas"][0]
        assert listed["deposit"]["last_at"] is not None
        assert listed["deposit"]["survey_at"] is None
        assert deposit(runtime, "survey", survey_body()).status_code == 204
        assert c.get(f"/nas/{member_id}/v1/system/info", headers=h).status_code == 200
        listed = c.get("/v1/fleet", headers=headers(project)).json()["nas"][0]
        assert listed["deposit"]["survey_at"] is not None


def test_the_console_asks_a_nas_to_recheck_now(hub):
    """« Revérifier maintenant » (2026-12-21) : la console le demande au hub, qui le joint à la
    réponse aux prochaines constantes du NAS ; une demande toutes les cinq minutes ; le parc dit
    qu'une demande attend et quel programme tourne sur le NAS."""
    project, _pin = hub
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        got = add(c, project).json()
        member_id = got["nas"]["id"]
        token = re.search(r"^T='([^']+)'$", got["text"], re.MULTILINE).group(1)
        url = f"/v1/fleet/{member_id}/again"
        assert c.post(url, headers=headers(project)).status_code == 202
        listed = c.get("/v1/fleet", headers=headers(project)).json()["nas"][0]
        assert listed["deposit"]["again_pending"] is True
        assert "program_n" in listed["deposit"]
        r = c.post(url, headers=headers(project))
        assert (r.status_code, r.json()["code"]) == (429, "too_soon")
        assert c.post("/v1/fleet/ffff0000/again", headers=headers(project)).status_code == 404
        vitals = {"v": 1, "k": "vitals", "b": "5d0c3e0a-0000", "n": 1, "h": "ab" * 32, "s": []}
        answer = deposit(runtime, "vitals", vitals, token=token)
        assert (answer.status_code, answer.json().get("s")) == (200, 1)
        listed = c.get("/v1/fleet", headers=headers(project)).json()["nas"][0]
        assert listed["deposit"]["again_pending"] is False


def test_a_restarted_hub_asks_every_nas_for_a_full_reading(hub):
    """Retour d'essai du 2026-12-21 : après un redémarrage du hub, les lectures gardées en mémoire
    seulement (comptes, connexions, fichiers) manquaient jusqu'au relevé suivant, dix minutes ou
    plus. Le hub demande à chaque NAS un relevé complet dès son démarrage."""
    project, _pin = hub
    with client_of(build_runtime(project)) as c:
        add(c, project)
    with client_of(build_runtime(project)) as c:
        listed = c.get("/v1/fleet", headers=headers(project)).json()["nas"][0]
        assert listed["deposit"]["again_pending"] is True


def test_a_releveur_nas_gives_the_phones_its_state(hub):
    """Un téléphone s'appaire à un NAS du parc (sa boîte au relais) : l'état qu'il reçoit vient
    des relevés de la tâche, avec ses contrôles et « NAS joignable » au vert (vérifié le
    2026-12-12, l'appli n'ayant été essayée qu'avec l'agent à compte DSM)."""
    pytest.importorskip("nacl")
    project, _pin = hub
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        got = add(c, project).json()
        member_id = got["nas"]["id"]
        token = re.search(r"^T='([^']+)'$", got["text"], re.MULTILINE).group(1)
        assert deposit(runtime, "survey", survey_body(), token=token).status_code == 204
        member = runtime.fleet.runtimes()[member_id]
        assert member.relay is not None
        built = c.portal.call(member.relay.state)
        assert built.content["nas"]["model"]
        checks = {x["id"]: x for x in built.content["checks"]}
        assert len(checks) >= 47
        assert checks["system.reachable"]["status"] == "ok"
        assert checks["system.reachable"]["title"] in ("NAS reachable", "NAS joignable")


def test_releveur_nas_write_nothing(hub):
    project, _pin = hub
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        member_id = add(c, project).json()["nas"]["id"]
        r = c.post(
            f"/nas/{member_id}/v1/access/close",
            json={"service": "ssh"},
            headers=member_headers(project, member_id),
        )
        assert r.status_code in (403, 404, 405)


def test_removed_nas_is_revoked_and_erased(hub):
    project, _pin = hub
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        got = add(c, project).json()
        member_id = got["nas"]["id"]
        token = re.search(r"^T='([^']+)'$", got["text"], re.MULTILINE).group(1)
        deposit(runtime, "survey", survey_body(), token=token)
        assert c.delete(f"/v1/fleet/{member_id}", headers=headers(project)).status_code == 204
        assert runtime.deposit_store.authenticate(SECRET, None) == (None, 403)
        assert not (project.data_dir / "nas" / member_id).exists()
        assert not (project.console_token_file.parent / "nas" / member_id).exists()


def test_releveur_nas_come_back_after_a_restart(hub):
    project, _pin = hub
    first = build_runtime(project)
    with client_of(first) as c:
        got = add(c, project).json()
        member_id = got["nas"]["id"]
        token = re.search(r"^T='([^']+)'$", got["text"], re.MULTILINE).group(1)
        deposit(first, "survey", survey_body(), token=token)
    first.close()
    again = build_runtime(project)
    with client_of(again) as c:
        r = c.get("/v1/fleet", headers=headers(project)).json()["nas"]
        assert [(n["id"], n["name"], n["running"]) for n in r] == [(member_id, "Bureau", True)]
        # Le secret du NAS vaut toujours : le releveur n'a rien à recoller. Le hub qui redémarre
        # lui demande un relevé complet (« s ») dans sa réponse aux premières constantes.
        answer = deposit(
            again,
            "vitals",
            {"v": 1, "k": "vitals", "b": "5d0c3e0a-0001", "n": 1, "h": "ab" * 32, "s": []},
        )
        assert (answer.status_code, answer.json()) == (200, {"o": [], "s": 1})


def test_personal_reads_after_a_restart_say_they_come_back(hub):
    """Vu le 2026-12-11 sur le DS1821+ : après un redémarrage du hub, les contrôles des comptes
    disaient la lecture « non prise en charge par ce NAS » jusqu'au relevé suivant."""
    project, _pin = hub
    first = build_runtime(project)
    with client_of(first) as c:
        got = add(c, project).json()
        member_id = got["nas"]["id"]
        token = re.search(r"^T='([^']+)'$", got["text"], re.MULTILINE).group(1)
        deposit(first, "survey", survey_body(), token=token)
        h = member_headers(project, member_id)
        checks = c.get(f"/nas/{member_id}/v1/audit/checks", headers=h).json()["data"]["checks"]
        before = next(x for x in checks if x["id"] == "accounts.admin_two_factor")
        assert before["status"] != "unknown"
    first.close()
    again = build_runtime(project)
    with client_of(again) as c:
        checks = c.get(f"/nas/{member_id}/v1/audit/checks", headers=h).json()["data"]["checks"]
        after = next(x for x in checks if x["id"] == "accounts.admin_two_factor")
        assert after["status"] == "unknown"
        assert after["observed"].startswith(
            ("Not read since the hub restarted", "Pas encore relu depuis le redémarrage du hub")
        )


@pytest.mark.parametrize(
    "body",
    [
        {"deposit": "192.168.1.10"},
        {"deposit": "hub'; reboot; '.example:3420"},
        {"name": ""},
        {"name": "x" * 65},
        {"place": "x" * 65},
        {"extra": 1},
    ],
)
def test_add_refuses_bad_values(hub, body):
    project, _pin = hub
    with client_of(build_runtime(project)) as c:
        assert add(c, project, **body).status_code in (400, 422)


def test_add_without_deposit_certificate_says_so(hub, tmp_path):
    project, _pin = hub
    project = replace(project, deposit_cert=tmp_path / "absent.pem")
    with client_of(build_runtime(project)) as c:
        r = add(c, project)
        assert r.status_code == 503 and r.json()["code"] == "deposit_certificate_missing"


def test_fleet_ceiling_holds_for_releveur_nas(hub):
    project, _pin = hub
    project = replace(project, fleet_max=1)
    with client_of(build_runtime(project)) as c:
        assert add(c, project).status_code == 201
        assert add(c, project).status_code == 409


def test_only_the_console_token_adds(hub):
    project, _pin = hub
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        member_id = add(c, project).json()["nas"]["id"]
        r = c.post(
            "/v1/fleet/releveur",
            json={"name": "X", "place": "", "deposit": "192.168.1.10:3420"},
            headers=member_headers(project, member_id),
        )
        # Le jeton d'un NAS n'est pas connu de la racine du hub : refusé.
        assert r.status_code in (401, 403)


# --- Tâche 3 : l'adresse de dépôt, servie par le hub sur un port interne ---


def _free_port() -> int:
    import socket

    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def test_a_hub_erases_the_dsm_passwords_of_the_old_engine(hub, caplog):
    """Mis à jour depuis le moteur qui se connectait à DSM, le hub ne garde aucun mot de passe :
    ni le sien, ni celui d'un NAS ajouté par mot de passe, qu'il ne charge plus."""
    project, _pin = hub
    old = project.data_dir / "nas" / "0123abcd"
    for path in (project.data_dir / "secrets" / "dsm.json", old / "secrets" / "dsm.json"):
        path.parent.mkdir(parents=True)
        path.write_text('{"username": "fulmar", "password": "x"}')
    (old / "nas.json").write_text('{"host": "nas.local", "port": 5001, "added_at": "x"}')
    (old / "history.db").write_text("")
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        assert c.get("/v1/fleet", headers=headers(project)).json()["nas"] == []
    assert not (project.data_dir / "secrets" / "dsm.json").exists()
    assert not (old / "secrets" / "dsm.json").exists()
    # Le reste du dossier demeure : son historique se retrouve en le reliant de nouveau.
    assert (old / "history.db").exists()
    assert "DSM password erased" in caplog.text


def test_the_deposit_server_leaves_the_agent_log_alone(hub):
    """Le serveur de dépôt tourne dans le processus de l'agent : il ne règle pas le journal de
    uvicorn pour tout le processus (le hub n'écrivait plus « Application startup complete »)."""
    import logging

    project, _pin = hub
    project = replace(project, deposit_port=_free_port())
    runtime = build_runtime(project)
    loggers = [logging.getLogger(n) for n in ("uvicorn", "uvicorn.error", "uvicorn.access")]
    before = [lg.level for lg in loggers]
    with client_of(runtime):
        assert [lg.level for lg in loggers] == before


def test_hub_serves_its_deposit_address(hub):
    import httpx

    project, _pin = hub
    project = replace(project, deposit_port=_free_port())
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        got = add(c, project).json()
        member_id = got["nas"]["id"]
        token = re.search(r"^T='([^']+)'$", got["text"], re.MULTILINE).group(1)
        url = f"http://127.0.0.1:{project.deposit_port}/v1/survey"
        hd = {
            "Authorization": f"Fulmar {SECRET}",
            "Content-Encoding": "gzip",
            "Fulmar-Enroll": token,
        }
        r = httpx.post(url, content=gzip.compress(json.dumps(survey_body()).encode()), headers=hd)
        assert r.status_code == 204
        h = member_headers(project, member_id)
        assert c.get(f"/nas/{member_id}/v1/system/info", headers=h).status_code == 200
        # Rien d'autre ne se sert sur ce port : ni l'API du hub, ni celle d'un NAS.
        base = f"http://127.0.0.1:{project.deposit_port}"
        assert httpx.get(f"{base}/v1/fleet").status_code in (404, 405)
        assert httpx.post(f"{base}/v1/fleet", headers=hd).status_code == 404
        assert (
            httpx.get(
                f"http://127.0.0.1:{project.deposit_port}/nas/{member_id}/v1/system/info"
            ).status_code
            == 404
        )
    # Le hub arrêté, le port est rendu.
    import socket

    with socket.socket() as s:
        s.bind(("127.0.0.1", project.deposit_port))


# --- Tâche 4 : le relevé de l'agent ne réécrit pas les constantes du releveur ---


async def test_sampler_leaves_the_releveur_vitals_alone(hub):
    from nas_agent.deposit.model import METRICS

    project, _pin = hub
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        got = add(c, project).json()
        member_id = got["nas"]["id"]
        token = re.search(r"^T='([^']+)'$", got["text"], re.MULTILINE).group(1)
        deposit(runtime, "survey", survey_body(), token=token)
        member = runtime.fleet.runtimes()[member_id]
        written = await member.sampler.sample_once()
        assert written > 0
        names = {metric for metric, _subject in member.history.latest()}
        # Le relevé de l'agent écrit ce que seul DSM sait (températures, volumes) ; les
        # constantes du releveur (processeur, mémoire, réseau, disques) ne viennent que de lui.
        assert "disk_temperature_c" in names
        assert not names & METRICS


async def test_sampler_writes_a_deposited_survey_once(hub):
    """Le relevé de l'agent passe chaque minute, le releveur dépose toutes les dix : une même
    réponse ne se note qu'une fois, la suivante se note à son tour."""
    project, _pin = hub
    runtime = build_runtime(project)
    now = [time.time() - 120]
    runtime.deposit_store._clock = lambda: now[0]
    with client_of(runtime) as c:
        got = add(c, project).json()
        member_id = got["nas"]["id"]
        token = re.search(r"^T='([^']+)'$", got["text"], re.MULTILINE).group(1)
        assert deposit(runtime, "survey", survey_body(), token=token).status_code == 204
        member = runtime.fleet.runtimes()[member_id]
        assert await member.sampler.sample_once() > 0
        assert await member.sampler.sample_once() == 0
        now[0] += 61
        assert deposit(runtime, "survey", survey_body(seq=2)).status_code == 204
        assert await member.sampler.sample_once() > 0


# Le contrôle « Tâche Fulmar » : le programme qui tourne sur le NAS est-il celui de cette version ?


def _releveur_check(hub, text_fingerprint_sent):
    from nas_agent.releveur.text import current_text_fingerprint

    project, _pin = hub
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        got = add(c, project).json()
        member_id = got["nas"]["id"]
        token = re.search(r"^T='([^']+)'$", got["text"], re.MULTILINE).group(1)
        body = survey_body()
        body["h"] = text_fingerprint_sent or current_text_fingerprint()
        assert deposit(runtime, "survey", body, token=token).status_code == 204
        h = member_headers(project, member_id)
        checks = c.get(f"/nas/{member_id}/v1/audit/checks", headers=h).json()["data"]["checks"]
    return next(x for x in checks if x["id"] == "system.releveur")


def test_a_task_running_this_version_is_ok(hub):
    check = _releveur_check(hub, None)
    assert check["status"] == "ok"
    assert check["sources"] == ["agent.releveur"]


def test_a_task_running_another_program_is_to_watch(hub):
    check = _releveur_check(hub, "ab" * 32)
    assert check["status"] == "warning"
    assert "précédente" in check["observed"] or "earlier" in check["observed"]
    assert "Fulmar" in check["advice"]


def test_a_nas_not_read_through_a_task_has_nothing_to_check(settings):
    from pathlib import Path

    runtime = build_runtime(settings, fixtures=Path(__file__).parent / "fixtures" / "dsm")
    _, raw = runtime.tokens.create("t", ["system:read", "audit:checks"])
    with TestClient(runtime.app, base_url="http://127.0.0.1") as c:
        r = c.get("/v1/audit/checks", headers={"Authorization": f"Bearer {raw}"})
    check = next(x for x in r.json()["data"]["checks"] if x["id"] == "system.releveur")
    assert check["status"] == "ok"


def test_a_tool_on_the_lan_reads_a_nas_through_the_console(hub):
    """Votre IA et vos outils (bloc 1) : le frontal de la console relaie `/api/…` depuis le
    réseau du projet, avec l'adresse réelle de l'appelant ; un jeton limité au réseau local ne
    vaut que depuis lui."""
    project, _pin = hub
    project = replace(project, trusted_proxies=["172.29.54.0/24"])
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        got = add(c, project).json()
        member_id = got["nas"]["id"]
        token = re.search(r"^T='([^']+)'$", got["text"], re.MULTILINE).group(1)
        deposit(runtime, "survey", survey_body(), token=token)
        member = runtime.fleet.runtimes()[member_id]
        _, raw = member.tokens.create("claude", ["system:read"], cidrs=["192.168.1.0/24"])
        h = {"Authorization": f"Bearer {raw}"}
        url = f"/nas/{member_id}/v1/system/info"
        lan = c.get(url, headers={**h, "X-Forwarded-For": "192.168.1.50"})
        assert lan.status_code == 200
        elsewhere = c.get(url, headers={**h, "X-Forwarded-For": "10.0.0.5"})
        assert elsewhere.status_code == 401


def test_a_resting_nas_stays_readable_and_says_since_when(hub):
    """Veille des disques (conception du 2026-12-09) : un relevé de 2 heures, des constantes
    fraîches. Sans repos, le NAS est injoignable ; au repos, il se lit encore, et le parc dit
    depuis quand ses disques dorment."""
    project, _pin = hub
    runtime = build_runtime(project)
    now = [time.time() - 2 * 3600]
    runtime.deposit_store._clock = lambda: now[0]
    with client_of(runtime) as c:
        got = add(c, project).json()
        member_id = got["nas"]["id"]
        token = re.search(r"^T='([^']+)'$", got["text"], re.MULTILINE).group(1)
        assert deposit(runtime, "survey", survey_body(), token=token).status_code == 204
        now[0] = time.time()
        vitals = {"v": 1, "k": "vitals", "b": "5d0c3e0a-0000", "n": 2, "h": "ab" * 32, "s": []}
        assert deposit(runtime, "vitals", vitals | {"z": 0}).status_code == 204
        h = member_headers(project, member_id)
        assert c.get(f"/nas/{member_id}/v1/system/info", headers=h).status_code != 200
        listed = c.get("/v1/fleet", headers=headers(project)).json()["nas"][0]
        assert listed["deposit"]["rest_since"] is None
        now[0] += 30
        assert deposit(runtime, "vitals", vitals | {"n": 3, "z": 1}).status_code == 204
        r = c.get(f"/nas/{member_id}/v1/system/info", headers=h)
        assert r.status_code == 200
        listed = c.get("/v1/fleet", headers=headers(project)).json()["nas"][0]
        assert listed["deposit"]["rest_since"] is not None


# --- Actions et clés à la préparation du texte (plan 2026-12-12-ecritures-ordre-signe, tâche 5) ---


def test_add_with_allowed_actions_writes_them_in_the_text(hub):
    project, _pin = hub
    key = Signer().text_key()
    with client_of(
        build_runtime(project, licence=claimed(project.data_dir, FakeRelay(places=50)))
    ) as c:
        r = add(c, project, allow=["dsm.update", "access.close"], keys=[key])
        assert r.status_code == 201
        lines = r.json()["text"].splitlines()
        assert "A='access.close,dsm.update'" in lines and f"K='{key}'" in lines
        assert f"I='{r.json()['nas']['id']}'" in lines


@pytest.mark.parametrize(
    "body",
    [
        {"allow": ["access.close"]},
        {"allow": ["reboot"], "keys": ["K"]},
        {"allow": ["access.close"], "keys": ["K"] * 5},
        {"allow": ["access.close"], "keys": ["rs256 https://console.test:3410 AAAA"]},
        {"keys": ["K"]},
    ],
)
def test_keys_over_four_and_other_bad_writer_values_are_refused(hub, body):
    project, _pin = hub
    keys = [Signer().text_key() if k == "K" else k for k in body.get("keys", [])]
    with client_of(build_runtime(project)) as c:
        assert add(c, project, **{**body, "keys": keys}).status_code in (400, 422)


def test_replace_text_gives_a_new_text_for_the_same_nas(hub):
    project, _pin = hub
    key = Signer().text_key()
    runtime = build_runtime(project, licence=claimed(project.data_dir, FakeRelay(places=50)))
    with client_of(runtime) as c:
        first = add(c, project).json()
        member_id = first["nas"]["id"]
        body = {"deposit": "192.168.1.10:3420", "allow": ["access.close"], "keys": [key]}
        r = c.post(f"/v1/fleet/{member_id}/text", json=body, headers=headers(project))
        assert r.status_code == 201
        got = r.json()
        assert got["nas"]["id"] == member_id and got["text"] != first["text"]
        assert f"I='{member_id}'" in got["text"] and "A='access.close'" in got["text"]
        token = re.search(r"^T='([^']+)'$", got["text"], re.MULTILINE).group(1)
        assert runtime.fleet.deposits.authenticate(SECRET, token) == (member_id, 204)
        assert runtime.fleet.deposits.writer(member_id)[0] == frozenset({"access.close"})


def test_the_fleet_says_when_a_prepared_text_still_waits_for_its_nas(hub):
    """Vu le 2026-12-16 : texte remplacé dans DSM, tâche pas exécutée, et la console ne disait
    rien. Le parc dit qu'un texte préparé attend encore son NAS, et depuis quand ; le jour où le
    NAS se présente avec lui, plus rien n'attend."""
    project, _pin = hub
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        got = add(c, project).json()
        member_id = got["nas"]["id"]
        token = re.search(r"^T='([^']+)'$", got["text"], re.MULTILINE).group(1)

        def state():
            return c.get("/v1/fleet", headers=headers(project)).json()["nas"][0]["deposit"]

        # Ajouté, texte pas encore collé : il attend.
        assert state()["text_pending_since"] is not None
        assert deposit(runtime, "survey", survey_body(), token=token).status_code == 204
        assert state()["text_pending_since"] is None
        # Texte remplacé : le nouveau attend, l'ancien programme dépose encore.
        body = {"deposit": "192.168.1.10:3420"}
        r = c.post(f"/v1/fleet/{member_id}/text", json=body, headers=headers(project))
        fresh = re.search(r"^T='([^']+)'$", r.json()["text"], re.MULTILINE).group(1)
        waiting = state()
        assert waiting["text_pending_since"] is not None and waiting["last_at"] is not None
        # Le NAS relancé avec le nouveau texte : plus rien n'attend.
        runtime.deposit_store._conn.execute("UPDATE member SET survey_at = NULL")
        assert deposit(runtime, "survey", survey_body(seq=2), token=fresh).status_code == 204
        assert state()["text_pending_since"] is None


def test_a_pasted_text_that_lost_its_last_line_break_is_still_this_version(hub):
    """Vu le 2026-12-16 sur un NAS relié : le texte collé dans DSM avait perdu son saut de ligne final ; le
    NAS en donnait une autre empreinte, et le hub le disait « d'une version précédente » pour
    toujours. Le hub reconnaît le même texte avec ou sans ses sauts de ligne de fin."""
    import hashlib

    from nas_agent.releveur.text import _HEAD, build_text

    project, _pin = hub
    runtime = build_runtime(project)
    generic = build_text("hub.invalid:1", ["00" * 32], "t" * 43, "00000000", hub_key="A" * 43)

    def fingerprint(text):
        return hashlib.sha256(_HEAD.sub(r"\1=''", text).encode()).hexdigest()

    with client_of(runtime) as c:
        got = add(c, project).json()
        token = re.search(r"^T='([^']+)'$", got["text"], re.MULTILINE).group(1)

        def current_after(text, seq):
            runtime.deposit_store._conn.execute("UPDATE member SET vitals_at = NULL")
            body = {
                "v": 1,
                "k": "vitals",
                "b": "5d0c3e0a-0000",
                "n": seq,
                "h": fingerprint(text),
                "s": [],
            }
            assert (
                deposit(runtime, "vitals", body, token=token if seq == 1 else None).status_code
                == 204
            )
            return c.get("/v1/fleet", headers=headers(project)).json()["nas"][0]["deposit"][
                "text_current"
            ]

        assert current_after(generic, 1) is True
        assert current_after(generic.rstrip("\n"), 2) is True
        assert current_after(generic + "\n", 3) is True
        # Un autre texte (un autre chargeur) reste un texte à remplacer.
        assert current_after(generic.replace("#!/bin/sh", "#!/bin/bash"), 4) is False


def test_a_text_that_pins_a_program_the_hub_still_serves_needs_no_new_paste(hub):
    """Un texte au chargeur de cette version, qui épingle un programme plus ancien que le hub sert
    encore (`published/`) : il se met à jour par signature, ce n'est pas un texte à recoller."""
    from importlib.resources import files

    from nas_agent.releveur.text import current_text_fingerprint

    project, _pin = hub
    runtime = build_runtime(project)
    shelf = files("nas_agent.releveur") / "published"
    served = sorted(p.name[:-3] for p in shelf.iterdir() if p.name.endswith(".py"))
    assert served, "published/ garde au moins le programme de la version"
    with client_of(runtime) as c:
        got = add(c, project).json()
        token = re.search(r"^T='([^']+)'$", got["text"], re.MULTILINE).group(1)
        for seq, sha in enumerate(served, 1):
            runtime.deposit_store._conn.execute("UPDATE member SET vitals_at = NULL")
            body = {"v": 1, "k": "vitals", "b": "5d0c3e0a-0000", "n": seq, "s": []}
            body["h"] = current_text_fingerprint(sha)
            assert (
                deposit(runtime, "vitals", body, token=token if seq == 1 else None).status_code
                == 204
            )
            state = c.get("/v1/fleet", headers=headers(project)).json()["nas"][0]["deposit"]
            assert state["text_current"] is True, sha
            # Le contrôle « Tâche Fulmar » du NAS dit la même chose que le parc (vu le
            # 2026-12-21 : un texte à actions y était toujours « un autre programme »).
            member_id = got["nas"]["id"]
            r = c.get(
                f"/nas/{member_id}/v1/agent/releveur", headers=member_headers(project, member_id)
            )
            assert r.json()["data"]["current"] is True, sha


def test_replace_text_route_needs_fleet_manage(hub):
    project, _pin = hub
    with client_of(build_runtime(project)) as c:
        member_id = add(c, project).json()["nas"]["id"]
        body = {"deposit": "192.168.1.10:3420"}
        url = f"/v1/fleet/{member_id}/text"
        member = c.post(url, json=body, headers=member_headers(project, member_id))
        assert member.status_code in (401, 403)
        assert c.post(url, json=body).status_code == 401
        assert (
            c.post("/v1/fleet/ffff0000/text", json=body, headers=headers(project)).status_code
            == 404
        )


def test_revoked_keys_route_remembers_the_key(hub):
    project, _pin = hub
    signer = Signer()
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        add(c, project)
        r = c.post(
            "/v1/fleet/revoked-keys",
            json={"raw": protocol.b64e(signer.raw)},
            headers=headers(project),
        )
        assert r.status_code == 204
        assert runtime.fleet.deposits.is_revoked(signer.raw)
        bad = c.post("/v1/fleet/revoked-keys", json={"raw": "!!"}, headers=headers(project))
        assert bad.status_code in (400, 422)


def test_fleet_listing_says_which_actions_each_text_allows(hub):
    """La console montre un bouton d'ordre actif seulement là où le texte collé le permet."""
    project, _pin = hub
    runtime = build_runtime(project, licence=claimed(project.data_dir, FakeRelay(places=50)))
    with client_of(runtime) as c:
        got = add(c, project, allow=["access.close"], keys=[Signer().text_key()]).json()
        listed = c.get("/v1/fleet", headers=headers(project)).json()["nas"][0]["deposit"]
        assert listed["allow"] == []
        token = re.search(r"^T='([^']+)'$", got["text"], re.MULTILINE).group(1)
        runtime.fleet.deposits.authenticate(SECRET, token)
        listed = c.get("/v1/fleet", headers=headers(project)).json()["nas"][0]["deposit"]
        assert listed["allow"] == ["access.close"]


def test_a_volume_gets_its_own_limits_from_the_console(hub):
    """Retour d'essai du 2026-12-21 : « on devrait être capable de définir soi-même, sur un volume
    donné, à partir de quand on veut être prévenu en jaune ou en rouge ». Le hub garde les seuils
    du NAS, les applique sans redémarrer, et les retrouve au démarrage suivant."""
    project, _pin = hub
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        member_id = add(c, project).json()["nas"]["id"]
        url = f"/v1/fleet/{member_id}/volume-limits"
        got = c.get(url, headers=headers(project)).json()
        assert got["volumes"] == {}
        assert got["defaults"] == {
            "warning_pct": 80,
            "failure_pct": 90,
            "warning_free_gb": 5120,
            "failure_free_gb": 1024,
        }
        body = {"volumes": {"/volume1": {"warning_free_gb": 12288, "failure_free_gb": 3072}}}
        r = c.put(url, json=body, headers=headers(project))
        assert (r.status_code, r.json()["volumes"]) == (200, body["volumes"])
        engine = runtime.fleet.runtimes()[member_id].engine
        assert engine.settings.audit.volume_limits["/volume1"].warning_free_gb == 12288
        # Refusés : un chemin qui n'est pas un volume, un rouge au-dessus du jaune, un NAS inconnu.
        bad = {"volumes": {"../etc": {"warning_free_gb": 1}}}
        assert c.put(url, json=bad, headers=headers(project)).status_code == 422
        upside = {"volumes": {"/volume1": {"warning_free_gb": 100, "failure_free_gb": 200}}}
        assert c.put(url, json=upside, headers=headers(project)).status_code == 422
        assert (
            c.get("/v1/fleet/ffff0000/volume-limits", headers=headers(project)).status_code == 404
        )
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        engine = runtime.fleet.runtimes()[member_id].engine
        assert engine.settings.audit.volume_limits["/volume1"].failure_free_gb == 3072
        # Effacer les seuils d'un volume le rend à la règle commune.
        cleared = c.put(url, json={"volumes": {}}, headers=headers(project))
        assert (cleared.status_code, cleared.json()["volumes"]) == (200, {})
        assert engine.settings.audit.volume_limits == {}


def test_the_console_creates_and_revokes_an_ai_token(hub):
    """Retour d'essai du 2026-12-21 : brancher son IA ne doit plus demander une commande tapée dans
    le conteneur. La console crée un jeton en lecture pour un NAS, le montre une fois, liste les
    jetons de ce NAS et les révoque ; le jeton de la console n'y figure jamais."""
    project, _pin = hub
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        member_id = add(c, project).json()["nas"]["id"]
        url = f"/v1/fleet/{member_id}/tokens"
        assert c.get(url, headers=headers(project)).json() == {"tokens": []}
        made = c.post(url, json={"label": "Claude"}, headers=headers(project))
        assert made.status_code == 201
        got = made.json()
        assert got["token"] and got["label"] == "Claude"
        assert set(got["scopes"]) == {
            "system:read",
            "storage:read",
            "backup:read",
            "security:read",
            "audit:checks",
        }
        listed = c.get(url, headers=headers(project)).json()["tokens"]
        assert [(t["id"], t["label"], t["revoked"]) for t in listed] == [
            (got["id"], "Claude", False)
        ]
        assert "token" not in listed[0]
        # Le jeton ouvre la lecture de ce NAS, pas la gestion du parc.
        ai = {"Authorization": f"Bearer {got['token']}"}
        assert c.get("/v1/fleet", headers=ai).status_code in (401, 403)
        bad = c.post(url, json={"label": "x" * 200}, headers=headers(project))
        assert bad.status_code == 422
        gone = c.delete(f"{url}/{got['id']}", headers=headers(project))
        assert gone.status_code == 204
        listed = c.get(url, headers=headers(project)).json()["tokens"]
        assert listed[0]["revoked"] is True
        assert c.delete(f"{url}/nope", headers=headers(project)).status_code == 404
        assert c.get("/v1/fleet/ffff0000/tokens", headers=headers(project)).status_code == 404


def test_the_hub_forgets_year_old_calls_when_it_starts(hub):
    project, _pin = hub
    runtime = build_runtime(project)
    runtime.audit.clock = lambda: datetime(2024, 1, 1, tzinfo=UTC)
    runtime.audit.record(
        channel="rest", op="agent.fleet", token_id="t", client_ip="10.0.0.9", outcome="ok"
    )
    runtime.audit.clock = lambda: datetime.now(UTC)
    with client_of(runtime):
        for _ in range(100):
            if not any(e.client_ip == "10.0.0.9" for e in runtime.audit.tail()):
                break
            time.sleep(0.02)
    assert not any(e.client_ip == "10.0.0.9" for e in runtime.audit.tail())
    assert runtime.audit.verify().ok
