"""La licence des actions d'un hub (conception 2026-12-12-actions-payantes, section 7).

Voir est gratuit, agir est payant : un hub ne sert un programme des actions et ne joint un jeton
aux ordres qu'avec une licence, obtenue d'un compte Perso ou Pro. Ce module garde la clé de
licence (mode 600), le dernier jeton du jour délivré par le relais de Cape Pebble, et les
programmes des actions que la clé de publication a signés.

Le hub ne contrôle rien de plus que l'interface : c'est le programme des actions, sur chaque NAS,
qui vérifie le jeton. Un relais hostile ne peut ni faire servir un programme non signé, ni faire
écrire hors du dossier de la licence ; ses réponses sont lues comme celles d'un inconnu.

Ce qui part chez Cape Pebble : le courriel du compte (pour le code), le nom donné au hub, la clé,
et les numéros tirés au hasard des NAS admis aux actions. Rien d'autre.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import json
import logging
import re
import secrets
import shutil
import time
from collections.abc import Awaitable, Callable, Iterable, Mapping
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from nas_agent import __version__
from nas_agent.relay.client import RelayError, aiohttp_transport
from nas_agent.releveur.signing import (
    release_keys,
    verify_program,
    verify_update,
    version_number,
)
from nas_agent.setup import write_private

log = logging.getLogger(__name__)

Transport = Callable[[str, str, Mapping[str, str], Any], Awaitable[tuple[int, Any]]]

MEMBER = re.compile(r"^[0-9a-f]{8}$")
SHA = re.compile(r"^[0-9a-f]{64}$")
_B64 = re.compile(r"^[A-Za-z0-9_-]+$")
_KEY = re.compile(r"^[A-Za-z0-9_-]{43}$")
_LIC = re.compile(r"^[0-9a-f]{16}$")
_TICKET = re.compile(r"^[A-Za-z0-9_-]{22}$")
_VERSION = re.compile(r"^[0-9]+\.[0-9]+\.[0-9]+$")
_EMAIL = re.compile(r"^[^@\s]{1,64}@[^@\s]{1,255}$")
_CODE = re.compile(r"^[0-9]{8}$")
PLANS = ("perso", "pro")
MAX_MEMBERS = 1000
# Le relais garde un dépôt un jour au plus.
DROP_KEPT_S = 86400
MAX_PROGRAM = 2 * 1024 * 1024
MAX_LABEL = 60


class LicenceError(Exception):
    """Un refus à montrer : un code stable, un statut HTTP, une phrase en anglais."""

    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.code = code


def _b64d(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _token_members(wrapper: Mapping[str, Any]) -> list[str] | None:
    """Les NAS que nomme un jeton, lus sans vérifier sa signature (le NAS la vérifie)."""
    try:
        body = json.loads(_b64d(wrapper["t"]))
        members = body["m"]
    except (KeyError, TypeError, ValueError, binascii.Error):
        return None
    if not isinstance(members, list) or not all(
        isinstance(m, str) and MEMBER.match(m) for m in members
    ):
        return None
    return members


def _valid_wrapper(value: Any) -> bool:
    return (
        isinstance(value, dict)
        and set(value) == {"t", "s", "k"}
        and all(isinstance(v, str) and _B64.match(v) and len(v) <= 32768 for v in value.values())
        and re.match(r"^L[0-9]$", value["k"]) is not None
    )


def _newer(latest: Any) -> bool:
    """Vrai si `latest` est une version publiée plus récente que celle de ce hub."""
    if not isinstance(latest, str) or not _VERSION.match(latest):
        return False
    try:
        return version_number(latest) > version_number(__version__)
    except ValueError:
        return False


class Licence:
    def __init__(
        self,
        data_dir: Path,
        url: str,
        *,
        transport: Transport = aiohttp_transport,
        clock: Callable[[], float] = time.time,
        keys: Mapping[str, str] | None = None,
    ):
        self.dir = data_dir / "licence"
        self.url = url.rstrip("/")
        self.transport = transport
        self.clock = clock
        self.keys = dict(keys) if keys is not None else release_keys()
        self._claim: tuple[str, str] | None = None
        self._error: str | None = None
        self._checked: float | None = None

    # Ce qui est gardé

    def _read(self, name: str) -> dict[str, Any] | None:
        try:
            value = json.loads((self.dir / name).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        return value if isinstance(value, dict) else None

    def _write(self, name: str, value: Mapping[str, Any]) -> None:
        self.dir.mkdir(mode=0o700, parents=True, exist_ok=True)
        write_private(self.dir / name, json.dumps(value) + "\n")

    def _key(self) -> dict[str, Any] | None:
        return self._read("key.json")

    def _token(self) -> dict[str, Any] | None:
        stored = self._read("token.json")
        if stored is None or not isinstance(stored.get("until"), int):
            return None
        return stored if stored["until"] > self.clock() else None

    def token_for_answer(self) -> dict[str, str] | None:
        """Le jeton à joindre aux ordres, s'il vaut encore."""
        stored = self._token()
        return stored["token"] if stored and self._key() else None

    def granted(self) -> frozenset[str]:
        """Les NAS que le jeton en cours admet aux actions."""
        stored = self._token()
        if not stored or not self._key():
            return frozenset()
        return frozenset(_token_members(stored["token"]) or ())

    def program(self, sha: str) -> bytes | None:
        """Un programme des actions gardé, vérifié de nouveau à chaque lecture."""
        if not SHA.match(sha):
            return None
        meta = self._read(f"programs/{sha}.json")
        try:
            body = (self.dir / "programs" / f"{sha}.py").read_bytes()
        except OSError:
            return None
        if meta is None or hashlib.sha256(body).hexdigest() != sha:
            return None
        if not verify_program(body, meta.get("sig", ""), meta.get("key", ""), self.keys):
            return None
        return body

    def update_signature(self, sha: str) -> dict[str, Any] | None:
        """La signature de mise à jour d'un programme des actions gardé : `{version, n, k, s}`,
        vérifiée de nouveau ; rien si le relais ne l'a pas donnée."""
        meta = self._read(f"programs/{sha}.json") if SHA.match(sha) else None
        if not meta or not isinstance(meta.get("us"), str) or self.program(sha) is None:
            return None
        number = version_number(meta["version"])
        if not verify_update(number, sha, meta["us"], meta.get("key", ""), self.keys):
            return None
        return {"version": meta["version"], "n": number, "k": meta["key"], "s": meta["us"]}

    def signed_programs(self) -> list[str]:
        """Les programmes des actions gardés dont la signature de mise à jour se vérifie."""
        shelf = self.dir / "programs"
        names = (
            [p.stem for p in shelf.glob("*.json") if SHA.match(p.stem)] if shelf.is_dir() else []
        )
        return [sha for sha in names if self.update_signature(sha) is not None]

    def current_program(self) -> dict[str, str] | None:
        """La version en vigueur du programme des actions : `{"version", "r"}`."""
        current = self._read("programs/current.json")
        if not current or not self._key() or self.program(str(current.get("r", ""))) is None:
            return None
        return {"version": current["version"], "r": current["r"]}

    def status(self) -> dict[str, Any]:
        key = self._key()
        stored = self._read("token.json") if key else None
        until = stored.get("until") if stored else None
        return {
            "active": key is not None,
            "label": key.get("label") if key else None,
            "plan": (stored or key or {}).get("plan") if key else None,
            "nas_limit": (stored or key or {}).get("nas_limit") if key else None,
            "granted": sorted(self.granted()),
            "waiting": list(stored.get("waiting", [])) if stored else [],
            "until": datetime.fromtimestamp(until, UTC).isoformat(timespec="seconds")
            if isinstance(until, int)
            else None,
            "valid": self.token_for_answer() is not None,
            "program": self.current_program(),
            "checked_at": datetime.fromtimestamp(self._checked, UTC).isoformat(timespec="seconds")
            if self._checked
            else None,
            "error": self._error,
            # La version de ce hub, la dernière publiée (dite par le relais avec le jeton du
            # jour), et s'il y a plus récent.
            "version": __version__,
            "latest": stored.get("latest") if stored else None,
            "newer": _newer(stored.get("latest") if stored else None),
        }

    # Le relais

    async def _call(self, method: str, path: str, body: Any = None, key: str | None = None):
        headers = {"authorization": f"Bearer {key}"} if key else {}
        try:
            return await self.transport(method, self.url + path, headers, body)
        except RelayError as err:
            raise LicenceError(502, "bad_response", "The licence service answered badly.") from err
        except Exception as err:
            raise LicenceError(
                503, "unavailable", "The licence service cannot be reached."
            ) from err

    @staticmethod
    def _refused(status: int, answer: Any) -> LicenceError:
        code = answer.get("code") if isinstance(answer, dict) else None
        if not isinstance(code, str) or not re.match(r"^[a-z_]{1,40}$", code):
            code = "unavailable" if status >= 500 else "refused"
        return LicenceError(
            status if 400 <= status < 600 else 502, code, f"Licence service: {code}."
        )

    # Le dépôt par le relais (conception 2026-12-13-depot-par-le-relais) : avec la clé de licence.

    def relay_address(self) -> str:
        """L'adresse du relais telle qu'un NAS la joint (`hôte:port`), pour la ligne `H`."""
        from urllib.parse import urlparse

        parsed = urlparse(self.url)
        return f"{parsed.hostname}:{parsed.port or 443}"

    async def _keyed(self, method: str, path: str, body: Any = None) -> tuple[int, Any]:
        key = self._key()
        if key is None:
            raise LicenceError(402, "licence_required", "This hub has no Personal or Pro licence.")
        return await self._call(method, path, body, key=key["key"])

    def serial(self) -> str | None:
        """Le numéro de la licence de ce hub, autre à chaque liaison ; None sans licence."""
        key = self._key()
        return str(key.get("lic")) if key is not None else None

    async def phone_ticket(self) -> str:
        """Un billet à usage unique, bon dix minutes : le téléphone qui le lit dans le QR code du
        hub est rattaché au compte de cette licence, sans courriel à taper."""
        status, answer = await self._keyed("POST", "/v1/licence/ticket", {})
        ticket = answer.get("ticket") if isinstance(answer, dict) else None
        if status != 201 or not isinstance(ticket, str) or not _TICKET.match(ticket):
            raise self._refused(status, answer)
        return ticket

    async def tell_phones(self, phones: list[str], removed: list[str], *, closed: bool) -> bool:
        """Dit au relais quels téléphones ce hub a, et ceux qu'il a retirés : tout autre entré dans
        le compte par ses billets en sort. `closed` : le code est refermé, son billet tombe. Rend
        True quand il faudra le redire : un téléphone vient d'entrer, que ce hub n'a pas encore."""
        body = {"phones": phones, "removed": removed, "closed": closed}
        status, answer = await self._keyed("PUT", "/v1/licence/phones", body)
        if status == 404:
            # Un relais d'avant les billets n'a fait entrer personne.
            return False
        if status != 200 or not isinstance(answer, dict):
            raise self._refused(status, answer)
        return bool(answer.get("recent"))

    async def drop_box(self) -> str:
        status, answer = await self._keyed("POST", "/v1/drop/boxes", {})
        box = answer.get("box") if isinstance(answer, dict) else None
        if status != 201 or not isinstance(box, str) or not re.match(r"^[0-9a-f]{32}$", box):
            raise self._refused(status, answer)
        return box

    async def drop_close(self, box: str) -> None:
        await self._keyed("DELETE", f"/v1/drop/boxes/{box}")

    async def drop_publish(self, record: Mapping[str, str]) -> None:
        status, answer = await self._keyed("PUT", "/v1/drop/key", dict(record))
        if status != 204:
            raise self._refused(status, answer)

    async def drop_program(self, sha: str, body: bytes) -> None:
        """Un programme que ce hub sert : le chargeur d'un NAS relié par le relais l'y prend."""
        payload = {"p": base64.b64encode(body).decode()}
        status, answer = await self._keyed("PUT", f"/v1/drop/programs/{sha}", payload)
        if status != 204:
            raise self._refused(status, answer)

    async def drop_list(self) -> list[dict[str, Any]]:
        """Les enveloppes en attente, chacune avec `age` : les secondes passées au relais, à
        l'heure du relais (celle du hub peut en différer). Un relais d'avant le 2026-12-24 ne dit
        pas son heure : l'âge se compte depuis la plus récente."""
        status, answer = await self._keyed("GET", "/v1/drop")
        got = answer.get("envelopes") if isinstance(answer, dict) else None
        if status != 200 or not isinstance(got, list):
            raise self._refused(status, answer)
        envelopes = [e for e in got if isinstance(e, dict)]
        times = [e["at"] for e in envelopes if type(e.get("at")) is int]
        said = answer.get("now")
        now = said if type(said) is int else max(times, default=0)
        return [
            {**e, "age": min(max(now - e["at"], 0), DROP_KEPT_S) if type(e.get("at")) is int else 0}
            for e in envelopes
        ]

    async def drop_ack(self, ids: list[int]) -> None:
        status, answer = await self._keyed("POST", "/v1/drop/ack", {"ids": ids})
        if status != 204:
            raise self._refused(status, answer)

    async def drop_answer(self, box: str, sealed: Mapping[str, str]) -> None:
        status, answer = await self._keyed("PUT", f"/v1/drop/{box}/answer", dict(sealed))
        if status != 204:
            raise self._refused(status, answer)

    async def start(self, email: str, lang: str = "fr") -> None:
        """Le code à huit chiffres part au courriel du compte ; il vaut pour ce hub seulement."""
        if not isinstance(email, str) or not _EMAIL.match(email.strip()):
            raise LicenceError(400, "bad_email", "This is not an email address.")
        claim = secrets.token_hex(16)
        status, answer = await self._call(
            "POST",
            "/v1/licence/start",
            {"email": email.strip(), "claim": claim, "lang": "en" if lang == "en" else "fr"},
        )
        if status != 202:
            raise self._refused(status, answer)
        self._claim = (email.strip(), claim)

    async def claim(self, email: str, code: str, label: str) -> dict[str, Any]:
        if self._claim is None or self._claim[0] != (email or "").strip():
            raise LicenceError(409, "no_claim", "Ask for a code first.")
        if not isinstance(code, str) or not _CODE.match(code):
            raise LicenceError(400, "bad_code", "The code has eight digits.")
        label = " ".join(str(label or "").split())[:MAX_LABEL] or "Fulmar"
        status, answer = await self._call(
            "POST",
            "/v1/licence/claim",
            {"email": self._claim[0], "claim": self._claim[1], "code": code, "label": label},
        )
        if status != 201:
            raise self._refused(status, answer)
        if (
            not isinstance(answer, dict)
            or not isinstance(answer.get("key"), str)
            or not _KEY.match(answer["key"])
            or not isinstance(answer.get("lic"), str)
            or not _LIC.match(answer["lic"])
            or answer.get("plan") not in PLANS
            or not isinstance(answer.get("nas_limit"), int)
        ):
            raise LicenceError(502, "bad_response", "The licence service answered badly.")
        self._claim = None
        self._write(
            "key.json",
            {
                "key": answer["key"],
                "lic": answer["lic"],
                "label": label,
                "plan": answer["plan"],
                "nas_limit": answer["nas_limit"],
            },
        )
        self._error = None
        return self.status()

    async def forget(self) -> None:
        """Retire la licence de ce hub : révoquée au relais si possible, effacée ici en tout cas."""
        key = self._key()
        if key is not None:
            try:
                await self._call("DELETE", "/v1/licence", key=key["key"])
            except LicenceError:
                log.warning("The licence service could not be told; the key is erased here.")
        shutil.rmtree(self.dir, ignore_errors=True)
        self._error = None

    async def refresh(self, members: Iterable[str]) -> None:
        """Le jeton du jour pour ces NAS, puis le programme des actions en vigueur. Une panne garde
        le dernier jeton (il vaut quatorze jours) ; une clé refusée retire la licence."""
        key = self._key()
        if key is None:
            return
        wanted = sorted({m for m in members if isinstance(m, str) and MEMBER.match(m)})[
            :MAX_MEMBERS
        ]
        self._checked = self.clock()
        try:
            await self._refresh_token(key, wanted)
            await self._refresh_program(key)
        except LicenceError as err:
            if err.status in (401, 403):
                log.warning("The licence key was refused: the licence is removed from this hub.")
                shutil.rmtree(self.dir, ignore_errors=True)
            self._error = err.code
            return
        self._error = None

    async def _refresh_token(self, key: Mapping[str, Any], wanted: list[str]) -> None:
        status, answer = await self._call(
            "POST", "/v1/licence/token", {"members": wanted}, key["key"]
        )
        if status != 200:
            raise self._refused(status, answer)
        ok = (
            isinstance(answer, dict)
            and _valid_wrapper(answer.get("token"))
            and _token_members(answer["token"]) is not None
            and all(
                isinstance(answer.get(f), list)
                and all(isinstance(m, str) and MEMBER.match(m) for m in answer[f])
                for f in ("granted", "waiting")
            )
            and answer.get("plan") in PLANS
            and isinstance(answer.get("nas_limit"), int)
            and type(answer.get("until")) is int
        )
        if not ok:
            raise LicenceError(502, "bad_response", "The licence service answered badly.")
        self._write(
            "token.json",
            {
                "token": answer["token"],
                "waiting": answer["waiting"],
                "plan": answer["plan"],
                "nas_limit": answer["nas_limit"],
                "until": answer["until"],
                # La dernière version publiée (avis de nouvelle version de la console).
                "latest": answer.get("latest")
                if isinstance(answer.get("latest"), str) and _VERSION.match(answer["latest"])
                else None,
                "at": int(self.clock()),
            },
        )

    async def _refresh_program(self, key: Mapping[str, Any]) -> None:
        status, answer = await self._call("GET", "/v1/licence/program", key=key["key"])
        if status == 404:
            return
        if status != 200 or not isinstance(answer, dict):
            raise self._refused(status, answer)
        version, sha, key_id, sig = (answer.get(f) for f in ("version", "r", "key", "sig"))
        try:
            body = base64.b64decode(answer.get("program", ""), validate=True)
        except (TypeError, ValueError, binascii.Error):
            body = b""
        if (
            not isinstance(version, str)
            or not _VERSION.match(version)
            or not isinstance(sha, str)
            or not SHA.match(sha)
            or not body
            or len(body) > MAX_PROGRAM
            or hashlib.sha256(body).hexdigest() != sha
            or not isinstance(key_id, str)
            or not verify_program(body, sig, key_id, self.keys)
        ):
            log.warning("An actions program that does not verify was refused.")
            raise LicenceError(502, "program_refused", "The actions program did not verify.")
        shelf = self.dir / "programs"
        shelf.mkdir(mode=0o700, parents=True, exist_ok=True)
        write_private(shelf / f"{sha}.py", body.decode("utf-8"))
        meta = {"version": version, "key": key_id, "sig": sig}
        # La signature de mise à jour (conception 2026-12-13-mise-a-jour-signee) : sans elle, ce
        # programme ne se propose pas aux NAS qui en tournent un plus ancien.
        us = answer.get("us")
        if isinstance(us, str) and verify_update(
            version_number(version), sha, us, key_id, self.keys
        ):
            meta["us"] = us
        self._write(f"programs/{sha}.json", meta)
        self._write("programs/current.json", {"version": version, "r": sha})
