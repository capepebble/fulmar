"""La signature des programmes des actions par la clé de publication (conception
2026-12-12-actions-payantes, section 6). Public : le moteur libre vérifie, il ne fabrique rien."""

from __future__ import annotations

import base64

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from nas_agent.releveur import signing

KEY = Ed25519PrivateKey.from_private_bytes(b"\x11" * 32)
OTHER = Ed25519PrivateKey.from_private_bytes(b"\x22" * 32)


def public(key: Ed25519PrivateKey) -> str:
    raw = key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


KEYS = {"P1": public(KEY)}
PROGRAM = b"# a program\nprint('hello')\n"


def test_a_program_signed_by_an_admitted_key_verifies():
    assert signing.verify_program(PROGRAM, signing.sign_program(PROGRAM, KEY), "P1", KEYS)


@pytest.mark.parametrize(
    ("program", "sig", "key_id"),
    [
        (PROGRAM + b"#", signing.sign_program(PROGRAM, KEY), "P1"),
        (PROGRAM, signing.sign_program(PROGRAM, OTHER), "P1"),
        (PROGRAM, signing.sign_program(PROGRAM, KEY), "P2"),
        (PROGRAM, "not-a-signature", "P1"),
        (PROGRAM, "A" * 86, "P1"),
    ],
)
def test_anything_else_is_refused(program, sig, key_id):
    assert not signing.verify_program(program, sig, key_id, KEYS)


def test_the_signature_covers_a_prefixed_digest_only():
    """Une signature de la clé sur autre chose (un jeton, l'empreinte nue) ne vaut rien ici."""
    import hashlib

    bare = base64.urlsafe_b64encode(KEY.sign(hashlib.sha256(PROGRAM).hexdigest().encode()))
    assert not signing.verify_program(PROGRAM, bare.rstrip(b"=").decode(), "P1", KEYS)


def test_release_keys_are_the_built_in_ones_unless_replaced(monkeypatch, caplog):
    monkeypatch.delenv("FULMAR_RELEASE_KEYS", raising=False)
    assert signing.release_keys() == signing.RELEASE_KEYS
    monkeypatch.setenv("FULMAR_RELEASE_KEYS", f"P1:{public(OTHER)}")
    assert signing.release_keys() == {"P1": public(OTHER)}
    assert "for tests only" in caplog.text
    monkeypatch.setenv("FULMAR_RELEASE_KEYS", "nonsense")
    with pytest.raises(ValueError):
        signing.release_keys()


def test_the_built_in_release_key_is_set():
    assert set(signing.RELEASE_KEYS) == {"P1", "P2"}
