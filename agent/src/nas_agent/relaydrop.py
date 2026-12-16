"""Les enveloppes du dépôt par le relais, côté moteur (conception 2026-12-13-depot-par-le-relais,
section 4).

Le releveur scelle chaque dépôt pour la clé de chiffrement du moteur (X25519 éphémère, HKDF-SHA256,
AES-256-GCM), la boîte du relais liée à l'enveloppe : le relais ne peut ni la lire, ni la changer,
ni la faire passer pour celle d'une autre boîte. La clé de chiffrement du moteur est signée par sa
clé `M` (ligne `M` des textes, `nas_agent.update`) : le moteur peut en changer sans recoller. Sa
réponse (ordres, mise à jour) est scellée pour la clé X25519 du NAS et signée par `M`.
"""

from __future__ import annotations

import base64
import binascii
import json
import os
from pathlib import Path
from typing import Any

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from nas_agent.update import hub_key

KEY_FILE = "drop.key"
INFO = b"fulmar-drop-v1"
KEY_PREFIX = b"fulmar-drop-key\n"
DEPOSIT_AAD = b"fulmar-drop-deposit\n"
ANSWER_AAD = b"fulmar-drop-answer\n"


class Unreadable(ValueError):
    """Une enveloppe que la clé du moteur n'ouvre pas, pour cette boîte."""


def _b64e(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _b64d(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _raw(key: X25519PrivateKey) -> bytes:
    return key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)


def _kdf(shared: bytes, ephemeral: bytes, recipient: bytes) -> bytes:
    return HKDF(algorithm=hashes.SHA256(), length=32, salt=ephemeral + recipient, info=INFO).derive(
        shared
    )


def drop_key(data_dir: Path) -> X25519PrivateKey:
    """La clé de chiffrement du moteur, née au premier appel (mode 600)."""
    path = data_dir / KEY_FILE
    if not path.exists():
        data_dir.mkdir(parents=True, exist_ok=True)
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w") as f:
            f.write(_b64e(os.urandom(32)) + "\n")
    raw = _b64d(path.read_text().strip())
    if len(raw) != 32:
        raise ValueError(f"{path} is not a drop key")
    return X25519PrivateKey.from_private_bytes(raw)


def drop_key_record(data_dir: Path) -> dict[str, str]:
    """Ce que le moteur dépose au relais : sa clé de chiffrement, signée par sa clé `M`."""
    x = _b64e(_raw(drop_key(data_dir)))
    return {"x": x, "s": _b64e(hub_key(data_dir).sign(KEY_PREFIX + x.encode()))}


def open_deposit(data_dir: Path, box: str, envelope: str) -> tuple[dict[str, Any], bytes]:
    """L'en-tête (sorte, secret du NAS, jeton d'ajout, clé du NAS) et le corps d'un dépôt."""
    try:
        head, _, rest = envelope.partition(".")
        ephemeral, sealed = _b64d(head), _b64d(rest)
        if len(ephemeral) != 32 or len(sealed) < 28:
            raise Unreadable("Malformed envelope")
        key = drop_key(data_dir)
        secret = _kdf(
            key.exchange(X25519PublicKey.from_public_bytes(ephemeral)), ephemeral, _raw(key)
        )
        plain = AESGCM(secret).decrypt(sealed[:12], sealed[12:], DEPOSIT_AAD + box.encode())
        line, _, body = plain.partition(b"\n")
        header = json.loads(line)
        if not isinstance(header, dict):
            raise Unreadable("Malformed header")
        return header, body
    except (InvalidTag, ValueError, binascii.Error) as exc:
        if isinstance(exc, Unreadable):
            raise
        raise Unreadable("Envelope does not open") from exc


def seal_answer(data_dir: Path, box: str, nas_key: str, answer: bytes) -> dict[str, str]:
    """La réponse du moteur pour ce NAS (sa clé X25519 publique), scellée et signée par `M`."""
    to = _b64d(nas_key)
    if len(to) != 32:
        raise ValueError("NAS key must be 32 bytes")
    ephemeral = X25519PrivateKey.generate()
    eph = _raw(ephemeral)
    secret = _kdf(ephemeral.exchange(X25519PublicKey.from_public_bytes(to)), eph, to)
    nonce = os.urandom(12)
    sealed = AESGCM(secret).encrypt(nonce, answer, ANSWER_AAD + box.encode())
    envelope = _b64e(eph) + "." + _b64e(nonce + sealed)
    signature = hub_key(data_dir).sign(ANSWER_AAD + box.encode() + b"\n" + envelope.encode())
    return {"e": envelope, "s": _b64e(signature)}
