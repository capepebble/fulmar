"""Les signatures de publication des mises à jour du programme (conception
2026-12-13-mise-a-jour-signee, section 3)."""

import hashlib

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from nas_agent.releveur import signing


def flip(sig: str) -> str:
    """La signature au premier caractère changé : six bits réels, jamais ignorés au décodage."""
    return ("B" if sig[0] == "A" else "A") + sig[1:]


PROGRAM = b"print('releveur')\n"
SHA = hashlib.sha256(PROGRAM).hexdigest()


def _keys():
    key = Ed25519PrivateKey.generate()
    return key, {"P1": signing.public_key(key)}


def test_update_message_names_version_and_fingerprint():
    assert signing.update_message(4001, SHA) == b"fulmar-program\n4001\n" + SHA.encode()


def test_a_signed_update_verifies():
    key, keys = _keys()
    sig = signing.sign_update(4001, SHA, key)
    assert signing.verify_update(4001, SHA, sig, "P1", keys)


def test_another_version_or_fingerprint_or_key_is_refused():
    key, keys = _keys()
    sig = signing.sign_update(4001, SHA, key)
    assert not signing.verify_update(4000, SHA, sig, "P1", keys)
    assert not signing.verify_update(4001, "0" * 64, sig, "P1", keys)
    assert not signing.verify_update(4001, SHA, sig, "P2", keys)
    assert not signing.verify_update(4001, SHA, flip(sig), "P1", keys)


def test_an_actions_program_signature_is_not_an_update():
    key, keys = _keys()
    sig = signing.sign_program(PROGRAM, key)
    assert not signing.verify_update(4001, SHA, sig, "P1", keys)


def test_cape_pebble_keeps_a_reserve_key():
    assert set(signing.RELEASE_KEYS) == {"P1", "P2"}
    assert signing.RELEASE_KEYS["P1"] != signing.RELEASE_KEYS["P2"]


def test_version_number_reads_a_release():
    assert signing.version_number("0.4.0") == 4000
    assert signing.version_number("1.12.3") == 1012003
