"""Le poids des dossiers d'un NAS, au hub (conception 2026-12-23-pour-la-0.7.0, section 8) : ce
que la console demande, ce que le NAS répond en tranches, et le dernier résultat de chaque dossier
partagé.

Un parcours à la fois par NAS. La demande se joint à la réponse à ses constantes, et s'y joint
encore tant qu'il ne l'a pas prise. Le NAS joint aux siennes son avancement, puis chaque tranche ;
des constantes qui n'en disent plus rien avant la fin : son programme est reparti, le parcours est
perdu. Les tranches attendent en mémoire : un hub redémarré les redemande une à une.

Des noms de dossiers sont des données personnelles : le résultat ne sort que par la console, jamais
par le catalogue, un téléphone ou une IA, et s'efface à la demande et avec le NAS.
"""

from __future__ import annotations

import gzip
import json
import secrets
import sqlite3
import threading
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

SCHEMA = """
CREATE TABLE IF NOT EXISTS folder_scan (
    member_id TEXT PRIMARY KEY,
    id TEXT NOT NULL,
    share TEXT NOT NULL,
    files INTEGER NOT NULL,
    asked_at REAL NOT NULL,
    state TEXT NOT NULL,
    why TEXT,
    told_at REAL,
    said TEXT
);
CREATE TABLE IF NOT EXISTS folder_result (
    member_id TEXT NOT NULL,
    share TEXT NOT NULL,
    at REAL NOT NULL,
    head TEXT NOT NULL,
    body BLOB NOT NULL,
    PRIMARY KEY (member_id, share)
);
"""

# Un NAS qui n'a pas pris la demande après ce temps ne la prendra pas : par le relais, ses
# constantes partent toutes les deux minutes.
ASK_FOR_S = 900
# Un parcours dure douze heures au plus : au bout d'un jour, il n'en viendra plus rien.
READ_FOR_S = 86_400
MAX_FOLDERS = 3000
MAX_FILES = 50


@dataclass(frozen=True)
class FolderSaid:
    """`f` dans des constantes : un parcours qui échoue (`why`), qui avance, ou dont voici une
    tranche."""

    id: str
    why: str | None = None
    files: int = 0
    bytes: int = 0
    folders: int = 0
    # Ce que le NAS n'a pas pu lire, et si le parcours s'est arrêté avant la fin.
    unread: int = 0
    cut: bool = False
    seconds: int = 0
    # Le nombre de tranches, une fois le parcours fini ; et celle qu'il joint, s'il en joint une.
    of: int | None = None
    part: int | None = None
    rows: tuple[tuple, ...] = ()


class Busy(Exception):
    """Un parcours est déjà en cours sur ce NAS."""


def assembled(parts: dict[int, tuple[tuple, ...]], of: int) -> tuple[list, list] | None:
    """Les tranches remises ensemble : (dossiers, fichiers), ou None si elles ne se tiennent pas.
    Le premier dossier est la racine, chaque autre vient après son parent."""
    rows = [row for k in range(of) for row in parts[k]]
    folders = [r for r in rows if len(r) == 6]
    files = [r for r in rows if len(r) == 4]
    if rows != folders + files or not folders:
        return None
    if len(folders) > MAX_FOLDERS or len(files) > MAX_FILES or folders[0][0] != -1:
        return None
    if any(not 0 <= r[0] < i for i, r in enumerate(folders[1:], 1)):
        return None
    return folders, files


class FolderScans:
    """Dans la base des dépôts, sous son verrou."""

    def __init__(self, conn: sqlite3.Connection, lock: threading.Lock, clock: Callable[[], float]):
        self._conn = conn
        self._lock = lock
        self._clock = clock
        self._parts: dict[str, dict[int, tuple[tuple, ...]]] = {}
        # Le nombre de tranches annoncé par la première : il ne change plus.
        self._of: dict[str, int] = {}
        conn.executescript(SCHEMA)

    def ask(self, member_id: str, share: str, files: bool) -> str:
        """Une demande pour ce dossier partagé ; refusée tant qu'une autre est en cours."""
        scan = secrets.token_hex(8)
        with self._lock:
            current = self._current(member_id)
            if current is not None and current["state"] != "failed":
                raise Busy
            self._clear(member_id)
            self._conn.execute(
                "INSERT OR REPLACE INTO folder_scan (member_id, id, share, files, asked_at, state) "
                "VALUES (?, ?, ?, ?, ?, 'asked')",
                (member_id, scan, share, int(files), self._clock()),
            )
        return scan

    def stop(self, member_id: str) -> bool:
        """Plus rien n'est attendu : à ses prochaines constantes, le NAS s'entend dire d'arrêter."""
        with self._lock:
            return self._drop(member_id)

    def erase(self, member_id: str, share: str) -> bool:
        with self._lock:
            gone = self._conn.execute(
                "DELETE FROM folder_result WHERE member_id = ? AND share = ?", (member_id, share)
            )
        return gone.rowcount > 0

    def forget(self, member_id: str) -> None:
        """Le NAS quitte le hub, avec tout ce qui a été lu de lui."""
        with self._lock:
            self._drop(member_id)
            self._conn.execute("DELETE FROM folder_result WHERE member_id = ?", (member_id,))

    def state(self, member_id: str) -> dict[str, Any]:
        """Le parcours en cours ou échoué, et les résultats gardés, sans leurs dossiers."""
        with self._lock:
            self._expire(member_id)
            scan = self._current(member_id)
            results = self._conn.execute(
                "SELECT share, at, head FROM folder_result WHERE member_id = ? ORDER BY share",
                (member_id,),
            ).fetchall()
        return {
            "scan": scan,
            "results": [{"share": s, "at": at, **json.loads(head)} for s, at, head in results],
        }

    def result(self, member_id: str, share: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT at, head, body FROM folder_result WHERE member_id = ? AND share = ?",
                (member_id, share),
            ).fetchone()
        if row is None:
            return None
        body = json.loads(gzip.decompress(row[2]))
        return {"share": share, "at": row[0], **json.loads(row[1]), **body}

    def hear(self, member_id: str, said: FolderSaid | None) -> dict[str, Any] | None:
        """Des constantes viennent d'arriver : ce qu'il faut répondre au NAS (`f`), ou rien."""
        with self._lock:
            self._expire(member_id)
            scan = self._current(member_id)
            waited = scan is not None and scan["state"] == "asked"
            if said is None or (waited and said.id != scan["id"]):
                if waited:
                    return {"id": scan["id"], "share": scan["share"], "files": int(scan["files"])}
                if scan is not None and scan["state"] == "running":
                    self._fail(member_id, "interrupted")
                return None
            done = {"id": said.id, "ok": 1}
            if scan is None or scan["state"] == "failed" or said.id != scan["id"]:
                return done
            if said.why is not None:
                self._fail(member_id, said.why)
                return done
            head = {
                "files": said.files,
                "bytes": said.bytes,
                "folders": said.folders,
                "unread": said.unread,
                "cut": said.cut,
                "seconds": said.seconds,
            }
            parts = self._parts.setdefault(member_id, {})
            if said.of is not None:
                # Bornées en arrivant, pas à la fin : un NAS qui ment ne remplit pas la mémoire.
                held = sum(len(rows) for k, rows in parts.items() if k != said.part)
                if (
                    self._of.setdefault(member_id, said.of) != said.of
                    or held + len(said.rows) > MAX_FOLDERS + MAX_FILES
                ):
                    self._fail(member_id, "error")
                    return done
                if said.part is not None:
                    parts[said.part] = said.rows
            self._conn.execute(
                "UPDATE folder_scan SET state = 'running', told_at = ?, said = ? "
                "WHERE member_id = ?",
                (self._clock(), json.dumps({**head, "sending": said.of is not None}), member_id),
            )
            if said.of is None:
                return None
            missing = next((k for k in range(said.of) if k not in parts), None)
            if missing is not None:
                # Le NAS envoie les suivantes de lui-même ; il ne se fait redire que ce qu'il croit
                # avoir déjà envoyé.
                return {"id": said.id, "k": missing} if said.part is None else None
            got = assembled(parts, said.of)
            if got is None:
                self._fail(member_id, "error")
                return done
            body = {"rows": got[0], "biggest": got[1]}
            self._conn.execute(
                "INSERT OR REPLACE INTO folder_result (member_id, share, at, head, body) "
                "VALUES (?, ?, ?, ?, ?)",
                (
                    member_id,
                    scan["share"],
                    self._clock(),
                    json.dumps(head),
                    gzip.compress(json.dumps(body, separators=(",", ":")).encode()),
                ),
            )
            self._drop(member_id)
            return done

    # Sous le verrou. ---------------------------------------------------------------------------

    def _current(self, member_id: str) -> dict[str, Any] | None:
        row = self._conn.execute(
            "SELECT id, share, files, asked_at, state, why, told_at, said FROM folder_scan "
            "WHERE member_id = ?",
            (member_id,),
        ).fetchone()
        if row is None:
            return None
        return {
            "id": row[0],
            "share": row[1],
            "files": bool(row[2]),
            "asked_at": row[3],
            "state": row[4],
            "why": row[5],
            "told_at": row[6],
            "said": json.loads(row[7]) if row[7] else None,
        }

    def _expire(self, member_id: str) -> None:
        self._conn.execute(
            "UPDATE folder_scan SET state = 'failed', why = 'no_answer' "
            "WHERE member_id = ? AND state = 'asked' AND asked_at < ?",
            (member_id, self._clock() - ASK_FOR_S),
        )
        scan = self._current(member_id)
        if scan and scan["state"] == "running" and scan["asked_at"] < self._clock() - READ_FOR_S:
            self._fail(member_id, "interrupted")

    def _clear(self, member_id: str) -> None:
        self._parts.pop(member_id, None)
        self._of.pop(member_id, None)

    def _fail(self, member_id: str, why: str) -> None:
        self._clear(member_id)
        self._conn.execute(
            "UPDATE folder_scan SET state = 'failed', why = ? WHERE member_id = ?",
            (why, member_id),
        )

    def _drop(self, member_id: str) -> bool:
        self._clear(member_id)
        gone = self._conn.execute("DELETE FROM folder_scan WHERE member_id = ?", (member_id,))
        return gone.rowcount > 0
