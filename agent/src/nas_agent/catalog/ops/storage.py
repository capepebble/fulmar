"""Stockage : volumes, groupes de stockage, disques et leur santé."""

from __future__ import annotations

import re
from datetime import UTC, datetime

from pydantic import BaseModel, Field

from nas_agent.catalog.model import DsmCall, OpContext, Operation
from nas_agent.catalog.ops._util import (
    VERIFIED_DS420P_DSM741,
    as_bool,
    as_int,
    as_list,
    as_map,
    as_str,
    pct,
)

LOAD_INFO = DsmCall("SYNO.Storage.CGI.Storage", "load_info", 1)

HEALTHY = {"normal"}
# Un disque dans aucun groupe de stockage (vu le 2026-12-23 sur un vrai NAS) : il ne stocke rien, il
# n'est pas en panne. Sorti d'un groupe, il laisse ce groupe dégradé, et `storage.pools` le dit.
UNUSED = {"not_use"}


class Volume(BaseModel):
    id: str | None
    path: str | None
    status: str | None
    fs_type: str | None
    raid: str | None
    pool_id: str | None
    size_total_bytes: int | None
    size_used_bytes: int | None
    used_pct: float | None
    busy: bool = Field(False, description="DSM is working on it (expanding, checking...).")
    status_from_space: bool = Field(
        False,
        description='A status other than "normal" that only reflects the space used (DSM says '
        '"attention" when a volume is almost full), with no RAID or disk trouble.',
    )


class Pool(BaseModel):
    id: str | None
    number: int | None = Field(description='Number DSM shows ("Storage Pool 1").')
    status: str | None
    raid: str | None
    disks: list[str]
    disk_failures: int | None
    redundant: bool | None = Field(
        description="Survives the loss of a disk; false for Basic, JBOD, RAID 0 and SHR without "
        "protection."
    )
    scrubbing_last_at: str | None = Field(description="Last data scrubbing, ISO 8601 UTC.")
    scrubbing_scheduled: bool | None
    status_from_space: bool = Field(
        False,
        description='A status other than "normal" that only reflects the space used (DSM says '
        '"attention" when a volume is almost full), with no RAID or disk trouble.',
    )
    busy: bool = Field(
        False,
        description="DSM is working on it (expanding, repairing, converting...).",
    )
    activity: str | None = Field(
        None,
        description='Work in progress: "scrubbing", or the state DSM gives while it works on the '
        'pool ("repairing", "expanding"...); missing: nothing running.',
    )
    activity_pct: float | None = Field(
        None, description="Progress of that work, 0 to 100; missing: DSM gives none."
    )
    activity_scheduled: bool = Field(
        False, description="That scrubbing was started by DSM's own schedule, not by someone."
    )


class Disk(BaseModel):
    id: str | None
    name: str | None
    model: str | None
    vendor: str | None
    serial: str | None
    firmware: str | None
    type: str | None
    size_bytes: int | None
    status: str | None
    smart_status: str | None
    temperature_c: int | None
    bad_sectors_exceeded: bool | None
    remaining_life_low: bool | None
    ssd: bool = Field(False, description="Solid-state drive (SATA or NVMe).")
    unused: bool = Field(False, description="In no storage pool: it stores nothing.")
    healthy: bool = Field(description="Normal status (or unused) and normal SMART.")


class StorageSummary(BaseModel):
    disks_total: int
    disks_unhealthy: int
    volumes_total: int
    volumes_not_normal: int
    pools_not_normal: int


class StorageOverview(BaseModel):
    summary: StorageSummary
    volumes: list[Volume]
    pools: list[Pool]
    disks: list[Disk]
    scrubbing_schedule_enabled: bool | None = Field(
        description="Data scrubbing schedule turned on (Storage Manager)."
    )


def _disk(item) -> Disk:
    m = as_map(item)
    status, smart = as_str(m.get("status")), as_str(m.get("smart_status"))
    bad = as_bool(m.get("exceed_bad_sector_thr"))
    low = as_bool(m.get("below_remain_life_thr"))
    return Disk(
        id=as_str(m.get("id")),
        name=as_str(m.get("name")),
        model=as_str(m.get("model")),
        vendor=as_str(m.get("vendor")),
        serial=as_str(m.get("serial")),
        firmware=as_str(m.get("firm")),
        type=as_str(m.get("diskType")),
        size_bytes=as_int(m.get("size_total")),
        status=status,
        smart_status=smart,
        temperature_c=as_int(m.get("temp")),
        bad_sectors_exceeded=bad,
        remaining_life_low=low,
        ssd=bool(as_bool(m.get("isSsd"))) or "NVMe" in (as_str(m.get("diskType")) or ""),
        unused=status in UNUSED,
        healthy=status in HEALTHY | UNUSED and smart in HEALTHY and not bad and not low,
    )


def _from_space(status: str | None, space) -> bool:
    """DSM 7.4 tire l'état d'un volume, et de son groupe, de sa place : presque plein, il dit
    « attention » (`space_status.detail` « fs_almost_full ») sans que rien ne soit dégradé (vu le
    2026-12-11 sur un DS1821+). Vrai si l'état hors « normal » est exactement celui que donne la
    place, et que la place parle de remplissage."""
    s = as_map(space)
    reason = f"{as_str(s.get('detail')) or ''} {as_str(s.get('status')) or ''}"
    return (
        status is not None
        and status not in HEALTHY
        and as_str(s.get("summary_status")) == status
        and "full" in reason
    )


def _busy(m) -> bool:
    """DSM travaille sur ce groupe ou ce volume : il le dit lui-même (`is_actioning`, que lit le
    Gestionnaire de stockage), sinon son état le dit (« expanding », « repairing »)."""
    status = as_str(m.get("status")) or ""
    return bool(as_bool(m.get("is_actioning"))) or status.endswith("ing")


def _volume(item) -> Volume:
    m = as_map(item)
    size = as_map(m.get("size"))
    total, used = as_int(size.get("total")), as_int(size.get("used"))
    return Volume(
        id=as_str(m.get("id")),
        path=as_str(m.get("vol_path")),
        status=as_str(m.get("status")),
        fs_type=as_str(m.get("fs_type")),
        raid=as_str(m.get("device_type")),
        pool_id=as_str(m.get("pool_path")),
        size_total_bytes=total,
        size_used_bytes=used,
        used_pct=pct(used, total),
        busy=_busy(m),
        status_from_space=_from_space(as_str(m.get("status")), m.get("space_status")),
    )


# Types de groupe du Gestionnaire de stockage (DSM 7.4) : sans redondance, un disque perdu
# emporte le volume.
_NOT_REDUNDANT = frozenset({"basic", "raid_0", "raid_linear", "shr_without_disk_protect"})
_REDUNDANT = frozenset(
    {
        "raid_1",
        "raid_5",
        "raid_6",
        "raid_10",
        "raid_f1",
        "shr_with_1_disk_protect",
        "shr_with_2_disk_protect",
        "shr_2",
    }
)


def _epoch(value) -> str | None:
    seconds = as_int(value)
    if not seconds or seconds < 0:
        return None
    return datetime.fromtimestamp(seconds, UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def _activity(m) -> tuple[str | None, float | None]:
    """Ce que DSM fait sur le groupe en ce moment, et où il en est. Vu sur un vrai NAS le
    2026-12-21 : « background_scrubbing », « schedule_running » et « percent » en texte ("7.63") ;
    « -1 » quand rien ne tourne."""
    status, scrub = as_str(m.get("status")) or "", as_str(m.get("scrubbingStatus")) or ""
    if status == "background_scrubbing" or scrub.endswith("_running"):
        activity = "scrubbing"
    elif status.endswith("ing"):
        activity = status
    else:
        return None, None
    try:
        pct = float(as_map(m.get("progress")).get("percent"))
    except (TypeError, ValueError):
        pct = None
    return activity, pct if pct is not None and 0 <= pct <= 100 else None


def _pool(item) -> Pool:
    m = as_map(item)
    activity, activity_pct = _activity(m)
    raid = as_str(m.get("device_type"))
    status, failures = as_str(m.get("status")), as_int(m.get("disk_failure_number"))
    # Un disque qui n'est plus « normal » dans le RAID, ou une panne comptée : l'« attention »
    # ne vient plus seulement de la place.
    devices = [
        as_map(d) for r in as_list(m.get("raids")) for d in as_list(as_map(r).get("devices"))
    ]
    sound = failures == 0 and all(as_str(d.get("status")) in HEALTHY for d in devices)
    return Pool(
        id=as_str(m.get("id")),
        number=as_int(m.get("num_id")),
        status=status,
        raid=raid,
        disks=[str(d) for d in as_list(m.get("disks"))],
        disk_failures=as_int(m.get("disk_failure_number")),
        redundant=True if raid in _REDUNDANT else False if raid in _NOT_REDUNDANT else None,
        scrubbing_last_at=_epoch(m.get("last_done_time")),
        scrubbing_scheduled=as_bool(m.get("is_scheduled")),
        status_from_space=sound and _from_space(status, m.get("space_status")),
        busy=_busy(m),
        activity=activity,
        activity_pct=activity_pct,
        activity_scheduled=activity == "scrubbing"
        and as_str(m.get("scrubbingStatus")) == "schedule_running",
    )


def _rank(name: str | None) -> tuple[bool, int, str]:
    """« /volume2 » avant « /volume10 » ; ce qui n'a pas de numéro, à la fin."""
    digits = re.search(r"(\d+)$", name or "")
    return digits is None, int(digits[1]) if digits else 0, name or ""


def _overview(_ctx: OpContext, responses) -> StorageOverview:
    d = as_map(responses[LOAD_INFO.key])
    disks = [_disk(x) for x in as_list(d.get("disks"))]
    # DSM les rend dans le désordre (volume 3, 2, 4, 1) : dans l'ordre de leur numéro.
    volumes = sorted(
        (_volume(x) for x in as_list(d.get("volumes"))), key=lambda v: _rank(v.path or v.id)
    )
    pools = sorted(
        (_pool(x) for x in as_list(d.get("storagePools"))),
        key=lambda p: (p.number is None, p.number or 0),
    )
    return StorageOverview(
        summary=StorageSummary(
            disks_total=len(disks),
            disks_unhealthy=sum(not x.healthy for x in disks),
            volumes_total=len(volumes),
            volumes_not_normal=sum(v.status not in HEALTHY for v in volumes),
            pools_not_normal=sum(p.status not in HEALTHY for p in pools),
        ),
        volumes=volumes,
        pools=pools,
        disks=disks,
        scrubbing_schedule_enabled=as_bool(
            as_map(as_map(d.get("env")).get("data_scrubbing")).get("sche_enabled")
        ),
    )


OPERATIONS = [
    Operation(
        id="storage.overview",
        title="Storage: volumes, pools and disks",
        description="State of the volumes (usage, file system, RAID), storage pools and disks "
        "(SMART, temperature, bad sectors, wear).",
        kind="read",
        scope="storage:read",
        path="/storage/overview",
        result_model=StorageOverview,
        transform=_overview,
        calls=(LOAD_INFO,),
        cache_ttl=60,
        verified_on=VERIFIED_DS420P_DSM741,
    ),
]
