"""La boîte noire d'un NAS (conception 2026-12-24-boite-noire-escalade, section 4).

Éteint, un NAS ne se lit plus : l'état que le hub dépose est presque vide, et il remplace le
dernier bon au relais. Le hub garde donc lui-même ce qu'il avait lu juste avant, et le joint à
l'état des téléphones jusqu'au retour du NAS. Rien de neuf n'est lu ni écrit sur le NAS.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Any, Protocol

from nas_agent.history import HistoryStore

METRICS = ("cpu_pct", "memory_pct", "temperature_c", "network_rx_bps", "network_tx_bps")
STEP_S = 60
MINUTES = 30

# Le dernier état lu (avec son empreinte), puis la boîte scellée quand le NAS se tait.
LAST, SEALED = "black_box_last", "black_box"


class Shelf(Protocol):
    def get(self, key: str, default: Any = None) -> Any: ...
    def set(self, key: str, value: Any) -> None: ...


def _instant(ts: float) -> str:
    return datetime.fromtimestamp(ts, UTC).isoformat().replace("+00:00", "Z")


class BlackBox:
    def __init__(self, shelf: Shelf, history: HistoryStore | None):
        self._shelf = shelf
        self._history = history
        self._state: Mapping[str, Any] | None = None
        self._digest = (shelf.get(LAST) or {}).get("digest")

    def minutes(self, now: datetime) -> dict[str, Any] | None:
        """La dernière demi-heure relevée, minute par minute ; rien si elle est trop vieille."""
        last = self._last_minute()
        if last is None or now.timestamp() - last > MINUTES * STEP_S:
            return None
        return self._until(last)

    def _last_minute(self) -> int | None:
        if self._history is None:
            return None
        seen = [at for (m, s), (at, _) in self._history.latest().items() if m in METRICS and not s]
        return int(max(seen).timestamp()) if seen else None

    def _until(self, last: int) -> dict[str, Any] | None:
        if self._history is None:
            return None
        start = last - (MINUTES - 1) * STEP_S
        read = self._history.read("1m", datetime.fromtimestamp(start, UTC), METRICS)
        values: dict[str, list[float | None]] = {}
        for (metric, subject), points in sorted(read.items()):
            if subject:
                continue
            line: list[float | None] = [None] * MINUTES
            for p in points:
                index = (int(p.t.timestamp()) - start) // STEP_S
                if 0 <= index < MINUTES:
                    line[index] = round(p.avg, 1)
            values[metric] = line
        return {"from": start, "step_s": STEP_S, "values": values} if values else None

    def keep(self, short: bytes, digest: str) -> None:
        """Le NAS se lit : son état court, écrit en base seulement quand un verdict a changé."""
        self._state = json.loads(short)
        if digest != self._digest:
            self._shelf.set(LAST, {"digest": digest, "state": self._state})
            self._digest = digest
        if self._shelf.get(SEALED) is not None:
            self._shelf.set(SEALED, None)

    def read(self, vitals: Mapping[str, Any], *, silent: bool) -> dict[str, Any] | None:
        """La boîte noire d'un NAS qui ne se lit plus. Scellée une fois, quand son silence est
        établi (`silent`), avec les courbes que l'historique a encore."""
        sealed = self._shelf.get(SEALED)
        if sealed is not None or not silent:
            return sealed
        state = self._state or (self._shelf.get(LAST) or {}).get("state")
        if state is None:
            return None
        last = self._last_minute()
        minutes = self._until(last) if last is not None else None
        now = dict(state["vitals"]["now"])
        for metric, line in (minutes or {}).get("values", {}).items():
            now[metric] = next((v for v in reversed(line) if v is not None), None)
        kept = {**state["vitals"], "now": now, "series": vitals["series"]}
        kept.update(since=vitals["since"], step_s=vitals["step_s"])
        if minutes is not None:
            kept["minutes"] = minutes
        sealed = {
            "at": _instant(last) if last is not None else state["at"],
            "state": {**state, "vitals": kept},
        }
        self._shelf.set(SEALED, sealed)
        return sealed
