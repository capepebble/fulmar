"""Hyper Backup Vault : les sauvegardes que ce NAS reçoit d'autres NAS (retour d'essai du
2026-12-21 : « il y a quand même les deux aspects du backup »).

Appel lu dans les définitions du paquet (`SYNO.Backup.Service.VersionBackup.lib`, Vault 4 sur le
NAS d'essai, réservé aux administrateurs) ; forme de chaque sauvegarde reçue lue dans
l'interface du paquet (`backup_server.js`) : nom, dossier, taille, état (« idle », « backuping »,
« waiting », « suspending », « version_deleting »), début et durée de la dernière sauvegarde,
chiffrement, avancement en cours (`progress.step` « data_backup » ou « app_backup »).
La taille est en Kio, et non en octets : l'interface la multiplie par 1024 avant de l'afficher
(forme confirmée le 2026-12-22 sur 34 copies reçues par trois NAS).
L'adresse de la source (`client_ip`) n'est jamais rendue.
"""

from __future__ import annotations

from pydantic import BaseModel, Field

from nas_agent.catalog.model import DsmCall, OpContext, Operation
from nas_agent.catalog.ops._util import as_bool, as_int, as_list, as_map, as_str

_FROM_NAS = " Read on the NAS that receives the backups (Hyper Backup Vault)."

TARGETS = DsmCall("SYNO.Backup.Service.VersionBackup.Target", "list", 1)

# Une sauvegarde reçue en train de s'écrire, ou de faire le ménage de ses versions.
_BUSY = {"backuping", "version_deleting"}


class VaultTarget(BaseModel):
    name: str | None = Field(description="Name of the backup received (its .hbk folder).")
    share: str | None = Field(description="Shared folder that holds it.")
    status: str | None = Field(
        description='State as Vault gives it: "idle", "backuping", "waiting", "suspending", '
        '"version_deleting".'
    )
    running: bool = Field(description="A backup is being received, or old versions removed.")
    progress_pct: float | None = Field(description="Progress of the backup received, 0 to 100.")
    used_bytes: int | None
    encrypted: bool | None = Field(description="Encrypted on the client side.")
    last_backup_at: str | None = Field(description="Start of the last backup, ISO 8601 UTC.")
    last_backup_duration_s: int | None
    started_at: str | None = Field(
        description="Start of the backup being received, ISO 8601 UTC; null when none is."
    )


class VaultSummary(BaseModel):
    total: int
    running: int


class HyperBackupVault(BaseModel):
    summary: VaultSummary
    targets: list[VaultTarget]


def _epoch(value) -> str | None:
    from datetime import UTC, datetime

    seconds = as_int(value)
    if not seconds or seconds <= 0:
        return None
    return datetime.fromtimestamp(seconds, UTC).isoformat().replace("+00:00", "Z")


def _progress(status: str | None, item) -> float | None:
    if status not in _BUSY:
        return None
    p = as_map(item.get("progress"))
    step = as_str(p.get("step"))
    raw = p.get("progress") if step == "data_backup" else p.get("current_app_percent")
    try:
        pct = float(raw)
    except (TypeError, ValueError):
        return None
    return pct if 0 <= pct <= 100 else None


def _target(item) -> VaultTarget:
    m = as_map(item)
    status = as_str(m.get("status"))
    size = m.get("used_size")
    known = isinstance(size, int) and not isinstance(size, bool) and size >= 0
    return VaultTarget(
        name=as_str(m.get("target_name")) or as_str(m.get("target_id")),
        share=as_str(m.get("share")),
        status=status,
        running=status in _BUSY,
        progress_pct=_progress(status, m),
        used_bytes=size * 1024 if known else None,
        encrypted=as_bool(m.get("is_enc")),
        last_backup_at=_epoch(m.get("last_backup_start_time")),
        last_backup_duration_s=as_int(m.get("last_backup_duration")),
        started_at=_epoch(m.get("start_time")) if status in _BUSY else None,
    )


def _vault(_ctx: OpContext, responses) -> HyperBackupVault:
    targets = [_target(t) for t in as_list(as_map(responses[TARGETS.key]).get("target_list"))]
    return HyperBackupVault(
        summary=VaultSummary(total=len(targets), running=sum(t.running for t in targets)),
        targets=targets,
    )


OPERATIONS = [
    Operation(
        id="backup.vault",
        title="Hyper Backup Vault: backups received",
        description=(
            "Backups this NAS receives from other NAS through Hyper Backup Vault: name, shared "
            "folder, size, state, progress of a backup being received, start and duration of "
            "the last backup, start of the one in progress, client-side encryption. The address of "
            "the sending NAS is never returned."
        )
        + _FROM_NAS,
        kind="read",
        scope="backup:read",
        path="/backup/vault",
        result_model=HyperBackupVault,
        transform=_vault,
        calls=(TARGETS,),
        cache_ttl=60,
    ),
]
