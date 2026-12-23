"""« Ignorer » et « Plus tard », tenus par le hub (revue du 2026-12-21, étape 3).

Un contrôle mis de côté se lit toujours, mais ne compte plus : ni dans le bilan des contrôles, ni
dans l'état des téléphones, ni dans les alertes. Jusque-là la console était seule à le savoir :
elle disait « tout va bien » pendant que le téléphone sonnait.

- **Ignorer** : un contrôle qu'on ne suit plus, sur un NAS ou sur tout le parc.
- **Plus tard** : une pause sur un contrôle d'un NAS, jusqu'à une date, et pour la situation vue à
  ce moment-là : son état et ses sujets en cause (le volume, le disque), sans leurs valeurs, qui
  bougent à chaque relevé. Un état qui change, un sujet de plus ou qui s'aggrave, et la ligne
  revient.
- **Un disque** (2026-12-23) : l'un ou l'autre, pour ce disque seul, depuis Stockage. Ses compteurs
  du moment sont gardés avec : un secteur de plus, et il revient, même « ignoré ».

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
_HEX = re.compile(r"^[0-9a-f]{32}$")
_COUNT = re.compile(r"^[a-z_]{1,30}$")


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
class Fact:
    """Un élément en cause qui peut être mis de côté seul : un disque et ses compteurs."""

    name: str
    # Empreinte de son numéro de série : un disque neuf dans la même baie n'hérite de rien.
    key: str
    level: str
    counts: Mapping[str, int] = field(default_factory=dict)


@dataclass(frozen=True)
class ItemRule:
    """Un élément mis de côté, avec ce qu'on en savait à ce moment-là."""

    kind: Literal["ignored", "later"]
    until: datetime | None
    note: str
    level: str
    counts: Mapping[str, int]

    def over(self, now: datetime) -> bool:
        return self.until is not None and self.until <= now

    def risen(self, fact: Fact) -> tuple[str, int, int] | None:
        """Le premier compteur qui a monté : son nom, sa valeur d'alors, celle de maintenant."""
        for name, value in fact.counts.items():
            if value > self.counts.get(name, 0):
                return name, self.counts.get(name, 0), value
        return None

    def worse(self, fact: Fact) -> bool:
        return self.risen(fact) is not None or _LEVEL.get(fact.level, 0) > _LEVEL.get(self.level, 0)


def item_key(identity: str) -> str:
    return hashlib.sha256(identity.encode()).hexdigest()[:32]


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
    # Par contrôle, puis par empreinte de l'élément.
    items: Mapping[str, Mapping[str, ItemRule]] = field(default_factory=dict)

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


def _rule(raw: object) -> ItemRule | None:
    try:
        until = datetime.fromisoformat(raw["until"]) if raw["until"] is not None else None
        rule = ItemRule(
            raw["kind"], until, clean_note(str(raw["note"])), str(raw["level"]), dict(raw["counts"])
        )
    except (KeyError, TypeError, ValueError):
        return None
    if rule.kind not in ("ignored", "later") or (rule.kind == "later") != (until is not None):
        return None
    if until is not None and until.tzinfo is None:
        return None
    if not all(_COUNT.match(str(k)) and type(v) is int for k, v in rule.counts.items()):
        return None
    return rule


def read_items(directory: Path) -> dict[str, dict[str, ItemRule]]:
    raw = _load(directory).get("items")
    out: dict[str, dict[str, ItemRule]] = {}
    for check_id, rules in raw.items() if isinstance(raw, dict) else ():
        if not CHECK_ID.match(check_id) or not isinstance(rules, dict):
            continue
        kept = {k: r for k, v in rules.items() if _HEX.match(k) and (r := _rule(v)) is not None}
        if kept:
            out[check_id] = kept
    return out


def dump(
    ignored: Iterable[str],
    later: Mapping[str, Later],
    now: datetime,
    items: Mapping[str, Mapping[str, ItemRule]] | None = None,
) -> str:
    """Le fichier d'un dossier ; les pauses finies n'y restent pas."""
    kept = {
        k: {"until": v.until.astimezone(UTC).isoformat(), "note": v.note, "key": v.key}
        for k, v in sorted(later.items())
        if v.until > now
    }
    body: dict[str, object] = {"ignored": sorted(ignored), "later": kept}
    alone = {
        check_id: {
            key: {
                "kind": r.kind,
                "until": r.until.astimezone(UTC).isoformat() if r.until else None,
                "note": r.note,
                "level": r.level,
                "counts": dict(r.counts),
            }
            for key, r in sorted(rules.items())
            if not r.over(now)
        }
        for check_id, rules in sorted((items or {}).items())
    }
    if any(alone.values()):
        body["items"] = {k: v for k, v in alone.items() if v}
    return json.dumps(body, indent=2) + "\n"
