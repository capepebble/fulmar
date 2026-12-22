"""« Ignorer » et « Plus tard », tenus par le hub (revue du 2026-12-21, étape 3).

Un contrôle mis de côté se lit toujours, mais ne compte plus : ni dans le bilan des contrôles, ni
dans l'état des téléphones, ni dans les alertes. Jusque-là la console était seule à le savoir :
elle disait « tout va bien » pendant que le téléphone sonnait.

- **Ignorer** : un contrôle qu'on ne suit plus, sur un NAS ou sur tout le parc.
- **Plus tard** : une pause sur un contrôle d'un NAS, jusqu'à une date, et pour la situation vue à
  ce moment-là : son état et ses sujets en cause (le volume, le disque), sans leurs valeurs, qui
  bougent à chaque relevé. Un état qui change, un sujet de plus ou qui s'aggrave, et la ligne
  revient.

Des réglages du hub, jamais une écriture sur le NAS. Rien de ce que dit le NAS n'est gardé : une
empreinte de la situation, la date et la note qu'on a écrite.
"""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from itertools import zip_longest
from pathlib import Path
from typing import Literal

ASIDE_FILE = "aside.json"
CHECK_ID = re.compile(r"^[a-z_]{1,40}\.[a-z0-9_]{1,40}$")
NOTE_MAX = 140
LATER_MAX = timedelta(days=367)
_SUBJECT = re.compile(r" ?: ")


_LEVEL = {"unknown": 0, "warning": 1, "failed": 2}


def subjects(status: str, items: Iterable[str], levels: Iterable[str] = ()) -> dict[str, str]:
    """Les sujets en cause (ce qui précède « : » dans « /volume1 : 83 % »), sans leurs valeurs, et
    la gravité de chacun : celle du contrôle, sauf si `levels` la donne, dans l'ordre d'`items`."""
    out: dict[str, str] = {}
    for item, level in zip_longest(items, levels):
        if item is None:
            break
        name = _SUBJECT.split(item, maxsplit=1)[0].strip() or item.strip()
        level = level or status
        if name not in out or _LEVEL.get(level, 0) > _LEVEL.get(out[name], 0):
            out[name] = level
    return out


def situation(status: str, items: Iterable[str], levels: Iterable[str] = ()) -> str:
    """L'empreinte d'une situation : l'état, les sujets en cause et la gravité de chacun."""
    lines = sorted(f"{name}={level}" for name, level in subjects(status, items, levels).items())
    return hashlib.sha256(f"{status}|{chr(10).join(lines)}".encode()).hexdigest()


def clean_note(note: str) -> str:
    """Une ligne, sans caractère de contrôle, de 140 caractères au plus."""
    return " ".join("".join(c if c.isprintable() else " " for c in note).split())[:NOTE_MAX]


@dataclass(frozen=True)
class Later:
    until: datetime
    note: str
    key: str


@dataclass(frozen=True)
class Mark:
    """Ce qui met un contrôle de côté maintenant."""

    kind: Literal["ignored", "later"]
    scope: Literal["nas", "fleet"]
    until: datetime | None = None
    note: str = ""


@dataclass(frozen=True)
class Aside:
    """Les choix qui valent pour un NAS."""

    everywhere: frozenset[str] = frozenset()
    here: frozenset[str] = frozenset()
    later: Mapping[str, Later] = field(default_factory=dict)

    def of(self, check_id: str, status: str, key: Callable[[], str], now: datetime) -> Mark | None:
        """La marque de ce contrôle, ou rien. `key` n'est calculée que s'il est en pause."""
        if check_id in self.here:
            return Mark("ignored", "nas")
        if check_id in self.everywhere:
            return Mark("ignored", "fleet")
        rule = self.later.get(check_id)
        if rule is None or status not in ("warning", "failed") or rule.until <= now:
            return None
        return Mark("later", "nas", rule.until, rule.note) if rule.key == key() else None


def _ids(raw: object) -> frozenset[str]:
    if not isinstance(raw, list):
        return frozenset()
    return frozenset(x for x in raw if isinstance(x, str) and CHECK_ID.match(x))


def _load(directory: Path) -> dict:
    """Un fichier absent ou abîmé ne met rien de côté : mieux vaut une ligne de trop."""
    try:
        raw = json.loads((directory / ASIDE_FILE).read_text())
    except (OSError, ValueError):
        return {}
    return raw if isinstance(raw, dict) else {}


def read_ignored(directory: Path) -> frozenset[str]:
    return _ids(_load(directory).get("ignored"))


def read_later(directory: Path) -> dict[str, Later]:
    raw = _load(directory).get("later")
    out: dict[str, Later] = {}
    for check_id, v in raw.items() if isinstance(raw, dict) else ():
        try:
            until = datetime.fromisoformat(v["until"])
            rule = Later(until, clean_note(str(v["note"])), str(v["key"]))
        except (KeyError, TypeError, ValueError):
            continue
        if CHECK_ID.match(check_id) and until.tzinfo is not None:
            out[check_id] = rule
    return out


def dump(ignored: Iterable[str], later: Mapping[str, Later], now: datetime) -> str:
    """Le fichier d'un dossier ; les pauses finies n'y restent pas."""
    kept = {
        k: {"until": v.until.astimezone(UTC).isoformat(), "note": v.note, "key": v.key}
        for k, v in sorted(later.items())
        if v.until > now
    }
    return json.dumps({"ignored": sorted(ignored), "later": kept}, indent=2) + "\n"
