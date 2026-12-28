"""Le bilan du mois pour les téléphones (conception 2026-11-26-bilan-du-mois).

L'état emporte le mois en cours et le précédent, en quelques lignes chacun. `report.month` relit
des mois de courbes : le mois en cours se relit au plus tous les quarts d'heure, quand l'état se
refait chaque minute ; un mois fini, une seule fois.
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

from nas_agent.i18n import Lang
from nas_agent.tokens import Principal
from nas_agent.verdicts import month_of

log = logging.getLogger(__name__)

KEEP_S = 900.0
# Ce qu'un téléphone montre d'une liste ; le bilan entier est dans la console.
INCIDENTS = 20
RESTARTS = 20

READER = Principal(
    token_id="relay",  # noqa: S106 - un nom, pas un secret
    label="monthly report for the phones",
    scopes=frozenset({"audit:checks"}),
)


def _brief(r: Any) -> dict[str, Any]:
    # Les plus récents : ce sont ceux qu'on vient chercher.
    incidents = sorted(r.incidents, key=lambda i: i.at, reverse=True)
    end = r.end_state
    return {
        "month": r.month,
        "in_progress": r.in_progress,
        "end": None
        if end.source == "none"
        else {"ok": end.ok, "warning": end.warning, "failed": end.failed},
        "incidents_total": len(incidents),
        "incidents_open": sum(1 for i in incidents if i.recovered_at is None),
        "incidents": [
            {"title": i.title, "status": i.status, "at": i.at, "recovered_at": i.recovered_at}
            for i in incidents[:INCIDENTS]
        ],
        "read_pct": r.availability.read_pct,
        "read_since": r.availability.since,
        "restarts_total": len(r.restarts),
        "restarts": [x.at for x in reversed(r.restarts)][:RESTARTS],
        "temperature_max": r.vitals.temperature_max if r.vitals else None,
        "volumes": [
            {"id": v.volume, "end_pct": v.end_pct, "grown_bytes": v.grown_bytes} for v in r.volumes
        ],
        "orders": [{"op": o.op, "count": o.count} for o in r.fulmar.orders],
    }


class Months:
    def __init__(self, engine: Any, clock: Callable[[], datetime] = lambda: datetime.now(UTC)):
        self._engine = engine
        self._clock = clock
        self._kept: dict[tuple[str, Lang], tuple[datetime, dict[str, Any] | None]] = {}

    async def get(self, lang: Lang) -> list[dict[str, Any]]:
        """Le mois en cours puis le précédent ; un mois dont rien n'est noté n'y est pas."""
        now = self._clock().astimezone(UTC)
        current = month_of(now)
        previous = month_of(now.replace(day=1) - timedelta(days=1))
        # Une seule langue et deux mois : rien ne s'accumule.
        self._kept = {
            k: v for k, v in self._kept.items() if k[0] in (current, previous) and k[1] == lang
        }
        found = [await self._one(m, lang, now) for m in (current, previous)]
        return [m for m in found if m is not None]

    async def _one(self, month: str, lang: Lang, now: datetime) -> dict[str, Any] | None:
        kept = self._kept.get((month, lang))
        if kept is not None:
            at, brief = kept
            final = brief is not None and not brief["in_progress"] and brief["end"] is not None
            if final or now - at < timedelta(seconds=KEEP_S):
                return brief
        brief = None
        try:
            report, _at = await self._engine.read_internal(
                "report.month", {"month": month}, READER, lang
            )
            if report.end_state.source != "none" or report.availability.read_pct is not None:
                brief = _brief(report)
        except Exception:  # l'état part sans bilan plutôt que pas du tout
            log.warning("Monthly report for the phones: not read", exc_info=True)
        self._kept[(month, lang)] = (now, brief)
        return brief
