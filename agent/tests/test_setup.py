"""Le projet du moteur (conception 2026-11-25) : le jeton de la console. L'attente et
l'enrôlement par mot de passe sont retirés (bloc 1 du 2026-12-08)."""

import os

import pytest

from nas_agent.audit import AuditLog
from nas_agent.db import open_db
from nas_agent.setup import CONSOLE_LABEL, CONSOLE_SCOPES, ensure_console_token, write_private
from nas_agent.tokens import TokenStore

CIDR = "172.29.54.0/24"
CONSOLE_IP = "172.29.54.3"


@pytest.fixture
def store(tmp_path):
    conn = open_db(tmp_path / "agent.db")
    return TokenStore(conn), AuditLog(conn)


# Le jeton de la console


def test_console_token_is_created_private_and_bound_to_the_project(tmp_path, store):
    tokens, _ = store
    path = tmp_path / "shared" / "console-token"
    assert ensure_console_token(tokens, path, [CIDR]) is True
    raw = path.read_text().strip()
    assert oct(path.stat().st_mode & 0o777) == "0o600"
    principal = tokens.authenticate(raw, CONSOLE_IP)
    assert principal is not None and principal.scopes == CONSOLE_SCOPES
    assert "agent:setup" in principal.scopes
    assert principal.label == CONSOLE_LABEL
    # Hors du réseau du projet, le jeton ne vaut rien.
    assert tokens.authenticate(raw, "192.168.1.20") is None


def test_valid_console_token_is_kept(tmp_path, store):
    tokens, _ = store
    path = tmp_path / "console-token"
    ensure_console_token(tokens, path, [CIDR])
    first = path.read_text()
    assert ensure_console_token(tokens, path, [CIDR]) is False
    assert path.read_text() == first
    assert len([t for t in tokens.list() if t.label == CONSOLE_LABEL]) == 1


def test_revoked_console_token_is_replaced_and_old_ones_revoked(tmp_path, store):
    tokens, _ = store
    path = tmp_path / "console-token"
    ensure_console_token(tokens, path, [CIDR])
    old = path.read_text().strip()
    tokens.revoke(old.split("_")[1])
    assert ensure_console_token(tokens, path, [CIDR]) is True
    new = path.read_text().strip()
    assert new != old and tokens.authenticate(new, CONSOLE_IP) is not None
    live = [t for t in tokens.list() if t.label == CONSOLE_LABEL and t.revoked_at is None]
    assert len(live) == 1


def test_lost_token_file_revokes_the_previous_console_token(tmp_path, store):
    tokens, _ = store
    path = tmp_path / "console-token"
    ensure_console_token(tokens, path, [CIDR])
    old = path.read_text().strip()
    path.unlink()
    ensure_console_token(tokens, path, [CIDR])
    assert tokens.authenticate(old, CONSOLE_IP) is None


def test_the_console_holds_no_right_that_writes_in_dsm():
    """Ni mises à jour, ni fermeture des accès : la console ne garde que la lecture, les
    téléphones, le parc et l'installation. Un jeton aux anciens droits est remplacé au
    démarrage suivant (`ensure_console_token`)."""
    assert not {"packages:update", "dsm:update", "access:close"} & CONSOLE_SCOPES


def test_a_console_token_with_the_old_rights_is_replaced(tmp_path, store):
    tokens, _ = store
    path = tmp_path / "console-token"
    old_scopes = CONSOLE_SCOPES | {"system:read"}
    _info, old = tokens.create(CONSOLE_LABEL, ["audit:read", *old_scopes], cidrs=[CIDR])
    path.write_text(old + "\n")
    assert ensure_console_token(tokens, path, [CIDR]) is True
    assert tokens.authenticate(old, CONSOLE_IP) is None


def test_a_console_token_bound_to_another_network_is_replaced(tmp_path, store):
    """Le projet resserre le jeton de la console du sous-réseau à la seule adresse de la
    console (2026-12-08) : à la mise à jour, l'ancien jeton, valable pour tout le
    sous-réseau, est révoqué au démarrage suivant."""
    tokens, _ = store
    path = tmp_path / "console-token"
    ensure_console_token(tokens, path, [CIDR])
    old = path.read_text().strip()
    assert ensure_console_token(tokens, path, [f"{CONSOLE_IP}/32"]) is True
    assert tokens.authenticate(old, CONSOLE_IP) is None
    new = path.read_text().strip()
    assert tokens.authenticate(new, CONSOLE_IP) is not None
    assert tokens.authenticate(new, "172.29.54.1") is None


def test_a_private_file_is_on_the_disk_before_it_replaces_the_old_one(tmp_path, monkeypatch):
    """Une coupure de courant pouvait laisser un `nas.json` vide : ce NAS quittait le parc sans
    un mot (revue du 2026-12-23)."""
    steps = []
    real_fsync, real_replace = os.fsync, os.replace
    monkeypatch.setattr(os, "fsync", lambda fd: (steps.append("fsync"), real_fsync(fd)))
    monkeypatch.setattr(os, "replace", lambda a, b: (steps.append("replace"), real_replace(a, b)))
    write_private(tmp_path / "nas.json", "{}")
    assert steps == ["fsync", "replace"]
