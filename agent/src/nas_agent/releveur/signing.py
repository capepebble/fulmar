"""Les programmes des actions signés par Cape Pebble (conception 2026-12-12-actions-payantes,
section 6), et les mises à jour du programme (conception 2026-12-13-mise-a-jour-signee).

Le moteur libre ne fabrique aucun programme des actions : il reçoit ceux que publie Cape Pebble,
et n'en sert un à ses NAS que si la clé de publication (Ed25519, gardée hors ligne) l'a signé. Un
relais compromis ne peut donc pas faire exécuter en root, sur les NAS d'un abonné, un programme
de son choix. La signature porte sur l'empreinte du programme, précédée d'un préfixe propre à cet
usage : elle ne peut servir à rien d'autre.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import logging
import os
import re
from collections.abc import Mapping

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey

log = logging.getLogger(__name__)

# Les clés publiques de publication de Cape Pebble : `P1` en service, `P2` en réserve (sa partie
# privée hors ligne). Le chargeur du texte collé les porte : en changer demande un nouveau texte.
RELEASE_KEYS: dict[str, str] = {
    "P1": "MdP4T1JSMn7ir4bhxgTgfegM8rdsSWvgrIx3HoGib9U",
    "P2": "cpgVG9U8XlE-W9X-X9gbG1WePQez4FrAYYmzxArqIKo",
}
PREFIX = b"fulmar-actions-program\n"
UPDATE_PREFIX = b"fulmar-program\n"
_VERSION = re.compile(r"^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$")
_ID = re.compile(r"^P[0-9]$")
_KEY = re.compile(r"^[A-Za-z0-9_-]{43}$")
_SIG = re.compile(r"^[A-Za-z0-9_-]{86}$")


def _b64d(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _b64e(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def release_keys() -> dict[str, str]:
    """Les clés de publication admises. `FULMAR_RELEASE_KEYS` (« P1:<clé>,P2:<clé> ») les
    remplace, pour les essais seulement : le hub le dit en avertissement."""
    given = os.environ.get("FULMAR_RELEASE_KEYS", "").strip()
    if not given:
        return dict(RELEASE_KEYS)
    keys: dict[str, str] = {}
    for item in given.split(","):
        key_id, _, key = item.strip().partition(":")
        if not _ID.match(key_id) or not _KEY.match(key):
            raise ValueError("FULMAR_RELEASE_KEYS: expected P1:<base64url key>,…")
        keys[key_id] = key
    log.warning("Release keys replaced by FULMAR_RELEASE_KEYS: for tests only.")
    return keys


def message(program: bytes) -> bytes:
    """Ce que signe la clé de publication : le préfixe, puis le SHA-256 du programme en hexa."""
    return PREFIX + hashlib.sha256(program).hexdigest().encode()


def public_key(key: Ed25519PrivateKey) -> str:
    """La clé publique, en base64url sans bourrage, telle que l'écrivent textes et programmes."""
    from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

    return _b64e(key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw))


def version_number(version: str) -> int:
    """Le numéro de version d'un programme : 0.4.0 donne 4000. Il ne fait que croître : un NAS
    refuse une mise à jour d'un numéro plus petit que le sien."""
    found = _VERSION.match(version)
    if not found:
        raise ValueError(f"Not a release version: {version!r}")
    major, minor, patch = (int(x) for x in found.groups())
    return major * 1_000_000 + minor * 1_000 + patch


def update_message(number: int, sha: str) -> bytes:
    """Ce que signe la clé de publication pour une mise à jour : le préfixe, le numéro de
    version, l'empreinte du programme. Le chargeur du texte et le releveur font le même calcul."""
    return UPDATE_PREFIX + f"{number}\n{sha}".encode()


def sign_update(number: int, sha: str, key: Ed25519PrivateKey) -> str:
    return _b64e(key.sign(update_message(number, sha)))


def verify_update(number: int, sha: str, sig: str, key_id: str, keys: Mapping[str, str]) -> bool:
    """Vrai seulement si `key_id` est une clé admise et que sa signature couvre ce numéro et
    cette empreinte."""
    key = keys.get(key_id)
    if key is None or not isinstance(sig, str) or not _SIG.match(sig) or not _KEY.match(key):
        return False
    try:
        Ed25519PublicKey.from_public_bytes(_b64d(key)).verify(
            _b64d(sig), update_message(number, sha)
        )
    except (InvalidSignature, ValueError, binascii.Error):
        return False
    return True


def sign_program(program: bytes, key: Ed25519PrivateKey) -> str:
    return _b64e(key.sign(message(program)))


def verify_program(program: bytes, sig: str, key_id: str, keys: Mapping[str, str]) -> bool:
    """Vrai seulement si `key_id` est une clé admise et que sa signature `sig` (base64url)
    couvre ce programme."""
    key = keys.get(key_id)
    if key is None or not isinstance(sig, str) or not _SIG.match(sig) or not _KEY.match(key):
        return False
    try:
        Ed25519PublicKey.from_public_bytes(_b64d(key)).verify(_b64d(sig), message(program))
    except (InvalidSignature, ValueError, binascii.Error):
        return False
    return True
