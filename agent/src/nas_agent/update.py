"""Les mises à jour du programme des NAS, côté hub (conception 2026-12-13-mise-a-jour-signee).

Un NAS ne lance un nouveau programme que s'il porte deux accords : la signature de publication de
Cape Pebble (`nas_agent.releveur.signing`), et celle de son hub, faite ici avec la clé du hub
quand l'administrateur a dit « Mettre à jour ». La partie publique de cette clé est la ligne `M`
de chaque texte collé : la perdre, c'est recoller chaque texte, comme le certificat du dépôt.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import json
import logging
import os
import secrets
from functools import lru_cache
from importlib.resources import files
from pathlib import Path
from typing import TYPE_CHECKING, Annotated, Any

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from pydantic import BaseModel, ConfigDict, Field

from nas_agent.orders import Assertion
from nas_agent.releveur import protocol
from nas_agent.releveur.signing import release_keys, verify_update
from nas_agent.tokens import Principal

if TYPE_CHECKING:
    from nas_agent.fleet import Fleet

log = logging.getLogger(__name__)

KEY_FILE = "update.key"
APPROVAL_PREFIX = b"fulmar-update-approval\n"


def _b64e(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def hub_key(data_dir: Path) -> Ed25519PrivateKey:
    """La clé du hub, née au premier appel dans le dossier de données (mode 600). Un fichier
    abîmé arrête le hub (`ValueError`) : le remplacer ferait refuser le hub par tous ses NAS."""
    path = data_dir / KEY_FILE
    try:
        seed = path.read_text().strip()
    except FileNotFoundError:
        data_dir.mkdir(parents=True, exist_ok=True)
        new = path.with_name(KEY_FILE + ".new")
        new.unlink(missing_ok=True)
        fd = os.open(new, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w") as f:
            f.write(_b64e(os.urandom(32)) + "\n")
            f.flush()
            os.fsync(f.fileno())
        try:
            os.link(new, path)
        except FileExistsError:
            pass
        new.unlink(missing_ok=True)
        seed = path.read_text().strip()
    try:
        raw = base64.urlsafe_b64decode(seed + "=" * (-len(seed) % 4))
        if len(raw) != 32:
            raise ValueError
        return Ed25519PrivateKey.from_private_bytes(raw)
    except (ValueError, binascii.Error) as exc:
        raise ValueError(f"{path} is not a hub key: restore it from a backup") from exc


def hub_public_key(data_dir: Path) -> str:
    """La ligne `M` des textes de ce hub."""
    raw = hub_key(data_dir).public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
    return _b64e(raw)


def approval_message(member: str, number: int, sha: str) -> bytes:
    """Ce que signe le hub : le préfixe, puis `{"n","nas","r"}` en JSON canonique. Le releveur
    fait le même calcul."""
    body = json.dumps({"n": number, "nas": member, "r": sha}, sort_keys=True, separators=(",", ":"))
    return APPROVAL_PREFIX + body.encode()


def sign_approval(data_dir: Path, member: str, number: int, sha: str) -> str:
    return _b64e(hub_key(data_dir).sign(approval_message(member, number, sha)))


# --- Ce que le hub propose à ses NAS (conception 2026-12-13-mise-a-jour-signee, section 6) ---

# Les signatures de mise à jour des programmes libres publiés : `{empreinte: {version, n, k, s}}`,
# écrites par Cape Pebble à chaque version publiée.
SIGNATURES = Path(str(files("nas_agent.releveur") / "published" / "signatures.json"))
UPDATE_TTL_S = 600
_NAS = r"^[0-9a-f]{8}$"


class UpdateBody(BaseModel):
    """Les NAS à mettre à jour ; pour ceux dont le texte a des clés d'accès, l'ordre
    « program.update » préparé ici et signé par l'une d'elles."""

    model_config = ConfigDict(extra="forbid")
    nas: list[Annotated[str, Field(pattern=_NAS)]] = Field(min_length=1, max_length=1000)
    order: str | None = Field(default=None, min_length=2, max_length=protocol.MAX_ORDER)
    asr: Assertion | None = None


def _signatures() -> dict[str, dict[str, Any]]:
    """Les signatures de mise à jour des programmes libres publiés, vérifiées avec les clés de
    publication admises. Le parc les demande à chaque affichage et à chaque contrôle : le fichier
    se relit, ses signatures ne se revérifient que s'il change."""
    path = SIGNATURES
    given = os.environ.get("FULMAR_UPDATE_SIGNATURES", "").strip()
    if given:
        log.warning("Update signatures replaced by FULMAR_UPDATE_SIGNATURES: for tests only.")
        path = Path(given)
    try:
        text = path.read_text()
    except (OSError, ValueError):
        return {}
    return _verified(text, tuple(sorted(release_keys().items())))


@lru_cache(maxsize=4)
def _verified(text: str, keys: tuple[tuple[str, str], ...]) -> dict[str, dict[str, Any]]:
    try:
        listed = json.loads(text)
    except ValueError:
        return {}
    out: dict[str, dict[str, Any]] = {}
    for sha, meta in listed.items() if isinstance(listed, dict) else ():
        if not isinstance(meta, dict):
            continue
        number, key_id, sig = meta.get("n"), meta.get("k"), meta.get("s")
        if type(number) is not int or not isinstance(key_id, str) or not isinstance(sig, str):
            continue
        if verify_update(number, sha, sig, key_id, dict(keys)):
            out[sha] = {"version": str(meta.get("version", "")), "n": number, "k": key_id, "s": sig}
    return out


def free_signature(sha: str) -> dict[str, Any] | None:
    """La signature de mise à jour du programme libre `sha` ; rien pour un programme qui n'a pas
    été publié (essais, construction)."""
    found = _signatures().get(sha)
    return dict(found) if found else None


def signed_free_programs() -> list[str]:
    """Les empreintes des programmes libres publiés dont la signature de mise à jour se vérifie."""
    return list(_signatures())


def target(fleet: Fleet, member_id: str) -> dict[str, Any] | None:
    """Le programme que ce NAS devrait tourner : celui des actions en vigueur si son texte en
    permet, sinon le programme libre de ce hub ; avec sa signature de mise à jour."""
    from nas_agent.releveur.text import program_fingerprint

    store = fleet.deposits
    writer = store.text_writer(member_id) if store is not None else None
    if writer is not None and writer[0]:
        current = fleet.licence.current_program() if fleet.licence is not None else None
        if current is None:
            return None
        signed = fleet.licence.update_signature(current["r"])
        return {**signed, "r": current["r"]} if signed else None
    sha = program_fingerprint()
    signed = free_signature(sha)
    return {**signed, "r": sha} if signed else None


def status(fleet: Fleet) -> dict[str, Any]:
    """Chaque NAS : le programme qu'il tourne, celui qu'il devrait tourner, et où il en est."""
    store = fleet.deposits
    out = []
    for member_id in sorted(fleet.members):
        state = store.program_state(member_id) if store is not None else {}
        want = target(fleet, member_id)
        running = state.get("running")
        offer = state.get("offer")
        if want is not None and running is not None and running["r"] == want["r"]:
            word = "current"
        elif offer is not None and state.get("refused"):
            word = "refused"
        elif offer is not None and (running is None or running["r"] != offer["r"]):
            word = "offered"
        elif running is None:
            word = "unknown"
        else:
            word = "behind" if want is not None else "current"
        writer = store.text_writer(member_id) if store is not None else None
        out.append(
            {
                "nas": member_id,
                "running": running,
                "target": {k: want[k] for k in ("version", "n", "r")} if want else None,
                "state": word,
                "reason": state.get("refused") if word == "refused" else None,
                "keys": bool(writer and writer[1]),
            }
        )
    return {"members": out}


def _plan(fleet: Fleet, members: list[str]) -> tuple[dict, list[str], list[dict[str, str]]]:
    """Pour chaque NAS : sa cible, ceux qui demandent une clé d'accès, ceux qu'on écarte."""
    store = fleet.deposits
    targets: dict[str, dict[str, Any]] = {}
    keyed: list[str] = []
    refused: list[dict[str, str]] = []
    for nas in dict.fromkeys(members):
        if nas not in fleet.members or store is None:
            refused.append({"nas": nas, "reason": "not_found"})
            continue
        want = target(fleet, nas)
        if want is None:
            refused.append({"nas": nas, "reason": "no_update"})
            continue
        targets[nas] = want
        writer = store.text_writer(nas)
        if writer is not None and writer[1]:
            keyed.append(nas)
    return targets, keyed, refused


def prepare(fleet: Fleet, members: list[str], now: float) -> dict[str, Any]:
    """Les NAS que le hub met à jour d'un clic (`direct`), et, pour ceux à clés d'accès,
    l'ordre « program.update » à signer, par lots de 64 (le premier lot ici)."""
    targets, keyed, refused = _plan(fleet, members)
    direct = [nas for nas in targets if nas not in keyed]
    batch = keyed[:64]
    if not batch:
        return {"direct": direct, "keys": [], "order": None, "challenge": None, "refused": refused}
    order = {
        "v": 1,
        "nas": batch,
        "act": protocol.UPDATE,
        "args": {nas: targets[nas]["r"] for nas in batch},
        "ack": [],
        "nonce": protocol.b64e(secrets.token_bytes(16)),
        "nb": int(now),
        "na": int(now) + UPDATE_TTL_S,
    }
    raw = protocol.canon(order)
    return {
        "direct": direct,
        "keys": batch,
        "order": raw.decode("utf-8"),
        "challenge": protocol.b64e(hashlib.sha256(raw).digest()),
        "refused": refused,
    }


def approve(
    fleet: Fleet, body: UpdateBody, principal: Principal, ip: str, now: float
) -> dict[str, Any]:
    """L'accord du hub, signé de sa clé, pour chaque NAS ; pour un NAS à clés d'accès, seulement
    avec un ordre « program.update » qui passe ses vérifications avec ce que dit son texte."""
    store = fleet.deposits
    targets, keyed, refused = _plan(fleet, body.nas)
    raw = body.order.encode("utf-8") if body.order is not None else None
    asr = body.asr.model_dump() if body.asr is not None else None
    offered: list[str] = []
    for nas, want in targets.items():
        ua = None
        if raw is not None and nas not in keyed:
            # Une demande qui porte un ordre signé ne vaut que pour les NAS à clés d'accès : les
            # autres passent par une demande à part, confirmée dans la console.
            refused.append({"nas": nas, "reason": "order_scope"})
            continue
        if nas in keyed:
            if raw is None or asr is None:
                refused.append({"nas": nas, "reason": "order_required"})
                continue
            _allow, keys = store.text_writer(nas)
            reason, order, key = protocol.check_order(
                raw, asr, nas, {protocol.UPDATE}, keys, now, set()
            )
            if not reason and order["args"].get(nas) != want["r"]:
                reason = "program"
            if not reason and key is not None and store.is_revoked(keys[key][2]):
                reason = "revoked"
            if reason:
                refused.append({"nas": nas, "reason": reason})
                continue
            ua = {"order": body.order, "asr": asr}
        offer: dict[str, Any] = {
            "u": {"n": want["n"], "r": want["r"], "k": want["k"], "s": want["s"]},
            "m": sign_approval(fleet.hub.data_dir, nas, want["n"], want["r"]),
        }
        if ua is not None:
            offer["ua"] = ua
        store.offer_update(nas, offer)
        offered.append(nas)
    fleet.audit.record(
        channel="rest",
        op="agent.updates.approve",
        token_id=principal.token_id,
        client_ip=ip,
        outcome="ok" if offered else "denied",
        params={"offered": offered, "refused": refused},
    )
    return {"offered": offered, "refused": refused}
