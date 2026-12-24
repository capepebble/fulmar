from pathlib import Path

import pytest

from nas_agent.config import ConfigError, drop_old_dsm_settings, load_settings


def _toml(tmp_path: Path, body: str) -> Path:
    path = tmp_path / "config.toml"
    path.write_text(body)
    return path


# Un hub : le moteur ne se connecte à aucun DSM (bloc 1 du 2026-12-08), sa configuration n'en
# nomme aucun.
BASE = """
hub = true
"""


def test_defaults_bind_loopback(tmp_path):
    s = load_settings(_toml(tmp_path, BASE), env={})
    assert s.bind_host == "127.0.0.1"
    assert s.bind_port == 8765
    assert s.limits.calls_per_minute == 60


def test_env_overrides_toml(tmp_path):
    s = load_settings(
        _toml(tmp_path, BASE),
        env={"NAS_AGENT_BIND_PORT": "9000", "NAS_AGENT_LANGUAGE": "fr"},
    )
    assert s.bind_port == 9000
    assert s.language == "fr"


def test_non_loopback_refused(tmp_path):
    with pytest.raises(ConfigError):
        load_settings(_toml(tmp_path, 'bind_host = "0.0.0.0"\n' + BASE), env={})
    s = load_settings(
        _toml(tmp_path, 'bind_host = "0.0.0.0"\nallow_non_loopback = true\n' + BASE), env={}
    )
    assert s.bind_host == "0.0.0.0"


def test_missing_file_uses_env_only(tmp_path):
    s = load_settings(None, env={"NAS_AGENT_DATA_DIR": str(tmp_path), "NAS_AGENT_HUB": "1"})
    assert s.data_dir == tmp_path and s.hub is True


def test_the_dsm_connection_settings_are_gone(tmp_path):
    """Plus d'adresse, de mode TLS ni d'empreinte de DSM : une configuration de l'ancien moteur
    le dit au lieu de démarrer ; ses variables d'environnement ne règlent plus rien."""
    body = '[dsm]\nhost = "h"\ntls_mode = "pin"\ntls_fingerprint = "' + "ab" * 32 + '"\n'
    with pytest.raises(ConfigError, match="releveur"):
        load_settings(_toml(tmp_path, body), env={})
    s = load_settings(_toml(tmp_path, BASE), env={"NAS_AGENT_DSM_HOST": "10.0.0.2"})
    assert not hasattr(s, "dsm")


def test_audit_thresholds_default_and_override(tmp_path):
    s = load_settings(_toml(tmp_path, BASE), env={})
    a = s.audit
    assert (a.volume_warning_pct, a.volume_failure_pct) == (80, 90)
    assert (a.certificate_min_days, a.backup_max_age_hours) == (30, 26)
    assert (a.integrity_max_age_days, a.advisor_max_age_days) == (35, 30)
    s = load_settings(_toml(tmp_path, BASE + "[audit]\nvolume_warning_pct = 70\n"), env={})
    assert (s.audit.volume_warning_pct, s.audit.volume_failure_pct) == (70, 90)


def test_audit_thresholds_of_the_2026_11_26_checks(tmp_path):
    a = load_settings(_toml(tmp_path, BASE), env={}).audit
    assert (a.cpu_warning_pct, a.memory_warning_pct) == (90, 90)
    assert (a.disk_temperature_warning_c, a.disk_temperature_failure_c) == (50, 60)
    assert (a.system_temperature_warning_c, a.unreachable_minutes) == (70, 5)
    assert (a.scrubbing_max_age_days, a.password_min_length) == (180, 10)
    assert (a.login_failures_warning, a.login_burst, a.mass_change_count) == (10, 20, 200)
    assert a.pc_backup_max_age_days == 7
    assert (a.ssd_temperature_warning_c, a.ssd_temperature_failure_c) == (65, 75)
    assert (a.certificate_renewed_min_days, a.scrubbing_scheduled_max_age_days) == (21, 400)
    assert a.container_stopped_days == 30


@pytest.mark.parametrize(
    "body",
    [
        "volume_warning_pct = 95",  # au-dessus du seuil d'échec
        "volume_failure_pct = 101",
        "backup_max_age_hours = 0",
        "certificate_min_days = -1",
        "unknown_threshold = 3",
        "cpu_warning_pct = 101",
        "disk_temperature_warning_c = 65",  # au-dessus du seuil d'échec
        "unreachable_minutes = 0",
        "ssd_temperature_warning_c = 80",  # au-dessus du seuil d'échec
        "certificate_renewed_min_days = 0",
        "container_stopped_days = 0",
        "login_burst = 0",
    ],
)
def test_audit_thresholds_refused(tmp_path, body):
    with pytest.raises(ConfigError):
        load_settings(_toml(tmp_path, BASE + f"[audit]\n{body}\n"), env={})


def test_history_is_on_by_default_and_can_be_turned_off(tmp_path):
    s = load_settings(_toml(tmp_path, 'data_dir = "/data"\n' + BASE), env={})
    assert s.history.enabled is True and s.history_path == Path("/data/history.db")
    off = load_settings(_toml(tmp_path, BASE + "[history]\nenabled = false\n"), env={})
    assert off.history.enabled is False
    with pytest.raises(ConfigError):
        load_settings(_toml(tmp_path, BASE + "[history]\nretention = 3\n"), env={})


def test_project_environment_opens_the_bind_and_names_the_console_token(tmp_path):
    # Le projet du moteur (conception 2026-11-25) : l'agent écoute sur le réseau du projet,
    # avec l'accord écrit dans l'environnement, et garde le jeton de la console à jour.
    s = load_settings(
        _toml(tmp_path, BASE),
        env={
            "NAS_AGENT_BIND_HOST": "0.0.0.0",
            "NAS_AGENT_ALLOW_NON_LOOPBACK": "1",
            "NAS_AGENT_CONSOLE_TOKEN_FILE": "/shared/console-token",
            "NAS_AGENT_CONSOLE_CIDR": "172.29.54.0/24",
        },
    )
    assert s.allow_non_loopback is True
    assert s.console_token_file == Path("/shared/console-token")
    assert s.console_cidrs == ["172.29.54.0/24"]


def test_allow_non_loopback_from_the_environment_must_say_yes(tmp_path):
    with pytest.raises(ConfigError):
        load_settings(
            _toml(tmp_path, BASE),
            env={"NAS_AGENT_BIND_HOST": "0.0.0.0", "NAS_AGENT_ALLOW_NON_LOOPBACK": "0"},
        )


# La mise à jour depuis la 0.2.5 (essai du 2026-12-08 sur le NAS d'essai) : l'enrôlement d'alors
# écrivait lui-même `config.toml`, avec la connexion à DSM ; le hub ne doit pas en mourir.
OLD_ENROLLED = (
    'public_hosts = ["agent"]\n\n[dsm]\nhost = "192.168.1.10"\nport = 5001\ntls_mode = "pin"\n'
    'tls_fingerprint = "' + "ab" * 32 + '"\n'
)


def test_an_enrolled_0_2_5_config_loses_its_dsm_settings_and_keeps_the_rest(tmp_path):
    path = _toml(tmp_path, OLD_ENROLLED)
    assert drop_old_dsm_settings(path) is True
    text = path.read_text()
    assert "[dsm]" not in text and "tls_fingerprint" not in text
    assert 'public_hosts = ["agent"]' in text
    s = load_settings(path, env={"NAS_AGENT_HUB": "1", "NAS_AGENT_DATA_DIR": str(tmp_path)})
    assert s.public_hosts == ["agent"]


def test_read_only_goes_and_tables_after_dsm_stay(tmp_path):
    body = (
        'read_only = true\nbind_port = 18765\n\n[dsm]\nhost = "h"\n\n'
        "[audit]\nvolume_warning_pct = 70\n"
    )
    path = _toml(tmp_path, body)
    assert drop_old_dsm_settings(path) is True
    s = load_settings(path, env={})
    assert s.bind_port == 18765 and s.audit.volume_warning_pct == 70
    assert "read_only" not in path.read_text()


def test_a_config_without_old_settings_is_left_alone(tmp_path):
    path = _toml(tmp_path, BASE)
    before = path.read_text()
    assert drop_old_dsm_settings(path) is False
    assert path.read_text() == before
    assert drop_old_dsm_settings(tmp_path / "absent.toml") is False


def test_an_unreadable_config_is_left_for_the_loader_to_refuse(tmp_path):
    path = _toml(tmp_path, '[dsm\nhost = "h"\n')
    assert drop_old_dsm_settings(path) is False


def test_serve_migrates_an_enrolled_0_2_5_config_then_starts_the_hub(tmp_path, monkeypatch):
    """Le branchement : `nas-agent serve` retire la connexion à DSM avant de lire sa
    configuration, démarre le hub, et le hub efface le mot de passe gardé."""
    import uvicorn

    from nas_agent import cli

    (tmp_path / "config.toml").write_text(OLD_ENROLLED)
    secrets = tmp_path / "secrets"
    secrets.mkdir()
    (secrets / "dsm.json").write_text('{"username": "fulmar", "password": "x"}')
    started = []

    class FakeServer:
        def __init__(self, config):
            started.append(config)

        def run(self):
            pass

    import socket

    from tests.test_releveur_program import _certificate

    cert, _key, _pin = _certificate(tmp_path)
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        free = s.getsockname()[1]
    monkeypatch.setattr(uvicorn, "Server", FakeServer)
    monkeypatch.setenv("NAS_AGENT_HUB", "1")
    monkeypatch.setenv("NAS_AGENT_DEPOSIT_PORT", str(free))
    monkeypatch.setenv("NAS_AGENT_DEPOSIT_CERT", str(cert))
    assert cli._serve(tmp_path, None) == 0
    assert started, "le hub n'a pas démarré"
    assert "[dsm]" not in (tmp_path / "config.toml").read_text()
    assert not (secrets / "dsm.json").exists()
