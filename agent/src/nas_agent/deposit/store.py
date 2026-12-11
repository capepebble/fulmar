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
import secrets
import sqlite3
import threading
import time
from collections.abc import Callable
from dataclasses import asdict
from pathlib import Path

from nas_agent.db import transaction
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
    rest_since REAL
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
TOKEN_TTL_S = 24 * 3600

# Plus fréquent que cela, un dépôt est refusé (429) : le releveur envoie toutes les 30 secondes
# et toutes les 10 minutes.
MIN_INTERVAL = {"survey": 60.0, "vitals": 10.0}

OK, REFUSED, REVOKED, STALE, TOO_SOON = 204, 401, 403, 409, 429


def _hash(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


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
        # Une base d'avant la veille des disques (2026-12-09) : la colonne s'ajoute.
        columns = {row[1] for row in self._conn.execute("PRAGMA table_info(member)")}
        if "rest_since" not in columns:
            self._conn.execute("ALTER TABLE member ADD COLUMN rest_since REAL")
        path.chmod(0o600)
        self._lock = threading.Lock()
        self._clock = clock
        self._cache: dict[str, tuple[float, Survey]] = {}

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def issue(self, member_id: str) -> str:
        """Un jeton à usage unique pour un nouveau texte de ce NAS. Le secret en place vaut
        jusqu'à ce que ce jeton serve : afficher un texte ne coupe pas le releveur en marche."""
        token = secrets.token_urlsafe(32)
        with self._lock, transaction(self._conn):
            self._conn.execute(
                "INSERT INTO member (id, token_hash, issued_at) VALUES (?, ?, ?) "
                "ON CONFLICT (id) DO UPDATE SET token_hash = excluded.token_hash, "
                "issued_at = excluded.issued_at, revoked_at = NULL, "
                # Un NAS retiré puis remis ne reprend pas son ancien secret sans le nouveau texte.
                "secret_hash = CASE WHEN member.revoked_at IS NULL THEN member.secret_hash END",
                (member_id, _hash(token), self._clock()),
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
                self._conn.execute(
                    "UPDATE member SET secret_hash = ?, enrolled_at = ? WHERE id = ?",
                    (hashed, self._clock(), invited[0]),
                )
            self._conn.execute("UPDATE member SET token_hash = NULL WHERE id = ?", (invited[0],))
        if replaced is not None:
            # Voulu quand on recolle un texte sur un NAS réinstallé ; à regarder sinon.
            log.warning("Deposit secret replaced by a new enrollment: member=%s", replaced)
        return invited[0], OK

    def revoke(self, member_id: str) -> None:
        with self._lock, transaction(self._conn):
            self._conn.execute(
                "UPDATE member SET revoked_at = ?, token_hash = NULL WHERE id = ?",
                (self._clock(), member_id),
            )
            self._conn.execute("DELETE FROM survey WHERE id = ?", (member_id,))
        self._cache.pop(member_id, None)

    def ready(self, member_id: str, kind: str) -> int:
        """Avant de lire le corps : un dépôt trop rapproché est refusé sans rien décoder."""
        with self._lock:
            row = self._conn.execute(
                f"SELECT {kind}_at FROM member WHERE id = ?",  # noqa: S608 - deux noms fixes
                (member_id,),
            ).fetchone()
        at = row[0] if row else None
        return TOO_SOON if at is not None and self._clock() - at < MIN_INTERVAL[kind] else OK

    def accept(self, member_id: str, deposit: Survey | Vitals) -> int:
        kind = "survey" if isinstance(deposit, Survey) else "vitals"
        now = self._clock()
        with self._lock, transaction(self._conn):
            boot, seq, at = self._conn.execute(
                f"SELECT {kind}_boot, {kind}_seq, {kind}_at FROM member WHERE id = ?",  # noqa: S608
                (member_id,),
            ).fetchone()
            # L'ordre suit le compteur du releveur, pas l'horloge du NAS, qui peut sauter.
            if boot == deposit.boot and seq is not None and deposit.seq <= seq:
                return STALE
            if at is not None and now - at < MIN_INTERVAL[kind]:
                return TOO_SOON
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
        return OK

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
