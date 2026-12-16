"""Le releveur reçoit, vérifie et installe une mise à jour signée (conception
2026-12-13-mise-a-jour-signee, section 5)."""

import ast
import hashlib
import json

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from nas_agent import update as hub_update
from nas_agent.releveur import releveur as rv
from nas_agent.releveur import signing
from nas_agent.releveur.text import program


def flip(sig: str) -> str:
    """La signature au premier caractère changé : six bits réels, jamais ignorés au décodage."""
    return ("B" if sig[0] == "A" else "A") + sig[1:]


ME = "abcd1234"
NEW = b"# Fulmar, releveur suivant\n"
SHA = hashlib.sha256(NEW).hexdigest()
RUNNING = "c" * 64


@pytest.fixture
def world(tmp_path):
    """Une clé de publication d'essai, une clé de hub d'essai, et l'offre qu'ils signent."""
    release = Ed25519PrivateKey.generate()
    keys = {"P1": signing.public_key(release)}
    hub_dir = tmp_path / "hub"
    hub = hub_update.hub_public_key(hub_dir)

    def offer(number=4001, sha=SHA, member=ME, key=release, key_id="P1"):
        return {
            "u": {"n": number, "r": sha, "k": key_id, "s": signing.sign_update(number, sha, key)},
            "m": hub_update.sign_approval(hub_dir, member, number, sha),
        }

    return keys, hub, offer


def check(d, keys, hub, n0=4000, run=RUNNING):
    return rv.check_update(d.get("u"), d.get("m"), ME, keys, hub, n0, run)


def test_a_signed_and_approved_update_passes(world):
    keys, hub, offer = world
    assert check(offer(), keys, hub) == ""


def test_the_same_version_is_admitted_to_change_family(world):
    keys, hub, offer = world
    assert check(offer(number=4000), keys, hub) == ""


@pytest.mark.parametrize(
    ("spoil", "why"),
    [
        (lambda d: d["u"].update(n=3999), "older"),
        (lambda d: d["u"].update(r=RUNNING), "same"),
        (lambda d: d["u"].update(n="4001"), "format"),
        (lambda d: d["u"].update(r="xyz"), "format"),
        (lambda d: d["u"].update(k="P7"), "format"),
        (lambda d: d["u"].update(s=flip(d["u"]["s"])), "release"),
        (lambda d: d["u"].update(n=4002), "release"),
        (lambda d: d.update(m=flip(d["m"])), "hub"),
        (lambda d: d.update(m=None), "hub"),
        (lambda d: d.update(u=None), "format"),
    ],
)
def test_each_refusal_has_its_reason(world, spoil, why):
    keys, hub, offer = world
    d = offer()
    spoil(d)
    assert check(d, keys, hub) == why


def test_an_approval_for_another_nas_is_refused(world):
    keys, hub, offer = world
    assert check(offer(member="ffff0000"), keys, hub) == "hub"


def test_another_hub_cannot_approve(world, tmp_path):
    keys, _hub, offer = world
    other = hub_update.hub_public_key(tmp_path / "other")
    assert check(offer(), keys, other) == "hub"


def test_messages_are_the_ones_the_hub_and_cape_pebble_sign():
    assert rv.release_message(4001, SHA) == signing.update_message(4001, SHA)
    assert rv.approval_message(ME, 4001, SHA) == hub_update.approval_message(ME, 4001, SHA)


def test_install_writes_the_program_then_the_update(world, tmp_path, monkeypatch):
    _keys, hub, offer = world
    keep = tmp_path / "keep"
    monkeypatch.setattr(rv, "K", f"{keep}/")
    monkeypatch.setattr(rv, "C", {"R": "a" * 64, "K": "", "M": hub})
    d = offer()
    assert rv.install(d["u"], lambda sha: NEW if sha == SHA else b"") == ""
    assert (keep / "program").read_bytes() == NEW
    written = json.loads((keep / "update").read_text())
    assert written == {**d["u"], "b": "a" * 64, "h": hub}


def test_install_refuses_bytes_that_are_not_the_program(world, tmp_path, monkeypatch):
    _keys, hub, offer = world
    keep = tmp_path / "keep"
    monkeypatch.setattr(rv, "K", f"{keep}/")
    monkeypatch.setattr(rv, "C", {"R": "a" * 64, "K": "", "M": hub})
    assert rv.install(offer()["u"], lambda sha: NEW + b"#") == "program"
    assert not (keep / "update").exists()


def test_take_update_refuses_when_the_text_has_passkeys(world, monkeypatch):
    keys, hub, offer = world
    monkeypatch.setattr(rv, "C", {"R": "a" * 64, "K": "es256 https://c.example AAAA", "M": hub})
    monkeypatch.setattr(rv, "PUB", keys)
    monkeypatch.setattr(rv, "ME", ME)
    monkeypatch.setattr(rv, "RUN", RUNNING)
    got = []
    assert rv.take_update(json.dumps(offer()).encode(), lambda sha: NEW, got.append) is False
    assert got == [[4001, SHA, "keys"]]


def test_take_update_installs_and_asks_for_a_restart(world, tmp_path, monkeypatch):
    keys, hub, offer = world
    monkeypatch.setattr(rv, "K", f"{tmp_path}/keep/")
    monkeypatch.setattr(rv, "C", {"R": "a" * 64, "K": "", "M": hub})
    monkeypatch.setattr(rv, "PUB", keys)
    monkeypatch.setattr(rv, "ME", ME)
    monkeypatch.setattr(rv, "RUN", RUNNING)
    got = []
    assert rv.take_update(json.dumps(offer()).encode(), lambda sha: NEW, got.append) is True
    assert got == []


def test_an_answer_without_update_is_ignored(world, monkeypatch):
    monkeypatch.setattr(rv, "C", {"R": "a" * 64, "K": "", "M": world[1]})
    got = []
    assert rv.take_update(b'{"o":[]}', lambda sha: NEW, got.append) is False
    assert rv.take_update(b"not json", lambda sha: NEW, got.append) is False
    assert got == []


def test_the_program_knows_its_version_and_stays_python_38():
    built = program().decode()
    assert f"\nN={signing.version_number(_version())}\n" in built
    ast.parse(built, feature_version=(3, 8))


def test_removing_the_task_forgets_the_update():
    source = (rv.__file__ and open(rv.__file__).read()) or ""
    assert '"update"' in source.split("def stop(gone):", 1)[1].split("def ", 1)[0]


def _version() -> str:
    from nas_agent import __version__

    return __version__
