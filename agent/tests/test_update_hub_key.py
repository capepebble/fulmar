"""La clé du hub qui signe son accord aux mises à jour du programme (conception
2026-12-13-mise-a-jour-signee, section 3)."""

import base64
import json
import stat

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

from nas_agent import update

SHA = "ab" * 32


def _verify(public: str, sig: str, message: bytes) -> bool:
    def d(s: str) -> bytes:
        return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))

    try:
        Ed25519PublicKey.from_public_bytes(d(public)).verify(d(sig), message)
    except Exception:
        return False
    return True


def test_the_hub_key_is_born_once_and_kept_private(tmp_path):
    first = update.hub_public_key(tmp_path)
    assert first == update.hub_public_key(tmp_path)
    assert len(first) == 43
    path = tmp_path / update.KEY_FILE
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert first not in path.read_text()


def test_an_approval_names_the_nas_the_version_and_the_program(tmp_path):
    message = update.approval_message("abcd1234", 4001, SHA)
    assert message.startswith(b"fulmar-update-approval\n")
    assert json.loads(message.split(b"\n", 1)[1]) == {"n": 4001, "nas": "abcd1234", "r": SHA}
    sig = update.sign_approval(tmp_path, "abcd1234", 4001, SHA)
    public = update.hub_public_key(tmp_path)
    assert _verify(public, sig, message)
    assert not _verify(public, sig, update.approval_message("abcd1235", 4001, SHA))
    assert not _verify(public, sig, update.approval_message("abcd1234", 4002, SHA))


def test_a_damaged_key_file_is_not_replaced(tmp_path):
    (tmp_path / update.KEY_FILE).write_text("not a key\n")
    try:
        update.hub_public_key(tmp_path)
    except ValueError:
        pass
    else:
        raise AssertionError("a damaged key must stop the hub, never be replaced silently")
    assert (tmp_path / update.KEY_FILE).read_text() == "not a key\n"
