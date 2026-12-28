"""L'état déposé pour les téléphones (`state/1`, protocole section 8.1).

Rien de nouveau n'est demandé à DSM : l'état se bâtit sur les lectures du catalogue, faites
en interne par le moteur (même cache, mêmes délais), et sur l'historique des constantes. Une
lecture qui échoue n'empêche pas l'état : elle va dans `unavailable`.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any, Protocol

from pydantic import BaseModel

from nas_agent import __version__
from nas_agent.aside import Aside, situation
from nas_agent.catalog.ops.checks_vitals import SPECS as VITAL_SPECS
from nas_agent.catalog.ops.checks_vitals import silence
from nas_agent.config import AuditThresholds
from nas_agent.i18n import Lang
from nas_agent.relay.blackbox import METRICS as NAS_METRICS
from nas_agent.relay.blackbox import BlackBox
from nas_agent.relay.months import Months
from nas_agent.sampler import error_code
from nas_agent.tokens import Principal

# Celui qui lit pour l'état des téléphones : les constantes et le stockage, jamais les noms de
# comptes (pas de personal:read) ; jamais un jeton, jamais dans le journal.
RELAY_READER = Principal(
    token_id="relay",  # noqa: S106 - un nom, pas un secret
    label="state for the phones",
    scopes=frozenset({"system:read", "storage:read"}),
)

# Séries envoyées aux téléphones : celles d'avant le 2026-11-26 (l'état reste léger) ; le
# réseau par interface, les conteneurs et les disques en détail se lisent en direct.
PHONE_SERIES = frozenset(
    {*NAS_METRICS, "volume_used_bytes", "volume_total_bytes", "disk_temperature_c"}
)
READS: dict[str, Mapping[str, Any] | None] = {
    "system.info": None,
    "network.overview": None,
    "system.time": None,
    "dsm.update": None,
    "packages.list": None,
    "audit.checks": None,
    "storage.overview": None,
    "backup.hyperbackup.tasks": None,
    "metrics.history": {"tier": "20m", "hours": 24, "metrics": ",".join(sorted(PHONE_SERIES))},
}
# Trente jours, pour le seul remplissage des volumes : l'état se refait chaque minute pour chaque
# NAS, et lire toutes les courbes coûtait 300 ms à chaque fois (revue du 2026-12-23).
FORECAST_READ = ("metrics.history", {"tier": "120m", "hours": 720, "metrics": "volume_used_bytes"})

_REACHABLE = next(s for s in VITAL_SPECS if s.id == "system.reachable")

DAY = 86400.0
# Éléments cités par contrôle dans l'état court (BuiltState.encode_short).
SHORT_ITEMS = 10
FORECAST_WINDOW = 30 * DAY
FORECAST_MIN_HISTORY = 7 * DAY
FORECAST_HORIZON = 365 * DAY


class InternalReader(Protocol):
    @property
    def aside(self) -> Aside: ...

    def read_internal(
        self, op_id: str, params: Mapping[str, Any] | None = None, principal: Principal = ...
    ) -> Awaitable[tuple[BaseModel, datetime]]: ...


def _compact(content: Mapping[str, Any]) -> bytes:
    return json.dumps(content, separators=(",", ":"), ensure_ascii=False).encode()


def iso(at: datetime | None) -> str | None:
    if at is None:
        return None
    return at.astimezone(UTC).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def fill_forecast(
    points: list[tuple[float, float]], total: float | None, now: float
) -> tuple[str, str | None]:
    """Date de remplissage : régression linéaire sur 30 jours, comme la console.

    Au moins 7 jours d'historique et une pente positive ; au-delà d'un an : stable.
    """
    recent = [(t, y) for t, y in points if now - FORECAST_WINDOW <= t <= now]
    if len(recent) < 2 or not total or total <= 0:
        return "unknown", None
    xs = [t for t, _ in recent]
    if max(xs) - min(xs) < FORECAST_MIN_HISTORY:
        return "unknown", None
    n = len(recent)
    x = [(t - now) / DAY for t, _ in recent]
    y = [v for _, v in recent]
    mx, my = sum(x) / n, sum(y) / n
    sxx = sum((xi - mx) ** 2 for xi in x)
    if sxx == 0:
        return "unknown", None
    slope = sum((xi - mx) * (yi - my) for xi, yi in zip(x, y, strict=True)) / sxx
    if slope <= 0:
        return "stable", None
    intercept = my - slope * mx
    days = (total - intercept) / slope
    if days * DAY > FORECAST_HORIZON:
        return "stable", None
    at = max(now, now + days * DAY)
    return "date", iso(datetime.fromtimestamp(at, UTC))


def _local_to_utc(local: str | None, offset: int | None) -> str | None:
    if local is None or offset is None:
        return None
    try:
        at = datetime.fromisoformat(local).replace(tzinfo=UTC) - timedelta(minutes=offset)
    except ValueError:
        return None
    return iso(at)


@dataclass(frozen=True)
class BuiltState:
    content: dict[str, Any]
    digest: str
    checks: dict[str, tuple[str, str, str]]
    """Contrôles qui alertent : id -> (statut, titre, gravité)."""
    backups: dict[str, dict[str, Any]]
    muted: frozenset[str] = frozenset()
    """Contrôles mis de côté dans la console : lus, mais sans alerte."""
    idle: frozenset[str] = frozenset()
    """Contrôles sans objet : bons, mais jamais annoncés « rétablis »."""
    subjects: Mapping[str, Mapping[str, str]] = field(default_factory=dict)
    """Ce qui est en cause dans un contrôle : empreinte du disque, du volume… -> gravité."""
    quiet: Mapping[str, Mapping[str, str]] = field(default_factory=dict)
    """Ce qui y est mis de côté un par un (un disque) : connu, mais sans alerte."""

    def encode(self) -> bytes:
        return _compact(self.content)

    def encode_short(self) -> bytes:
        """L'état tant que personne ne lit ce NAS par le relais : tous les verdicts et les
        constantes du moment, sans les courbes, le bilan, la boîte noire ni ce qui explique un
        contrôle bon."""
        content = {k: v for k, v in self.content.items() if k not in ("months", "black_box")}
        if vitals := content.get("vitals"):
            content["vitals"] = {k: v for k, v in vitals.items() if k != "minutes"}
            content["vitals"]["series"] = []
        content["checks"] = [
            {
                **c,
                "expected": None,
                "advice": None if c.get("status") == "ok" else c.get("advice"),
                "items": [] if c.get("status") == "ok" else c.get("items", [])[:SHORT_ITEMS],
            }
            for c in content.get("checks", [])
        ]
        return _compact(content)


async def _reads(
    engine: InternalReader,
) -> tuple[dict[str, BaseModel], list[dict[str, str]], BaseModel | None]:
    jobs = [engine.read_internal(op, params, RELAY_READER) for op, params in READS.items()]
    jobs.append(engine.read_internal(FORECAST_READ[0], FORECAST_READ[1], RELAY_READER))
    results = await asyncio.gather(*jobs, return_exceptions=True)
    reads: dict[str, BaseModel] = {}
    unavailable: list[dict[str, str]] = []
    for op_id, result in zip(READS, results[:-1], strict=True):
        if isinstance(result, asyncio.CancelledError):
            raise result
        if isinstance(result, BaseException):
            code, _ = error_code(result)
            unavailable.append({"op": op_id, "reason": code})
        else:
            reads[op_id] = result[0]
    forecast = results[-1]
    return reads, unavailable, None if isinstance(forecast, BaseException) else forecast[0]


def _silence_check(
    history: Any, at: datetime, unreachable_minutes: int, lang: Lang
) -> dict[str, Any]:
    """DSM muet : le rapport d'audit ne se lit plus, l'agent constate lui-même le silence."""
    sampling = getattr(history, "sampling", None)
    failing = [(f.op, f.code, f.since) for f in getattr(sampling, "failing", []) or []]
    verdict = silence(failing, at, unreachable_minutes, lang)
    limits = AuditThresholds(unreachable_minutes=unreachable_minutes)
    return {
        "id": _REACHABLE.id,
        "category": "system",
        "title": _REACHABLE.title(lang),
        "severity": _REACHABLE.severity,
        "status": verdict.status,
        "observed": verdict.observed,
        "expected": _REACHABLE.expected(limits, lang),
        "advice": None if verdict.status == "ok" else verdict.advice or _REACHABLE.advice(lang),
        "items": [],
        "aside": None,
    }


async def build_state(
    engine: InternalReader,
    now: Callable[[], datetime] = lambda: datetime.now(UTC),
    *,
    unreachable_minutes: int = 5,
    lang: Lang = "en",
    name: str = "",
    months: Months | None = None,
    black_box: BlackBox | None = None,
) -> BuiltState:
    """L'état d'un NAS. `name` : le nom donné à l'ajout, celui de la console ; sans lui, le nom
    d'hôte lu dans DSM. `months` : le bilan du mois, pour les téléphones ; `black_box` : ce
    qu'il était juste avant de se taire."""
    reads, unavailable, forecast_history = await _reads(engine)
    at = now()
    info = reads.get("system.info")
    network = reads.get("network.overview")
    clock = reads.get("system.time")
    update = reads.get("dsm.update")
    packages = reads.get("packages.list")
    report = reads.get("audit.checks")
    storage = reads.get("storage.overview")
    tasks = reads.get("backup.hyperbackup.tasks")
    history = reads.get("metrics.history")
    offset = getattr(clock, "utc_offset_minutes", None)

    nas = {
        "name": name or getattr(network, "hostname", None),
        "model": getattr(info, "model", None),
        "dsm": getattr(info, "dsm_version", None),
        "uptime_s": getattr(info, "uptime_s", None),
        "temperature_c": getattr(info, "temperature_c", None),
        "utc_offset_minutes": offset,
    }
    updates = {
        "dsm_current": getattr(update, "current_version", None),
        "dsm_update": getattr(update, "update_available", None),
        "dsm_update_version": getattr(update, "update_version", None),
        "dsm_major_version": getattr(update, "major_upgrade_version", None)
        if getattr(update, "major_upgrade_available", None)
        else None,
        "packages_pending": packages.summary.updates_available if packages else None,
        "packages_security": packages.summary.security_updates if packages else None,
    }
    checks = []
    alerting: dict[str, tuple[str, str, str]] = {}
    muted: set[str] = set()
    idle: set[str] = set()
    at_fault: dict[str, dict[str, str]] = {}
    quiet: dict[str, dict[str, str]] = {}
    summary = None
    if report is not None:
        summary = report.summary.model_dump(mode="json")
        for c in report.checks:
            checks.append(
                {
                    "id": c.id,
                    "category": c.category,
                    "title": c.title,
                    "severity": c.severity,
                    "status": c.status,
                    "observed": c.observed,
                    "expected": c.expected,
                    "advice": c.advice,
                    "items": c.items,
                    "aside": c.aside.model_dump(mode="json") if c.aside else None,
                }
            )
            if c.aside is not None:
                muted.add(c.id)
            if c.severity != "info":
                alerting[c.id] = (c.whole_status, c.title, c.observed)
                # Un disque mis de côté puis revenu parce qu'il a empiré est neuf pour les alertes ;
                # repris à la main, ou à la date dite, il est déjà connu.
                at_fault[c.id] = {
                    _print(f"{name}|back" if name in c.came_back else name): level
                    for name, level in c.subjects().items()
                }
                if hushed := c.hushed():
                    quiet[c.id] = {_print(name): level for name, level in hushed.items()}
                if not c.applies:
                    idle.add(c.id)
    else:
        silent = _silence_check(history, at, unreachable_minutes, lang)
        # Trop tôt pour conclure (hub qui redémarre pendant qu'un NAS est muet) : ni alerte, ni
        # « rétabli », ce qui était connu le reste.
        # Jamais relié : rien à dire non plus.
        if silent["status"] in ("ok", "unknown"):
            idle.add(silent["id"])
        # Un NAS éteint exprès (« En ligne » ignoré) se tait, même sans rapport pour le dire.
        mark = engine.aside.of(
            silent["id"], silent["status"], lambda: situation(silent["status"], ()), at
        )
        if mark is not None:
            muted.add(silent["id"])
            silent["aside"] = {
                "kind": mark.kind,
                "scope": mark.scope,
                "until": iso(mark.until),
                "note": mark.note,
            }
        checks.append(silent)
        alerting[silent["id"]] = (silent["status"], silent["title"], silent["observed"])

    series_by: dict[tuple[str, str | None], Any] = {}
    for s in getattr(history, "series", []) or []:
        series_by[(s.metric, s.subject)] = s
    used_history: dict[str, list[tuple[float, float]]] = {}
    for s in getattr(forecast_history, "series", []) or []:
        if s.metric == "volume_used_bytes" and s.subject:
            used_history[s.subject] = [(p.t.timestamp(), p.avg) for p in s.points]

    volumes = []
    disks = []
    if storage is not None:
        for v in storage.volumes:
            fill, full_at = fill_forecast(
                used_history.get(v.id or "", []), v.size_total_bytes, at.timestamp()
            )
            volumes.append(
                {
                    "id": v.id,
                    "path": v.path,
                    "status": v.status,
                    "used_bytes": v.size_used_bytes,
                    "total_bytes": v.size_total_bytes,
                    "used_pct": v.used_pct,
                    "fill": fill,
                    "full_at": full_at,
                }
            )
        for d in storage.disks:
            disks.append(
                {
                    "id": d.id,
                    "name": d.name,
                    "model": d.model,
                    "status": d.status,
                    "healthy": d.healthy,
                    "temperature_c": d.temperature_c,
                }
            )

    backups = []
    backup_memory: dict[str, dict[str, Any]] = {}
    for t in getattr(tasks, "tasks", []) or []:
        entry = {
            "id": t.id,
            "name": t.name,
            "kind": t.kind,
            "running": t.running,
            "failed": t.failed,
            "last_result": t.last_result,
            "last_started_at": _local_to_utc(t.last_started_at, offset),
            "last_ended_at": _local_to_utc(t.last_ended_at, offset),
            "last_success_at": _local_to_utc(t.last_success_at, offset),
            "next_run_at": _local_to_utc(t.schedule.next_run_at if t.schedule else None, offset),
            "last_error": t.last_error,
        }
        backups.append(entry)
        if t.id is not None:
            backup_memory[str(t.id)] = {
                "name": t.name,
                "failed": t.failed,
                "run": t.last_ended_at or t.last_started_at,
                "error": t.last_error,
            }

    vitals_now = {}
    for metric in NAS_METRICS:
        s = series_by.get((metric, None))
        vitals_now[metric] = s.latest.value if s is not None and s.latest is not None else None
    vitals = {
        "now": vitals_now,
        "step_s": getattr(history, "step_s", 1200),
        "since": iso(getattr(history, "since", None)),
        "series": [
            {
                "metric": s.metric,
                "subject": s.subject,
                "unit": s.unit,
                "points": [[int(p.t.timestamp()), p.avg, p.max] for p in s.points],
            }
            for s in getattr(history, "series", []) or []
            if s.metric in PHONE_SERIES and (s.subject is None or s.metric not in NAS_METRICS)
        ],
    }
    content = {
        "schema": "state/1",
        "at": iso(at),
        "agent_version": __version__,
        "nas": nas,
        "updates": updates,
        "summary": summary,
        "checks": checks,
        "volumes": volumes,
        "disks": disks,
        "backups": backups,
        "vitals": vitals,
        "unavailable": unavailable,
    }
    if months is not None:
        content["months"] = await months.get(lang)
    if black_box is not None and (minutes := black_box.minutes(at)) is not None:
        vitals["minutes"] = minutes
    built = BuiltState(
        content,
        _digest(content),
        alerting,
        backup_memory,
        frozenset(muted),
        frozenset(idle),
        at_fault,
        quiet,
    )
    if black_box is not None:
        if report is not None:
            black_box.keep(built.encode_short(), built.digest)
        else:
            silent_for_good = alerting[_REACHABLE.id][0] == "failed"
            if (box := black_box.read(vitals, silent=silent_for_good)) is not None:
                content["black_box"] = box
    return built


def _print(name: str) -> str:
    """La mémoire des alertes ne garde pas le nom d'un disque ou d'un appareil."""
    return hashlib.sha256(name.encode()).hexdigest()[:16]


def _digest(content: Mapping[str, Any]) -> str:
    """Ce qui fait « un état changé » : verdicts, stockage, sauvegardes, mises à jour, lectures
    en échec. Les constantes du moment n'en font pas partie (elles bougent chaque minute)."""
    significant = {
        "nas": {k: content["nas"].get(k) for k in ("name", "model", "dsm")},
        "updates": content["updates"],
        "summary": content["summary"],
        "checks": [(c["id"], c["status"], c["items"], c.get("aside")) for c in content["checks"]],
        "volumes": [
            (
                v["id"],
                v["status"],
                round(v["used_pct"]) if v["used_pct"] is not None else None,
                v["fill"],
                (v["full_at"] or "")[:10],
            )
            for v in content["volumes"]
        ],
        "disks": [(d["id"], d["status"], d["healthy"]) for d in content["disks"]],
        "backups": [
            (b["id"], b["failed"], b["running"], b["last_result"], b["last_success_at"])
            for b in content["backups"]
        ],
        "unavailable": [u["op"] for u in content["unavailable"]],
    }
    text = json.dumps(significant, sort_keys=True, ensure_ascii=False, default=str)
    return hashlib.sha256(text.encode()).hexdigest()


class StateCache:
    """L'état gardé `ttl` secondes : le relais et les alertes du moteur le partagent, pour un
    seul jeu de lectures DSM ; les alertes s'en servent seules quand le relais est absent."""

    def __init__(self, source: Callable[[], Awaitable[BuiltState]], ttl: float = 30.0):
        self._source = source
        self._ttl = ttl
        self._hit: tuple[float, BuiltState] | None = None
        self._lock = asyncio.Lock()

    async def get(self) -> BuiltState:
        loop = asyncio.get_running_loop()
        async with self._lock:
            if self._hit is not None and loop.time() - self._hit[0] < self._ttl:
                return self._hit[1]
            built = await self._source()
            self._hit = (loop.time(), built)
            return built
