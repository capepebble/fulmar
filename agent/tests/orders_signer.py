"""Un signataire d'essai qui fabrique des assertions comme une clé d'accès (WebAuthn) : données
signées `authenticatorData` suivi du SHA-256 de `clientDataJSON`, défi égal au SHA-256 de
l'ordre (conception 2026-12-11-ecritures-ordre-signe, section 6). Jamais une vraie clé."""

from __future__ import annotations

import base64
import hashlib
import json
import secrets
from urllib.parse import urlsplit

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec, ed25519
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


class Signer:
    def __init__(self, alg: str = "es256", origin: str = "https://console.test:3410"):
        self.alg = alg
        self.origin = origin
        self.credential = secrets.token_bytes(16)
        if alg == "es256":
            self._key = ec.generate_private_key(ec.SECP256R1())
            n = self._key.public_key().public_numbers()
            self.raw = n.x.to_bytes(32, "big") + n.y.to_bytes(32, "big")
        else:
            self._key = ed25519.Ed25519PrivateKey.generate()
            self.raw = self._key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)

    def text_key(self) -> str:
        """L'entrée de la ligne `K` du texte collé."""
        return f"{self.alg} {self.origin} {b64url(self.raw)}"

    def sign(
        self,
        raw: bytes,
        *,
        up: bool = True,
        uv: bool = True,
        origin: str | None = None,
        rp: str | None = None,
        typ: str = "webauthn.get",
        challenge: bytes | None = None,
    ) -> dict[str, str]:
        client = {
            "type": typ,
            "challenge": b64url(
                challenge if challenge is not None else hashlib.sha256(raw).digest()
            ),
            "origin": origin or self.origin,
            "crossOrigin": False,
        }
        cd = json.dumps(client).encode()
        host = rp or urlsplit(self.origin).hostname or ""
        flags = (0x01 if up else 0) | (0x04 if uv else 0)
        ad = hashlib.sha256(host.encode()).digest() + bytes([flags]) + (7).to_bytes(4, "big")
        data = ad + hashlib.sha256(cd).digest()
        if self.alg == "es256":
            sig = self._key.sign(data, ec.ECDSA(hashes.SHA256()))
        else:
            sig = self._key.sign(data)
        return {
            "id": b64url(self.credential),
            "cd": b64url(cd),
            "ad": b64url(ad),
            "sig": b64url(sig),
        }
