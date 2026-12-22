"""Hyper Backup Vault : les sauvegardes que ce NAS reçoit d'autres NAS (2026-12-21)."""

import pytest

from nas_agent.catalog.ops import build_catalog
from nas_agent.dsm.gateway import DsmUnsupported
from nas_agent.engine import Engine, OpError
from tests.conftest import FakeDsm, load_fixture, principal

TARGETS = "SYNO.Backup.Service.VersionBackup.Target.list"


async def run(responses, audit, settings):
    engine = Engine(build_catalog(), FakeDsm(responses), audit, settings)
    env = await engine.run(
        "backup.vault", {}, principal("backup:read"), channel="rest", client_ip=None
    )
    return env.data


async def test_vault_with_nothing_received(audit, settings):
    # Réponse réelle du NAS d'essai, Vault installé le 2026-12-21, rien encore reçu.
    data = await run({TARGETS: load_fixture("ds420p_dsm741_vault_target_list")}, audit, settings)
    assert data == {"summary": {"total": 0, "running": 0}, "targets": []}


async def test_vault_targets_state_progress_and_last_backup(audit, settings):
    data = await run({TARGETS: load_fixture("vault_target_list_synthetic")}, audit, settings)
    assert data["summary"] == {"total": 3, "running": 1}
    first, busy, odd = data["targets"]
    assert first == {
        "name": "bureau_1.hbk",
        "share": "sauvegardes",
        "status": "idle",
        "running": False,
        "progress_pct": None,
        "used_bytes": 1932735283200,
        "encrypted": True,
        "last_backup_at": "2026-12-20T21:00:00Z",
        "last_backup_duration_s": 1260,
        "started_at": None,
    }
    assert (busy["running"], busy["progress_pct"]) == (True, 37.0)
    assert busy["started_at"] == "2026-12-21T16:20:00Z"
    # Une adresse de la source ne sort jamais : la sauvegarde se nomme par son dossier.
    assert "client_ip" not in busy
    assert (odd["used_bytes"], odd["running"]) == (None, False)


async def test_vault_not_installed_is_unsupported(audit, settings):
    with pytest.raises(OpError) as err:
        await run({TARGETS: DsmUnsupported("absent")}, audit, settings)
    assert err.value.code == "unsupported"
