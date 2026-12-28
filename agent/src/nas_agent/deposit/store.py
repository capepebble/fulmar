"""Les NAS qui déposent : jetons d'ajout, secrets, ordre des dépôts, dernier relevé.

Le hub ne garde que l'empreinte des jetons et des secrets : qui lit sa base ne peut ni ajouter
un NAS ni déposer à sa place. Le secret naît sur le NAS ; au premier dépôt, le jeton à usage
unique du texte collé l'associe au NAS prévu, puis ne sert plus. Un jeton en règle l'emporte
toujours : c'est lui qui dit, par le texte collé, quel NAS du parc est ce NAS-là.
"""

from __future__ import annotations

import gzip
import hashlib
import json
import logging
import re
import secrets
import sqlite3
import threading
import time
from collections.abc import Callable
from dataclasses import asdict
from pathlib import Path
from typing import Any

from nas_agent.db import transaction
from nas_agent.deposit.folders import FolderScans
from nas_agent.deposit.model import Read, Survey, Vitals
from nas_agent.releveur.reads import SLOW_CALLS

SCHEMA = """
CREATE TABLE IF NOT EXISTS member (
    id TEXT PRIMARY KEY,
    token_hash TEXT UNIQUE,
    secret_hash TEXT UNIQUE,
    issued_at REAL NOT NULL,
    enrolled_at REAL,
    revoked_at REAL,
    text TEXT,
    survey_boot TEXT, survey_seq INTEGER, survey_at REAL,
    vitals_boot TEXT, vitals_seq INTEGER, vitals_at REAL,
    refused_kind TEXT, refused_code INTEGER, refused_at REAL,
    rest_since REAL,
    allow_pending TEXT, keys_pending TEXT, text_pending TEXT,
    allow TEXT, keys TEXT, text_active TEXT,
    program_n INTEGER, program_r TEXT,
    upd TEXT, upd_refused TEXT, upd_at REAL,
    box TEXT,
    folders_pending INTEGER, folders INTEGER, rights TEXT
);
CREATE TABLE IF NOT EXISTS revoked_key (
    raw TEXT PRIMARY KEY,
    at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    body TEXT NOT NULL,
    asr TEXT NOT NULL,
    act TEXT NOT NULL,
    created REAL NOT NULL,
    na REAL NOT NULL,
    key TEXT
);
CREATE TABLE IF NOT EXISTS order_target (
    order_id TEXT NOT NULL,
    member_id TEXT NOT NULL,
    state TEXT NOT NULL,
    code INTEGER,
    detail TEXT,
    updated REAL NOT NULL,
    PRIMARY KEY (order_id, member_id)
);
CREATE TABLE IF NOT EXISTS survey (
    id TEXT PRIMARY KEY,
    received_at REAL NOT NULL,
    body BLOB NOT NULL
);
"""

log = logging.getLogger("nas_agent.deposit")

# Un jeton d'ajout vaut un jour : le texte se colle dans la foulée. Un jeton qui traîne (texte
# affiché et jamais collé, copie restée dans un courriel) ne permet pas, des semaines plus tard,
# de prendre la place d'un NAS (relecture de sécurité du 2026-12-07).
# « Revérifier maintenant » : une demande par NAS toutes les cinq minutes au plus.
AGAIN_EVERY_S = 300
TOKEN_TTL_S = 24 * 3600

# Plus fréquent que cela, un dépôt est refusé (429) : le releveur envoie toutes les 30 secondes
# et toutes les 10 minutes. Un relevé suit aussi un ordre exécuté, parfois quelques secondes après
# le précédent : à une minute d'écart, il était refusé, et la console gardait l'état d'avant
# l'ordre jusqu'à dix minutes (essai réel du 2026-12-24).
MIN_INTERVAL = {"survey": 10.0, "vitals": 10.0}

OK, REFUSED, REVOKED, STALE, TOO_SOON = 204, 401, 403, 409, 429


def _hash(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _args_of(body: str) -> dict[str, Any]:
    """Ce qu'un ordre demande à chaque NAS, relu dans l'ordre signé que le hub garde."""
    try:
        args = json.loads(body)["args"]
    except (ValueError, KeyError, TypeError):
        return {}
    return args if isinstance(args, dict) else {}


class DepositStore:
    def __init__(
        self,
        path: Path,
        *,
        clock: Callable[[], float] = time.time,
        transient: frozenset[str] | None = None,
    ):
        """`transient` : les appels (« api.method ») dont les réponses ne sont jamais écrites sur
        le disque. Par défaut, ceux qui portent des données personnelles (comptes, connexions,
        journaux et noms de fichiers) : ils servent aux contrôles, en mémoire, et manquent
        après un redémarrage du hub jusqu'au relevé suivant, dix minutes au plus (décision du
        2026-12-07, revue C1)."""
        if transient is None:
            from nas_agent.catalog.ops import build_catalog
            from nas_agent.releveur.reads import personal_calls

            transient = personal_calls(build_catalog())
        self._transient = transient
        path.parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self._conn.executescript(SCHEMA)
        # Une base plus ancienne : d'avant la veille des disques (2026-12-09), d'avant les écritures
        # par ordre signé (2026-12-12). Les colonnes s'ajoutent.
        columns = {row[1] for row in self._conn.execute("PRAGMA table_info(member)")}
        for column, kind in (
            ("rest_since", "REAL"),
            ("allow_pending", "TEXT"),
            ("keys_pending", "TEXT"),
            ("text_pending", "TEXT"),
            ("allow", "TEXT"),
            ("keys", "TEXT"),
            ("text_active", "TEXT"),
            # Les mises à jour signées (conception 2026-12-13-mise-a-jour-signee).
            ("program_n", "INTEGER"),
            ("program_r", "TEXT"),
            ("upd", "TEXT"),
            ("upd_refused", "TEXT"),
            ("upd_at", "REAL"),
            # Le dépôt par le relais (conception 2026-12-13-depot-par-le-relais).
            ("box", "TEXT"),
            # Le numéro de la marche du programme du NAS (revue du 2026-12-16) : un dépôt d'une
            # marche passée ne revient pas.
            ("epoch", "INTEGER"),
            # Lire le poids des dossiers (ligne `S` du texte), et les droits que le NAS dit
            # appliquer (conception 2026-12-23-pour-la-0.7.0).
            ("folders_pending", "INTEGER"),
            ("folders", "INTEGER"),
            ("rights", "TEXT"),
        ):
            if column not in columns:
                self._conn.execute(f"ALTER TABLE member ADD COLUMN {column} {kind}")
        # La clé qui a signé chaque ordre (revue de sécurité du 2026-12-12) : la retirer annule
        # ses ordres encore en attente.
        if "key" not in {row[1] for row in self._conn.execute("PRAGMA table_info(orders)")}:
            self._conn.execute("ALTER TABLE orders ADD COLUMN key TEXT")
        path.chmod(0o600)
        self._lock = threading.Lock()
        self._clock = clock
        # « Revérifier maintenant » (2026-12-21) : en mémoire seulement, la demande ne vit que le
        # temps d'un envoi de constantes (30 secondes) ; un redémarrage du hub la perd.
        self._again: dict[str, float] = {}
        self._again_asked: dict[str, float] = {}
        self._cache: dict[str, tuple[float, Survey]] = {}
        self.folders = FolderScans(self._conn, self._lock, clock)

    @property
    def transient(self) -> frozenset[str]:
        """Les appels (« api.method ») jamais écrits sur le disque : après un redémarrage, ils
        manquent jusqu'au relevé suivant."""
        return frozenset(self._transient)

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def issue(
        self,
        member_id: str,
        allow: str = "",
        keys: str = "",
        text_fp: str = "",
        folders: bool = False,
    ) -> str:
        """Un jeton à usage unique pour un nouveau texte de ce NAS. Le secret en place vaut
        jusqu'à ce que ce jeton serve : afficher un texte ne coupe pas le releveur en marche. Les
        actions permises, les clés (lignes `A` et `K`) et l'empreinte de ce texte attendent elles
        aussi que le jeton serve : c'est le texte réellement collé qui fait foi."""
        token = secrets.token_urlsafe(32)
        with self._lock, transaction(self._conn):
            self._conn.execute(
                "INSERT INTO member (id, token_hash, issued_at, allow_pending, keys_pending, "
                "text_pending, folders_pending) VALUES (?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT (id) DO UPDATE SET token_hash = excluded.token_hash, "
                "issued_at = excluded.issued_at, revoked_at = NULL, "
                "allow_pending = excluded.allow_pending, keys_pending = excluded.keys_pending, "
                "text_pending = excluded.text_pending, "
                "folders_pending = excluded.folders_pending, "
                # Un NAS retiré puis remis ne reprend pas son ancien secret sans le nouveau texte.
                "secret_hash = CASE WHEN member.revoked_at IS NULL THEN member.secret_hash END",
                (member_id, _hash(token), self._clock(), allow, keys, text_fp, int(folders)),
            )
        return token

    def authenticate(self, secret: str, token: str | None) -> tuple[str | None, int]:
        """(NAS, statut). Un jeton en règle (émis depuis moins d'un jour, jamais servi) lie ce
        secret au NAS pour lequel il a été émis, et ne sert plus ; sans lui, le secret connu,
        s'il n'est pas révoqué."""
        hashed = _hash(secret)
        replaced = None
        with self._lock, transaction(self._conn):
            known = self._conn.execute(
                "SELECT id, revoked_at FROM member WHERE secret_hash = ?", (hashed,)
            ).fetchone()
            invited = None
            if token:
                invited = self._conn.execute(
                    "SELECT id, secret_hash FROM member WHERE token_hash = ? "
                    "AND revoked_at IS NULL AND issued_at > ?",
                    (_hash(token), self._clock() - TOKEN_TTL_S),
                ).fetchone()
            if invited is None:
                if known is None:
                    return None, REFUSED
                return (None, REVOKED) if known[1] is not None else (known[0], OK)
            if known is None or known[0] != invited[0]:
                # Le secret quitte le NAS qui le portait (retiré du parc, ou ajouté deux fois),
                # et remplace celui du NAS du jeton (secret perdu, NAS réinstallé).
                replaced = invited[0] if invited[1] is not None else None
                self._conn.execute(
                    "UPDATE member SET secret_hash = NULL WHERE secret_hash = ?", (hashed,)
                )
                # Un nouveau secret : un NAS réinstallé, dont les numéros de marche repartent. Le
                # même secret (texte remplacé) garde le numéro connu : aucune fenêtre où un ancien
                # dépôt scellé avec ce secret reviendrait.
                self._conn.execute(
                    "UPDATE member SET secret_hash = ?, enrolled_at = ?, epoch = NULL WHERE id = ?",
                    (hashed, self._clock(), invited[0]),
                )
            # Le jeton sert : le texte qui le portait est collé, ses actions et ses clés valent, et
            # les droits changés depuis l'ancien texte ne valent plus.
            self._conn.execute(
                "UPDATE member SET token_hash = NULL, allow = allow_pending, keys = keys_pending, "
                "text_active = text_pending, folders = folders_pending, rights = NULL "
                "WHERE id = ?",
                (invited[0],),
            )
        if replaced is not None:
            # Voulu quand on recolle un texte sur un NAS réinstallé ; à regarder sinon.
            log.warning("Deposit secret replaced by a new enrollment: member=%s", replaced)
        return invited[0], OK

    def writer(self, member_id: str) -> tuple[frozenset[str], list] | None:
        """Les actions que ce NAS exécute aujourd'hui et ses clés, ou None s'il n'en exécute
        aucune : celles de son texte, tant qu'aucun ordre signé ne les a changées (conception
        2026-12-23-pour-la-0.7.0, section 7)."""
        from nas_agent.releveur.protocol import ACTS

        text = self.text_writer(member_id)
        said = self._said_rights(member_id)
        if text is None or said is None:
            return text
        allow = frozenset(said[0]) & frozenset(ACTS)
        return (allow, text[1]) if allow else None

    def _said_rights(self, member_id: str) -> tuple[list[str], dict[str, int]] | None:
        """Les droits que le NAS a dits à ses dernières constantes : (en vigueur, en attente)."""
        with self._lock:
            row = self._conn.execute(
                "SELECT rights FROM member WHERE id = ? AND revoked_at IS NULL", (member_id,)
            ).fetchone()
        if not row or not row[0]:
            return None
        said = json.loads(row[0])
        return said["s"], said["w"]

    def rights(self, member_id: str) -> tuple[frozenset[str], dict[str, int]]:
        """Tous les droits de ce NAS, lecture du poids des dossiers comprise : ceux qui valent, et
        ceux qui attendent, avec leur heure."""
        from nas_agent.releveur.protocol import FOLDERS

        said = self._said_rights(member_id)
        if said is not None:
            return frozenset(said[0]), said[1]
        writer = self.text_writer(member_id)
        with self._lock:
            row = self._conn.execute(
                "SELECT folders FROM member WHERE id = ? AND revoked_at IS NULL", (member_id,)
            ).fetchone()
        folders = {FOLDERS} if row and row[0] else set()
        return (writer[0] if writer else frozenset()) | folders, {}

    def text_writer(self, member_id: str) -> tuple[frozenset[str], list] | None:
        """Les actions permises et les clés admises du texte réellement collé sur ce NAS, ou
        None s'il est en lecture seule (conception 2026-12-11-ecritures-ordre-signe, section 5) :
        c'est lui qui dit quel programme ce NAS tourne, et qui accepte ses mises à jour."""
        from nas_agent.releveur.protocol import ACTS, parse_keys

        with self._lock:
            row = self._conn.execute(
                "SELECT allow, keys FROM member WHERE id = ? AND revoked_at IS NULL", (member_id,)
            ).fetchone()
        if not row or not row[0]:
            return None
        allow = frozenset(a for a in row[0].split(",") if a in ACTS)
        return (allow, parse_keys(row[1] or "")) if allow else None

    def actions_members(self) -> list[str]:
        """Les NAS dont le texte, collé ou en attente, permet une action : ceux qui demandent une
        place à la licence (conception 2026-12-12-actions-payantes, section 7)."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT id FROM member WHERE revoked_at IS NULL AND "
                "(COALESCE(allow, '') != '' OR COALESCE(allow_pending, '') != '') ORDER BY id"
            ).fetchall()
        return [r[0] for r in rows]

    def active_text(self, member_id: str) -> str | None:
        """L'empreinte du texte réellement collé sur ce NAS (celui dont le jeton a servi)."""
        with self._lock:
            row = self._conn.execute(
                "SELECT text_active FROM member WHERE id = ?", (member_id,)
            ).fetchone()
        return row[0] if row and row[0] else None

    def revoke_key(self, raw_b64url: str) -> None:
        """Une clé d'accès retirée de la console : le hub refuse aussitôt tout ordre qu'elle signe,
        avant même qu'on recolle les textes (conception, section 7)."""
        now = self._clock()
        with self._lock, transaction(self._conn):
            self._conn.execute(
                "INSERT OR IGNORE INTO revoked_key (raw, at) VALUES (?, ?)", (raw_b64url, now)
            )
            # Ses ordres encore en attente sont annulés : ils ne partiront pas (revue de sécurité
            # du 2026-12-12). Un ordre déjà parti est entre les mains du NAS.
            self._conn.execute(
                "UPDATE order_target SET state = 'refused', detail = 'revoked', updated = ? "
                "WHERE state = 'queued' AND order_id IN (SELECT id FROM orders WHERE key = ?)",
                (now, raw_b64url),
            )

    def is_revoked(self, raw: bytes) -> bool:
        from nas_agent.releveur.protocol import b64e

        with self._lock:
            row = self._conn.execute(
                "SELECT 1 FROM revoked_key WHERE raw = ?", (b64e(raw),)
            ).fetchone()
        return row is not None

    # Les ordres signés (conception 2026-12-11-ecritures-ordre-signe, section 7)

    def order_known(self, order_id: str) -> bool:
        with self._lock:
            row = self._conn.execute("SELECT 1 FROM orders WHERE id = ?", (order_id,)).fetchone()
        return row is not None

    def add_order(
        self,
        order_id: str,
        body: str,
        asr: str,
        act: str,
        na: float,
        targets: dict[str, tuple[str, str | None]],
        key: str | None = None,
    ) -> None:
        """Un ordre accepté par le hub, et pour chaque NAS visé son état (`queued` ou `refused`)
        et la raison d'un refus."""
        now = self._clock()
        with self._lock, transaction(self._conn):
            self._conn.execute(
                "INSERT INTO orders (id, body, asr, act, created, na, key) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (order_id, body, asr, act, now, na, key),
            )
            self._conn.executemany(
                "INSERT INTO order_target (order_id, member_id, state, detail, updated) "
                "VALUES (?, ?, ?, ?, ?)",
                [(order_id, m, state, detail, now) for m, (state, detail) in targets.items()],
            )

    def queued_for(self, member_id: str, now: float, limit: int = 8) -> list[tuple[str, str, str]]:
        """Les ordres en attente pour ce NAS, encore valables : (id, ordre, assertion)."""
        with self._lock:
            return self._queued(member_id, now, limit)

    def _queued(self, member_id: str, now: float, limit: int) -> list[tuple[str, str, str]]:
        rows = self._conn.execute(
            "SELECT o.id, o.body, o.asr FROM orders o JOIN order_target t "
            "ON t.order_id = o.id WHERE t.member_id = ? AND t.state = 'queued' "
            "AND o.na >= ? "
            "AND (o.key IS NULL OR o.key NOT IN (SELECT raw FROM revoked_key)) "
            "ORDER BY o.created LIMIT ?",
            (member_id, now, limit),
        ).fetchall()
        return [(r[0], r[1], r[2]) for r in rows]

    # Un ordre parti sans réponse du NAS au-delà de sa fin et d'un quart d'heure : sans suite.
    EXPIRE_AFTER_S = 900
    # Un ordre en cours sans nouvelle depuis un jour : plus long que toute action.
    RUNNING_FOR_S = 86400

    def _expire(self, now: float) -> None:
        with transaction(self._conn):
            # Jamais pris par le NAS : fini à son heure, écrite par ce hub à sa propre horloge.
            self._conn.execute(
                "UPDATE order_target SET state = 'expired', updated = ? WHERE state = 'queued' "
                "AND order_id IN (SELECT id FROM orders WHERE na < ?)",
                (now, now),
            )
            self._conn.execute(
                "UPDATE order_target SET state = 'expired', updated = ? WHERE state = 'sent' "
                "AND order_id IN (SELECT id FROM orders WHERE na + ? < ?)",
                (now, self.EXPIRE_AFTER_S, now),
            )
            self._conn.execute(
                "UPDATE order_target SET state = 'expired', updated = ? "
                "WHERE state = 'running' AND updated + ? < ?",
                (now, self.RUNNING_FOR_S, now),
            )

    def deliver(self, member_id: str, text: str, limit: int = 8) -> list[dict]:
        """Les ordres à joindre à la réponse d'un dépôt de ce NAS, passés à `sent` : seulement si
        le releveur qui dépose tourne le texte réellement collé (son empreinte), jamais à un
        releveur d'une autre version."""
        now = self._clock()
        if text != self.active_text(member_id):
            return []
        with self._lock:
            self._expire(now)
            rows = self._queued(member_id, now, limit)
            if rows:
                with transaction(self._conn):
                    self._conn.executemany(
                        "UPDATE order_target SET state = 'sent', updated = ? "
                        "WHERE order_id = ? AND member_id = ?",
                        [(now, r[0], member_id) for r in rows],
                    )
        return [{"order": body, "asr": json.loads(asr)} for _oid, body, asr in rows]

    def outcome(
        self, member_id: str, order_id: str, state: str, code: int | None, detail: str
    ) -> str | None:
        """L'issue qu'un NAS rend pour un ordre qui le visait ; l'action de l'ordre, ou None si
        cet ordre ne le visait pas (rien ne change alors)."""
        now = self._clock()
        with self._lock, transaction(self._conn):
            row = self._conn.execute(
                "SELECT o.act FROM orders o JOIN order_target t ON t.order_id = o.id "
                "WHERE o.id = ? AND t.member_id = ?",
                (order_id, member_id),
            ).fetchone()
            if row is None:
                return None
            self._conn.execute(
                "UPDATE order_target SET state = ?, code = ?, detail = ?, updated = ? "
                "WHERE order_id = ? AND member_id = ?",
                (state, code, detail or None, now, order_id, member_id),
            )
        return row[0]

    # Une échéance dépassée depuis plus d'un jour ne dit plus rien d'un SSH ouvert aujourd'hui.
    SSH_HOLD_KEPT_S = 86400

    def ssh_hold(self, member_id: str) -> tuple[float | None, float | None] | None:
        """SSH ouvert pour un temps (conception 2026-12-22-ouvrir-ssh, section 5) : l'heure à
        laquelle ce NAS le referme et celle où il l'a dit, d'après son dernier ordre qui compte ;
        (None, quand) : il l'a refermé ; None : Fulmar n'a rien ouvert.

        Un ordre parti compte déjà, pour la durée signée, sans heure dite : le relevé qui montre
        SSH ouvert peut arriver avant l'issue. Un ordre refusé, échoué ou prolongé ne compte pas :
        celui d'avant, ou d'après, le dit."""
        from nas_agent.releveur.protocol import OPEN_MINUTES, SKEW

        now = self._clock()
        with self._lock:
            rows = self._conn.execute(
                "SELECT o.act, o.body, t.state, t.detail, t.updated FROM orders o "
                "JOIN order_target t ON t.order_id = o.id WHERE t.member_id = ? "
                "AND o.act IN ('access.open', 'access.close') "
                "ORDER BY o.created DESC, o.rowid DESC LIMIT 20",
                (member_id,),
            ).fetchall()
        for act, body, state, detail, updated in rows:
            said: float | None = updated
            arg = json.loads(body)["args"].get(member_id)
            if act == "access.close":
                if arg == "ssh" and state == "done":
                    return None, updated
                continue
            if state in ("sent", "running"):
                closes, said = updated + arg[1] * 60, None
            elif state == "failed" and detail == "still_open":
                # Il a essayé à l'heure, DSM a refusé ; il réessaie chaque minute.
                closes = updated
            elif state == "done" and detail == "closed":
                return None, updated
            elif state == "done" and detail == "stopped":
                # Refermé en s'arrêtant, dit au démarrage suivant : ce qui a pu se passer entre
                # les deux, seul le relevé le dit.
                return None
            elif state == "done" and (
                m := re.match(r"open:([0-9]{1,11}):[0-9]{1,5}$", detail or "")
            ):
                closes = float(m.group(1))
                if closes > updated + max(OPEN_MINUTES) * 60 + SKEW:
                    continue
            else:
                continue
            return (closes, said) if closes > now - self.SSH_HOLD_KEPT_S else None
        return None

    # Le relevé et l'issue d'un ordre arrivent par deux dépôts : un relevé reçu juste après une
    # ouverture peut encore dire SSH fermé (et l'inverse). Le suivant, demandé aussitôt, tranche.
    SSH_SAID_MARGIN_S = 90

    def _forget_ssh_hold(self, member_id: str, survey: Survey) -> None:
        """SSH fermé à un relevé bien postérieur à l'ouverture : l'heure annoncée ne vaut plus,
        même si le NAS n'a pas pu le dire (texte recollé sans actions). Un SSH rouvert ensuite
        l'est par quelqu'un, dans DSM."""
        shut = any(
            r.api == "SYNO.Core.Terminal"
            and r.method == "get"
            and r.ok
            and isinstance(r.data, dict)
            and r.data.get("enable_ssh") is False
            for r in survey.reads
        )
        hold = self.ssh_hold(member_id) if shut else None
        now = self._clock()
        if hold is None or None in hold or hold[1] > now - self.SSH_SAID_MARGIN_S:
            return
        with self._lock, transaction(self._conn):
            self._conn.execute(
                "UPDATE order_target SET detail = 'closed', updated = ? "
                "WHERE member_id = ? AND state = 'done' AND detail LIKE 'open:%'",
                (now, member_id),
            )

    def orders_done(self, member_id: str, start: float, end: float) -> dict[str, int]:
        """Ce que ce NAS a mené à bien entre deux dates, compté par action."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT o.act, COUNT(*) FROM order_target t JOIN orders o ON o.id = t.order_id "
                "WHERE t.member_id = ? AND t.state = 'done' AND t.updated >= ? AND t.updated < ? "
                "GROUP BY o.act",
                (member_id, start, end),
            ).fetchall()
        return {act: n for act, n in rows}

    def recent_orders(self, limit: int = 50) -> list[dict]:
        with self._lock:
            self._expire(self._clock())
            orders = self._conn.execute(
                "SELECT id, act, created, na, body FROM orders ORDER BY created DESC LIMIT ?",
                (limit,),
            ).fetchall()
            targets = self._conn.execute(
                "SELECT order_id, member_id, state, code, detail, updated FROM order_target "
                "WHERE order_id IN (SELECT id FROM orders ORDER BY created DESC LIMIT ?) "
                "ORDER BY member_id",
                (limit,),
            ).fetchall()
        args = {o[0]: _args_of(o[4]) for o in orders}
        by_order: dict[str, list[dict]] = {}
        for t in targets:
            by_order.setdefault(t[0], []).append(
                {
                    "nas": t[1],
                    "state": t[2],
                    "code": t[3],
                    "detail": t[4],
                    # Ce qu'on demandait à ce NAS, et quand il a rendu son issue.
                    "args": args[t[0]].get(t[1]),
                    "updated": t[5],
                }
            )
        return [
            {
                "id": o[0],
                "act": o[1],
                "created": o[2],
                "na": o[3],
                "targets": by_order.get(o[0], []),
            }
            for o in orders
        ]

    # Un échec plus vieux ne dit plus rien des paquets d'aujourd'hui.
    FAILED_KEPT_S = 90 * 86400

    def failed_packages(self, member_id: str) -> frozenset[str]:
        """Les paquets dont la mise à jour a échoué au dernier ordre qui parle d'eux."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT o.body, t.state, t.detail FROM orders o JOIN order_target t "
                "ON t.order_id = o.id WHERE t.member_id = ? AND o.act = 'packages.update' "
                "AND t.state IN ('done', 'failed') AND o.created > ? ORDER BY o.created DESC",
                (member_id, self._clock() - self.FAILED_KEPT_S),
            ).fetchall()
        said: dict[str, bool] = {}
        for body, state, detail in rows:
            asked = _args_of(body).get(member_id)
            culprit = (detail or "").partition(":")[2] if state == "failed" else None
            for pid, _version in asked if isinstance(asked, list) else ():
                said.setdefault(pid, pid == culprit)
                if pid == culprit:
                    # La suite n'a pas été essayée : cet ordre n'en dit rien.
                    break
        return frozenset(pid for pid, failed in said.items() if failed)

    def revoke(self, member_id: str) -> None:
        with self._lock, transaction(self._conn):
            self._conn.execute(
                "UPDATE member SET revoked_at = ?, token_hash = NULL WHERE id = ?",
                (self._clock(), member_id),
            )
            self._conn.execute("DELETE FROM survey WHERE id = ?", (member_id,))
        self.folders.forget(member_id)
        self._cache.pop(member_id, None)

    def ready(self, member_id: str, kind: str, received: float | None = None) -> int:
        """Avant de lire le corps : un dépôt trop rapproché est refusé sans rien décoder.
        `received` : l'heure où le relais l'a reçu, si elle est plus ancienne."""
        now = self._clock() if received is None else received
        with self._lock:
            row = self._conn.execute(
                f"SELECT {kind}_at FROM member WHERE id = ?",  # noqa: S608 - deux noms fixes
                (member_id,),
            ).fetchone()
        at = row[0] if row else None
        return TOO_SOON if at is not None and now - at < MIN_INTERVAL[kind] else OK

    def accept(
        self, member_id: str, deposit: Survey | Vitals, received: float | None = None
    ) -> int:
        """Garde un dépôt. `received` : l'heure où le relais l'a reçu (sinon, maintenant)."""
        kind = "survey" if isinstance(deposit, Survey) else "vitals"
        now = self._clock() if received is None else received
        with self._lock, transaction(self._conn):
            boot, seq, at, epoch, revoked = self._conn.execute(
                f"SELECT {kind}_boot, {kind}_seq, {kind}_at, epoch, revoked_at "  # noqa: S608
                "FROM member WHERE id = ?",
                (member_id,),
            ).fetchone()
            # Retiré du parc pendant que son dépôt arrivait (corps lent, relève du relais) : rien
            # de lui ne revient (revue de sécurité automatique du 2026-12-24).
            if revoked is not None:
                return REVOKED
            # Une marche passée du programme ne revient pas : le NAS numérote ses marches, et ce
            # numéro est dans le dépôt, que seul le NAS écrit (scellé, par le relais). Qui garde
            # d'anciens dépôts ne peut ni les rejouer après un redémarrage, ni faire passer un
            # ancien démarrage pour le nouveau. Un programme d'avant n'en porte pas : il garde
            # les règles d'avant tant que le hub ne connaît aucun numéro pour ce NAS ; ensuite, un
            # dépôt sans numéro est un rejeu ou un retour en arrière, et un programme ne redevient
            # jamais plus ancien (seul un nouveau secret, un NAS réinstallé, fait repartir le
            # numéro).
            if epoch is not None and (deposit.epoch is None or deposit.epoch < epoch):
                return STALE
            # L'ordre suit le compteur du releveur, pas l'horloge du NAS, qui peut sauter.
            if boot == deposit.boot and seq is not None and deposit.seq <= seq:
                return STALE
            if at is not None and now - at < MIN_INTERVAL[kind]:
                return TOO_SOON
            if deposit.epoch is not None and (epoch is None or deposit.epoch > epoch):
                self._conn.execute(
                    "UPDATE member SET epoch = ? WHERE id = ?", (deposit.epoch, member_id)
                )
            self._conn.execute(
                f"UPDATE member SET {kind}_boot = ?, {kind}_seq = ?, {kind}_at = ?, text = ? "  # noqa: S608
                "WHERE id = ?",
                (deposit.boot, deposit.seq, now, deposit.text, member_id),
            )
            self._conn.execute(
                "UPDATE member SET refused_kind = NULL, refused_code = NULL, refused_at = NULL "
                "WHERE id = ? AND refused_kind = ?",
                (member_id, kind),
            )
            # Le programme en marche ; une mise à jour refusée par le NAS n'est plus proposée.
            if deposit.program is not None:
                self._conn.execute(
                    "UPDATE member SET program_n = ?, program_r = ? WHERE id = ?",
                    (deposit.program[0], deposit.program[1], member_id),
                )
            # Un dépôt sans constantes ne fait qu'annoncer un NAS qui démarre : ses droits suivent,
            # avec les premières ; d'ici là, ceux qu'il a dits restent.
            if isinstance(deposit, Vitals) and (deposit.rights or deposit.samples):
                said = deposit.rights
                self._conn.execute(
                    "UPDATE member SET rights = ? WHERE id = ?",
                    (json.dumps({"s": said[0], "w": said[1]}) if said else None, member_id),
                )
            refusal = deposit.update_refusal if isinstance(deposit, Vitals) else None
            if refusal is not None:
                self._conn.execute(
                    "UPDATE member SET upd_refused = ? WHERE id = ? AND upd IS NOT NULL "
                    "AND json_extract(upd, '$.u.r') = ?",
                    (refusal[2], member_id, refusal[1]),
                )
            # Disques au repos : l'heure du début, gardée tant que dure le repos ; un relevé ou
            # des constantes sans repos l'effacent.
            resting = isinstance(deposit, Vitals) and deposit.rest
            self._conn.execute(
                "UPDATE member SET rest_since = CASE WHEN ? THEN COALESCE(rest_since, ?) END "
                "WHERE id = ?",
                (resting, now, member_id),
            )
            if isinstance(deposit, Survey):
                merged = self._with_slow_reads(member_id, deposit)
                body = gzip.compress(
                    json.dumps(
                        {
                            "boot": merged.boot,
                            "seq": merged.seq,
                            "text": merged.text,
                            "reads": [
                                asdict(r)
                                for r in merged.reads
                                if f"{r.api}.{r.method}" not in self._transient
                            ],
                        }
                    ).encode()
                )
                self._conn.execute(
                    "INSERT INTO survey (id, received_at, body) VALUES (?, ?, ?) "
                    "ON CONFLICT (id) DO UPDATE SET received_at = excluded.received_at, "
                    "body = excluded.body",
                    (member_id, now, body),
                )
                self._cache[member_id] = (now, merged)
        if isinstance(deposit, Survey):
            self._forget_ssh_hold(member_id, deposit)
        return OK

    def set_box(self, member_id: str, box: str) -> None:
        """La boîte du relais par laquelle ce NAS dépose."""
        with self._lock:
            self._conn.execute("UPDATE member SET box = ? WHERE id = ?", (box, member_id))

    def box_of(self, member_id: str) -> str | None:
        with self._lock:
            row = self._conn.execute("SELECT box FROM member WHERE id = ?", (member_id,)).fetchone()
        return row[0] if row else None

    def has_boxes(self) -> bool:
        with self._lock:
            row = self._conn.execute(
                "SELECT 1 FROM member WHERE box IS NOT NULL AND revoked_at IS NULL LIMIT 1"
            ).fetchone()
        return row is not None

    def offer_update(self, member_id: str, offer: dict) -> None:
        """La mise à jour proposée à ce NAS : `{"u": {n, r, k, s}, "m": …}`, et `ua`, l'ordre
        signé d'une clé d'accès, pour un texte qui en a. Remplace une offre précédente."""
        with self._lock:
            self._conn.execute(
                "UPDATE member SET upd = ?, upd_refused = NULL, upd_at = ? WHERE id = ?",
                (json.dumps(offer, separators=(",", ":")), self._clock(), member_id),
            )

    def ask_again(self, member_id: str) -> int:
        """Demande un relevé complet à ce NAS, joint à la réponse à ses prochaines constantes.
        0 : demandé ; sinon les secondes à attendre (une demande toutes les cinq minutes)."""
        now = self._clock()
        wait = AGAIN_EVERY_S - (now - self._again_asked.get(member_id, -AGAIN_EVERY_S))
        if wait > 0:
            return int(wait + 0.999)
        with self._lock:
            self._again_asked[member_id] = now
            self._again[member_id] = now
        return 0

    def again_pending(self, member_id: str) -> bool:
        return member_id in self._again

    def take_again(self, member_id: str) -> bool:
        """La demande en attente, retirée : vrai s'il y en avait une."""
        with self._lock:
            return self._again.pop(member_id, None) is not None

    def update_for(self, member_id: str) -> dict | None:
        """L'offre à joindre à la réponse d'un dépôt : tant que le NAS ne tourne pas ce programme
        et ne l'a pas refusée."""
        with self._lock:
            row = self._conn.execute(
                "SELECT upd, upd_refused, program_r FROM member WHERE id = ?", (member_id,)
            ).fetchone()
        if row is None or row[0] is None or row[1] is not None:
            return None
        offer = json.loads(row[0])
        return None if offer["u"]["r"] == row[2] else offer

    def program_state(self, member_id: str) -> dict:
        """Le programme en marche, l'offre en cours et son refus éventuel, pour la console."""
        with self._lock:
            row = self._conn.execute(
                "SELECT program_n, program_r, upd, upd_refused, upd_at FROM member WHERE id = ?",
                (member_id,),
            ).fetchone()
        if row is None:
            return {"running": None, "offer": None, "refused": None, "at": None}
        running = {"n": row[0], "r": row[1]} if row[1] else None
        offer = json.loads(row[2])["u"] if row[2] else None
        return {"running": running, "offer": offer, "refused": row[3], "at": row[4]}

    def _with_slow_reads(self, member_id: str, survey: Survey) -> Survey:
        """Les lectures lentes (toutes les 6 heures) du relevé précédent restent, tant qu'un
        relevé n'en apporte pas de nouvelles. Un appel lent se remplace en entier (un disque
        retiré disparaît) : rien ne s'accumule d'un dépôt à l'autre, au plus `MAX_PER_CALL`
        entrées par appel lent reportées."""
        previous = self._load(member_id)
        if previous is None:
            return survey
        fresh = {f"{r.api}.{r.method}" for r in survey.reads}
        kept = tuple(
            r
            for r in previous[1].reads
            if f"{r.api}.{r.method}" in SLOW_CALLS and f"{r.api}.{r.method}" not in fresh
        )
        return Survey(survey.boot, survey.seq, survey.text, survey.reads + kept)

    def _load(self, member_id: str) -> tuple[float, Survey] | None:
        if member_id in self._cache:
            return self._cache[member_id]
        row = self._conn.execute(
            "SELECT received_at, body FROM survey WHERE id = ?", (member_id,)
        ).fetchone()
        if row is None:
            return None
        raw = json.loads(gzip.decompress(row[1]))
        survey = Survey(
            raw["boot"], raw["seq"], raw["text"], tuple(Read(**r) for r in raw["reads"])
        )
        self._cache[member_id] = (row[0], survey)
        return self._cache[member_id]

    def latest_survey(self, member_id: str) -> tuple[float, Survey] | None:
        """(reçu à, relevé) : le dernier relevé de ce NAS, lectures lentes comprises."""
        with self._lock:
            return self._load(member_id)

    def refuse(self, member_id: str, kind: str, code: int) -> None:
        """Garde le dernier dépôt refusé pour sa forme ou sa taille : sans cette trace, un NAS
        dont le relevé ne passe pas ressemble à un NAS éteint."""
        with self._lock, transaction(self._conn):
            self._conn.execute(
                "UPDATE member SET refused_kind = ?, refused_code = ?, refused_at = ? WHERE id = ?",
                (kind, code, self._clock(), member_id),
            )

    def last_refusal(self, member_id: str) -> tuple[str, int, float] | None:
        """(sorte, code, heure) du dernier dépôt refusé, tant qu'aucun de cette sorte n'est
        passé depuis."""
        with self._lock:
            row = self._conn.execute(
                "SELECT refused_kind, refused_code, refused_at FROM member WHERE id = ?",
                (member_id,),
            ).fetchone()
        return (row[0], row[1], row[2]) if row and row[0] else None

    def pending_since(self, member_id: str) -> float | None:
        """L'heure où un texte a été préparé pour ce NAS sans qu'il se soit encore présenté avec
        lui (jeton pas encore servi, encore valable) ; rien sinon."""
        with self._lock:
            row = self._conn.execute(
                "SELECT issued_at FROM member WHERE id = ? AND token_hash IS NOT NULL "
                "AND revoked_at IS NULL AND issued_at > ?",
                (member_id, self._clock() - TOKEN_TTL_S),
            ).fetchone()
        return row[0] if row else None

    def seen(self, member_id: str) -> float | None:
        """Heure du dernier dépôt accepté de ce NAS, relevé ou constantes."""
        with self._lock:
            row = self._conn.execute(
                "SELECT survey_at, vitals_at FROM member WHERE id = ?", (member_id,)
            ).fetchone()
        times = [t for t in (row or ()) if t is not None]
        return max(times) if times else None

    def rest_since(self, member_id: str) -> float | None:
        """Depuis quand les disques de ce NAS sont au repos, son relevé complet en attente ;
        None s'il ne l'est pas (conception du 2026-12-09)."""
        with self._lock:
            row = self._conn.execute(
                "SELECT rest_since FROM member WHERE id = ?", (member_id,)
            ).fetchone()
        return row[0] if row else None

    def text_of(self, member_id: str) -> str | None:
        """Empreinte du texte qui tourne sur ce NAS, d'après son dernier dépôt."""
        with self._lock:
            row = self._conn.execute(
                "SELECT text FROM member WHERE id = ?", (member_id,)
            ).fetchone()
        return row[0] if row else None
