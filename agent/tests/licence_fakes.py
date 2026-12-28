"""Un faux relais de licences, en mémoire, et une licence déjà obtenue (conception
2026-12-12-actions-payantes, section 7) : pour les essais du hub."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
from pathlib import Path

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from nas_agent.licence import Licence
from nas_agent.releveur.protocol import ACTS
from nas_agent.releveur.signing import sign_program, sign_update, version_number
from nas_agent.setup import write_private

RELEASE = Ed25519PrivateKey.from_private_bytes(b"\x33" * 32)
OTHER = Ed25519PrivateKey.from_private_bytes(b"\x44" * 32)
URL = "https://relay.invalid"
NOW = 1_800_000_000


def b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


KEYS = {"P1": b64(RELEASE.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw))}
PROGRAM = f"# the actions program\nACTS={json.dumps(ACTS)}\n".encode()


def token(members, nb=NOW - 60, na=NOW + 14 * 86400) -> dict:
    body = {"v": 1, "lic": "0123456789abcdef", "m": members, "nb": nb, "na": na}
    raw = json.dumps(body, sort_keys=True, separators=(",", ":")).encode()
    return {"t": b64(raw), "s": "A" * 86, "k": "L1"}


class FakeRelay:
    def __init__(self, places: int = 2):
        self.places = places
        self.calls: list[tuple[str, str, dict, object]] = []
        self.bound: list[str] = []
        self.answers: dict[tuple[str, str], tuple[int, object]] = {}
        self.program = PROGRAM
        self.sig = sign_program(PROGRAM, RELEASE)
        # Le dépôt par le relais (conception 2026-12-13-depot-par-le-relais), en mémoire.
        self.boxes: list[str] = []
        self.envelopes: list[dict] = []
        self.now: int | None = None
        # Le billet qui rattache au compte le téléphone qui lit le QR code du hub.
        self.ticket = "Tt" * 11
        # Un relais lent : la liste des téléphones attend ce signal.
        self.hold: asyncio.Event | None = None
        self.drop_answers: dict[str, list[dict]] = {}
        self.drop_record: dict | None = None
        self.drop_programs: dict[str, bytes] = {}
        # La dernière version publiée, que le relais joint au jeton du jour.
        self.latest: str | None = "99.0.0"

    def answer(self, method: str, path: str, status: int, body: object) -> None:
        self.answers[(method, path)] = (status, body)

    async def __call__(self, method, url, headers, body):
        path = url.removeprefix(URL)
        self.calls.append((method, path, dict(headers), body))
        if self.hold is not None and path == "/v1/licence/phones":
            await self.hold.wait()
        if isinstance(self.answers.get((method, path)), Exception):
            raise self.answers[(method, path)]
        if (method, path) in self.answers:
            return self.answers[(method, path)]
        if path == "/v1/drop/boxes" and method == "POST":
            box = f"{len(self.boxes) + 1:032x}"
            self.boxes.append(box)
            return 201, {"box": box}
        if path.startswith("/v1/drop/boxes/") and method == "DELETE":
            self.boxes = [b for b in self.boxes if b != path.rsplit("/", 1)[1]]
            return 204, None
        if path.startswith("/v1/drop/programs/") and method == "PUT":
            self.drop_programs[path.rsplit("/", 1)[1]] = base64.b64decode(body["p"])
            return 204, None
        if path == "/v1/drop/key" and method == "PUT":
            self.drop_record = body
            return 204, None
        if path == "/v1/drop" and method == "GET":
            answer = {"envelopes": list(self.envelopes)}
            # Le relais dit son heure depuis le 2026-12-24 ; `now` à None joue un relais d'avant.
            if self.now is not None:
                answer["now"] = self.now
            return 200, answer
        if path == "/v1/drop/ack" and method == "POST":
            self.envelopes = [e for e in self.envelopes if e["id"] not in body["ids"]]
            return 204, None
        if path.startswith("/v1/drop/") and path.endswith("/answer") and method == "PUT":
            self.drop_answers.setdefault(path.split("/")[3], []).append(body)
            return 204, None
        if path == "/v1/licence/ticket" and method == "POST":
            return 201, {"ticket": self.ticket, "expires_at": NOW + 600}
        if path == "/v1/licence/phones" and method == "PUT":
            return 200, {"detached": 0, "recent": 0}
        if path == "/v1/licence/claim":
            return 201, {"key": "k" * 43, "lic": "0123456789abcdef", "plan": "pro", "nas_limit": 5}
        if path == "/v1/licence/token":
            # Premier arrivé, premier servi, dans la limite des places.
            members = body["members"]
            for m in members:
                if m not in self.bound:
                    self.bound.append(m)
            granted = [m for m in self.bound[: self.places] if m in members]
            return 200, {
                "token": token(granted),
                "granted": granted,
                "waiting": [m for m in members if m not in granted],
                "plan": "pro",
                "nas_limit": self.places,
                "until": NOW + 14 * 86400,
                "latest": self.latest,
            }
        if path == "/v1/licence/program":
            return 200, {
                "version": "0.4.0",
                "r": hashlib.sha256(self.program).hexdigest(),
                "key": "P1",
                "sig": self.sig,
                "us": sign_update(
                    version_number("0.4.0"), hashlib.sha256(self.program).hexdigest(), RELEASE
                ),
                "program": base64.b64encode(self.program).decode(),
            }
        return 202 if method == "POST" else 200, None


def claimed(data_dir: Path, relay: FakeRelay | None = None, clock=None) -> Licence:
    """Une licence Pro déjà obtenue pour ce hub, servie par `relay`."""
    (data_dir / "licence").mkdir(mode=0o700, parents=True, exist_ok=True)
    write_private(
        data_dir / "licence" / "key.json",
        json.dumps(
            {
                "key": "k" * 43,
                "lic": "0123456789abcdef",
                "label": "Essai",
                "plan": "pro",
                "nas_limit": 2,
            }
        ),
    )
    return Licence(
        data_dir,
        URL,
        transport=relay or FakeRelay(),
        keys=KEYS,
        **({"clock": clock} if clock else {}),
    )
