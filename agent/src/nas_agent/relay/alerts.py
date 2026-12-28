"""Ce qui fait une alerte (protocole, section 8.2), et la règle des 30 minutes.

Chaque tour compare l'état neuf à la mémoire : passage d'un contrôle entre « ok »,
« warning » et « failed » (« unknown » ne change rien : DSM injoignable ne fait pas sonner),
exécution nouvelle d'une sauvegarde en échec, sauvegarde rétablie. Au premier tour, ou pour
un contrôle ou une tâche jamais vus, l'état lu sert de point de départ, sans alerte.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any

from nas_agent.i18n import Lang, say
from nas_agent.relay.state import BuiltState, iso

FLAP_WINDOW = timedelta(minutes=30)
RANK = {"recovered": 0, "notice": 1, "warning": 2, "critical": 3}
COUNTED = ("ok", "warning", "failed")
BACKUPS_CHECK = "backup.last_result"
# Les contrôles dont chaque sujet est une panne à part : un disque de plus sonne, même quand le
# contrôle était déjà rouge pour un autre (2026-12-22). Les autres nomment des réglages, des
# paquets ou des adresses, qui bougent sans rien annoncer de neuf ; les tâches Hyper Backup en
# erreur ont leur propre règle, plus bas.
BY_SUBJECT = frozenset(
    {
        "storage.disks",
        "storage.disk_wear",
        "storage.smart_tests",
        "storage.pools",
        "storage.volume_usage",
        "containers.state",
        "certificates.validity",
        "backup.recent_success",
        "backup.abb_devices",
        "backup.cloud_accounts",
        "backup.vault_received",
        "shares.encrypted_mounted",
    }
)
_BAD = ("warning", "failed")


@dataclass
class Memory:
    """Mémoire de la surveillance, gardée dans agent.db (relay_kv « alerts »)."""

    checks: dict[str, str] = field(default_factory=dict)
    # Ce qui est déjà connu de chaque contrôle de BY_SUBJECT : empreinte du sujet -> gravité.
    subjects: dict[str, dict[str, str]] = field(default_factory=dict)
    backups: dict[str, dict[str, Any]] = field(default_factory=dict)
    # Dernière sonnerie par clé : alarme (critical, warning) et retour (recovered) à part.
    alarms: dict[str, dict[str, str]] = field(default_factory=dict)
    recoveries: dict[str, str] = field(default_factory=dict)
    # Ce qui n'a pas sonné et contredit le dernier message envoyé, par clé : se dit à la fin des
    # 30 minutes si c'est toujours vrai. Ni titre, ni constat : ils se relisent à ce moment-là.
    held: dict[str, dict[str, str]] = field(default_factory=dict)
    # Ce qui a sonné en critique et reste vrai, par clé : l'escalade du relais s'y arrête.
    grave: dict[str, dict[str, str]] = field(default_factory=dict)
    started: bool = False

    @classmethod
    def load(cls, raw: Any) -> Memory:
        if not isinstance(raw, dict):
            return cls()
        return cls(
            checks=dict(raw.get("checks") or {}),
            subjects=dict(raw.get("subjects") or {}),
            backups=dict(raw.get("backups") or {}),
            alarms=dict(raw.get("alarms") or {}),
            recoveries=dict(raw.get("recoveries") or {}),
            held=dict(raw.get("held") or {}),
            grave=dict(raw.get("grave") or {}),
            started=bool(raw.get("started")),
        )

    def dump(self) -> dict[str, Any]:
        return {
            "checks": self.checks,
            "subjects": self.subjects,
            "backups": self.backups,
            "alarms": self.alarms,
            "recoveries": self.recoveries,
            "held": self.held,
            "grave": self.grave,
            "started": self.started,
        }


def _level(before: str, after: str) -> str:
    if after == "failed":
        return "critical"
    if after == "warning" and before == "ok":
        return "warning"
    return "recovered"


def _rings(memory: Memory, key: str, level: str, now: datetime) -> bool:
    """Une même clé ne sonne qu'une fois par 30 minutes, sauf si son niveau monte."""
    if level == "recovered":
        last = memory.recoveries.get(key)
        if last is not None and now - datetime.fromisoformat(last) < FLAP_WINDOW:
            return False
        memory.recoveries[key] = now.isoformat()
        return True
    alarm = memory.alarms.get(key)
    if alarm is not None:
        recent = now - datetime.fromisoformat(alarm["at"]) < FLAP_WINDOW
        if recent and RANK[level] <= RANK.get(alarm["level"], 0):
            return False
    memory.alarms[key] = {"at": now.isoformat(), "level": level}
    return True


def _hold(memory: Memory, event: dict[str, Any]) -> None:
    """Retient un événement tu quand le dernier message envoyé dit le contraire : « rétabli »,
    puis la panne revenue pour de bon dans la demi-heure ne sonnait plus jamais (2026-12-22)."""
    key = event["key"]
    alarm, back = memory.alarms.get(key), memory.recoveries.get(key)
    told_back = back is not None and (
        alarm is None or datetime.fromisoformat(back) > datetime.fromisoformat(alarm["at"])
    )
    if event["ring"] or told_back == (event["level"] == "recovered"):
        memory.held.pop(key, None)
    else:
        memory.held[key] = {k: event[k] for k in ("kind", "id", "from", "to", "level")}


def _worse(
    memory: Memory, check_id: str, seen: Mapping[str, str], quiet: Mapping[str, str]
) -> dict[str, str]:
    """Les sujets nouveaux ou aggravés depuis le dernier tour ; rien la première fois (mémoire
    d'un hub d'avant). Retient ce qui est vu, et ce qui est mis de côté (`quiet`) sans le dire."""
    if check_id not in BY_SUBJECT:
        return {}
    known = memory.subjects.get(check_id)
    memory.subjects[check_id] = {**seen, **quiet}
    if known is None:
        return {}
    return {
        name: level
        for name, level in seen.items()
        if level in _BAD and known.get(name) not in (level, "failed")
    }


def _forget(memory: Memory, now: datetime) -> None:
    """Une sonnerie plus vieille que la fenêtre ne retient plus rien : elle ne se garde pas."""
    start = now - FLAP_WINDOW
    memory.alarms = {
        k: v for k, v in memory.alarms.items() if datetime.fromisoformat(v["at"]) > start
    }
    memory.recoveries = {
        k: at for k, at in memory.recoveries.items() if datetime.fromisoformat(at) > start
    }


def _check_event(
    built: BuiltState, key: str, check_id: str, before: str, level: str, more: str = ""
) -> dict[str, Any]:
    status, title, observed = built.checks[check_id]
    advice = {c["id"]: c.get("advice") for c in built.content.get("checks", [])}
    return {
        "key": key,
        "kind": "check",
        "id": check_id,
        "title": title,
        "from": before,
        "to": status,
        "level": level,
        "observed": observed + more,
        "advice": advice.get(check_id),
    }


def _backup_event(built: BuiltState, task_id: str, before: str, lang: Lang) -> dict[str, Any]:
    task = built.backups[task_id]
    name = task.get("name") or say(lang, fr=f"tâche {task_id}", en=f"task {task_id}")
    failed = bool(task["failed"])
    event = {
        "key": f"backup:{task_id}",
        "kind": "backup",
        "id": task_id,
        "title": say(lang, fr=f"Sauvegarde en échec : {name}", en=f"Backup failed: {name}")
        if failed
        else say(lang, fr=f"Sauvegarde rétablie : {name}", en=f"Backup recovered: {name}"),
        "from": before,
        "to": "failed" if failed else "ok",
        "level": "critical" if failed else "recovered",
    }
    if failed:
        event["error"] = task.get("error")
    return event


def _still_true(built: BuiltState, held: Mapping[str, str]) -> bool | None:
    """Ce qui attendait est-il toujours vrai ? None : pas lu cette fois, il attend encore."""
    subject = held["id"]
    if held["kind"] == "backup":
        if BACKUPS_CHECK in built.muted:
            return False
        task = built.backups.get(subject)
        return None if task is None else bool(task["failed"]) == (held["to"] == "failed")
    if subject in built.muted:
        return False
    status = built.checks.get(subject, ("unknown",))[0]
    if status not in COUNTED or subject in built.idle:
        return None
    return status == held["to"]


def _grave(built: BuiltState, memory: Memory, events: list[dict[str, Any]]) -> None:
    """Tient la liste de ce qui a sonné en critique et n'est pas réglé. Réparé, ou mis de côté
    dans la console, il en sort ; pas lu cette fois, il y reste."""
    for e in events:
        if e["level"] == "critical" and e["ring"]:
            memory.grave[e["key"]] = {"kind": e["kind"], "id": e["id"], "to": "failed"}
    memory.grave = {k: g for k, g in memory.grave.items() if _still_true(built, g) is not False}


def _due(built: BuiltState, memory: Memory, now: datetime, lang: Lang) -> list[dict[str, Any]]:
    """Les alertes retenues dont la demi-heure est passée, si elles sont toujours vraies."""
    events = []
    for key, held in sorted(memory.held.items()):
        true = _still_true(built, held)
        if true is False:
            del memory.held[key]
        elif true and _rings(memory, key, held["level"], now):
            del memory.held[key]
            event = (
                _backup_event(built, held["id"], held["from"], lang)
                if held["kind"] == "backup"
                else _check_event(built, key, held["id"], held["from"], held["level"])
            )
            events.append({**event, "ring": True})
    return events


def detect(
    built: BuiltState, memory: Memory, now: datetime, lang: Lang = "en"
) -> list[dict[str, Any]]:
    """Les événements de ce tour ; met la mémoire à jour (statuts et sonneries).

    Ce qui est mis de côté dans la console ne sonne pas, mais la mémoire le suit : repris, un
    contrôle qui va toujours mal est déjà connu, et son retour au vert se dit."""
    events: list[dict[str, Any]] = []
    first = not memory.started
    for check_id, (status, _title, _observed) in sorted(built.checks.items()):
        if status not in COUNTED:
            continue
        # Plus de tâche, plus de paquet : plus rien à regarder, ce qui n'est pas « rétabli ». Ce
        # qui était connu le reste : Hyper Backup s'arrête le temps de sa mise à jour, et son
        # retour ne dit pas une deuxième fois ce qui allait déjà mal.
        if check_id in built.idle:
            memory.checks.setdefault(check_id, status)
            continue
        before = memory.checks.get(check_id)
        memory.checks[check_id] = status
        worse = _worse(
            memory, check_id, built.subjects.get(check_id, {}), built.quiet.get(check_id, {})
        )
        if first or before is None or check_id in built.muted:
            continue
        key = f"check:{check_id}"
        # Du rouge au jaune, mais pour un autre disque : le premier est réglé, celui-ci est neuf.
        eased = (before, status) == ("failed", "warning")
        more = ""
        if before != status and not (eased and worse):
            level = _level(before, status)
        elif worse:
            level = "critical" if "failed" in worse.values() else "warning"
            # Une clé à lui : le deuxième disque sonne, même quelques minutes après le premier.
            key += ":" + hashlib.sha256(" ".join(sorted(worse)).encode()).hexdigest()[:16]
            more = " " + say(
                lang,
                fr="C'est nouveau depuis la dernière alerte.",
                en="This is new since the last alert.",
            )
        else:
            continue
        event = _check_event(built, key, check_id, before, level, more)
        event["ring"] = _rings(memory, key, level, now)
        _hold(memory, event)
        events.append(event)
    for task_id, task in sorted(built.backups.items()):
        before = memory.backups.get(task_id)
        memory.backups[task_id] = {"failed": bool(task["failed"]), "run": task["run"]}
        # Le contrôle des tâches en erreur mis de côté : une tâche cassée qu'on connaît ne sonne
        # plus à chaque exécution.
        if first or before is None or BACKUPS_CHECK in built.muted:
            continue
        new_run = task["run"] != before.get("run")
        if task["failed"]:
            if before.get("failed") and not new_run:
                continue
        elif not before.get("failed"):
            continue
        event = _backup_event(built, task_id, "failed" if before.get("failed") else "ok", lang)
        event["ring"] = _rings(memory, event["key"], event["level"], now)
        _hold(memory, event)
        events.append(event)
    if not first:
        events += _due(built, memory, now, lang)
    _grave(built, memory, events)
    memory.started = True
    _forget(memory, now)
    return events


def header_level(events: list[dict[str, Any]]) -> tuple[str, bool]:
    """Niveau de l'en-tête signé : le plus haut de ceux qui sonnent, sinon de tous."""
    ringing = [e["level"] for e in events if e["ring"]]
    pool = ringing or [e["level"] for e in events]
    return max(pool, key=RANK.__getitem__), bool(ringing)


# Contenu en clair d'une alerte : le relais refuse une alerte de plus de 6 Kio (plus 256 octets
# par téléphone) ; chiffrée puis encodée deux fois en base64url, elle grossit de 80 % environ.
ALERT_PLAINTEXT_MAX = 2800
TEXT_MAX = 280
_TEXT_FIELDS = ("title", "observed", "advice", "error")


def alert_content(events: list[dict[str, Any]], nas_name: str | None, now: datetime) -> dict:
    """Le contenu `alert/1`, tenu sous ALERT_PLAINTEXT_MAX : textes coupés, puis les derniers
    événements retirés au besoin (`omitted` dit combien)."""
    trimmed = [
        {k: (v[:TEXT_MAX] if k in _TEXT_FIELDS and isinstance(v, str) else v) for k, v in e.items()}
        for e in events
    ]
    content: dict[str, Any] = {
        "schema": "alert/1",
        "at": iso(now),
        "nas_name": (nas_name or "")[:64] or None,
        "events": trimmed,
    }
    omitted = 0
    while len(json.dumps(content, ensure_ascii=False).encode()) > ALERT_PLAINTEXT_MAX:
        if len(content["events"]) <= 1:
            break
        content["events"] = content["events"][:-1]
        omitted += 1
        content["omitted"] = omitted
    return content


def notification_text(events: list[dict[str, Any]], nas_name: str | None) -> str | None:
    """Texte en clair (réglage clear_notifications) : « <titre> (<NAS>) », 140 caractères."""
    first = next((e for e in events if e["ring"]), None)
    if first is None:
        return None
    text = f"{first['title']} ({nas_name})" if nas_name else first["title"]
    return text[:140]
