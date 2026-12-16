"""Les enveloppes du dépôt par le relais (conception 2026-12-13-depot-par-le-relais, section 4) :
le releveur scelle pour le moteur, le moteur ouvre ; le moteur scelle et signe sa réponse, le
releveur la vérifie et l'ouvre. Le relais ne peut ni lire, ni changer, ni déplacer."""

import base64
import json

import pytest
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from nas_agent import relaydrop, update
from nas_agent.releveur import releveur as rv

BOX = "b0" * 16


def b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def flip(text: str) -> str:
    return ("B" if text[0] == "A" else "A") + text[1:]


@pytest.fixture
def hub(tmp_path):
    record = relaydrop.drop_key_record(tmp_path)
    return tmp_path, record, update.hub_public_key(tmp_path)


def test_the_hub_encryption_key_is_signed_by_its_key_m(hub, tmp_path):
    data_dir, record, m = hub
    assert rv.drop_hub_key(m, record) == record["x"]
    other = update.hub_public_key(tmp_path / "other")
    assert rv.drop_hub_key(other, record) is None
    assert rv.drop_hub_key(m, {**record, "x": b64(bytes(32))}) is None
    assert relaydrop.drop_key_record(data_dir) == record  # la même clé, gardée


def test_a_sealed_deposit_opens_at_the_hub_only(hub):
    data_dir, record, _m = hub
    head = {"k": "vitals", "a": "s" * 64, "e": "", "n": "N" * 43}
    env = rv.drop_seal(record["x"], BOX, head, b"\x1f\x8bgzip")
    got_head, body = relaydrop.open_deposit(data_dir, BOX, env)
    assert got_head == head and body == b"\x1f\x8bgzip"
    assert "s" * 64 not in env and "gzip" not in env


@pytest.mark.parametrize(
    "spoil",
    [
        lambda env: env.split(".")[0] + "." + flip(env.split(".")[1]),
        lambda env: flip(env),
        lambda env: env + "x",
        lambda env: "nope",
    ],
)
def test_a_damaged_deposit_does_not_open(hub, spoil):
    data_dir, record, _m = hub
    env = rv.drop_seal(record["x"], BOX, {"k": "vitals"}, b"body")
    with pytest.raises(relaydrop.Unreadable):
        relaydrop.open_deposit(data_dir, BOX, spoil(env))


def test_an_envelope_cannot_move_to_another_box(hub):
    data_dir, record, _m = hub
    env = rv.drop_seal(record["x"], BOX, {"k": "vitals"}, b"body")
    with pytest.raises(relaydrop.Unreadable):
        relaydrop.open_deposit(data_dir, "c0" * 16, env)


def nas_keys():
    key = X25519PrivateKey.generate()
    return key, b64(key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw))


def test_the_answer_is_signed_by_the_hub_and_opens_on_the_nas(hub):
    data_dir, _record, m = hub
    key, pub = nas_keys()
    answer = json.dumps({"o": [], "u": {"n": 1}}).encode()
    sealed = relaydrop.seal_answer(data_dir, BOX, pub, answer)
    assert rv.drop_open_answer(m, BOX, key, sealed) == answer


@pytest.mark.parametrize(
    "spoil",
    [
        lambda a: {**a, "s": flip(a["s"])},
        lambda a: {**a, "e": flip(a["e"])},
        lambda a: {"e": a["e"]},
        lambda a: None,
    ],
)
def test_a_forged_or_damaged_answer_is_refused(hub, spoil):
    data_dir, _record, m = hub
    key, pub = nas_keys()
    sealed = relaydrop.seal_answer(data_dir, BOX, pub, b'{"o":[]}')
    assert rv.drop_open_answer(m, BOX, key, spoil(sealed)) is None


def test_an_answer_for_another_box_or_nas_is_refused(hub):
    data_dir, _record, m = hub
    key, pub = nas_keys()
    sealed = relaydrop.seal_answer(data_dir, BOX, pub, b'{"o":[]}')
    assert rv.drop_open_answer(m, "c0" * 16, key, sealed) is None
    other, _ = nas_keys()
    assert rv.drop_open_answer(m, BOX, other, sealed) is None
