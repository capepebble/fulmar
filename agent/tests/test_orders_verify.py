"""Les neuf vérifications d'un ordre signé (conception 2026-12-11-ecritures-ordre-signe, section
6), écrites dans le programme du releveur et reprises telles quelles par le hub."""

from __future__ import annotations

import hashlib
import json

import pytest

from nas_agent.releveur import protocol as rv
from tests.orders_signer import Signer, b64url

ME = "abcd1234"
NOW = 1300


def order(**change) -> dict:
    o = {
        "v": 1,
        "nas": [ME],
        "act": "access.close",
        "args": {ME: "telnet"},
        "ack": [],
        "nonce": "AAAAAAAAAAAAAAAAAAAAAA",
        "nb": 1000,
        "na": 1600,
    }
    o.update(change)
    return o


def raw_of(o: dict) -> bytes:
    return json.dumps(o, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()


def check(raw: bytes, asr: dict, signer: Signer, **kw):
    args = {
        "me": ME,
        "allow": {"access.close"},
        "keys": rv.parse_keys(signer.text_key()),
        "now": NOW,
        "seen": set(),
    }
    args.update(kw)
    return rv.check_order(
        raw, asr, args["me"], args["allow"], args["keys"], args["now"], args["seen"]
    )


@pytest.fixture(params=["es256", "ed25519"])
def signer(request) -> Signer:
    return Signer(request.param)


def test_a_well_signed_order_passes(signer):
    raw = raw_of(order())
    reason, o, key = check(raw, signer.sign(raw), signer)
    assert reason == "" and key == 0 and o["act"] == "access.close"


def test_the_second_key_of_k_can_sign():
    a, b = Signer(), Signer("ed25519")
    raw = raw_of(order())
    keys = rv.parse_keys(f"{a.text_key()},{b.text_key()}")
    assert rv.check_order(raw, b.sign(raw), ME, {"access.close"}, keys, NOW, set())[::2] == ("", 1)


def test_order_id_is_the_sha256_of_the_signed_bytes():
    raw = raw_of(order())
    assert rv.order_id(raw) == hashlib.sha256(raw).hexdigest()
    assert rv.canon(order()) == raw


def test_non_canonical_json_is_refused():
    s = Signer()
    raw = json.dumps(order(), sort_keys=True).encode()  # espaces après « , » et « : »
    assert check(raw, s.sign(raw), s)[0] == "format"


def test_unknown_field_is_refused():
    s = Signer()
    raw = raw_of({**order(), "cmd": "rm -rf /"})
    assert check(raw, s.sign(raw), s)[0] == "format"


def test_order_over_16384_bytes_is_refused():
    """Un ordre bien formé et bien signé, mais trop long : refusé sur sa seule taille."""
    s = Signer()
    pairs = [["p" * 128, "v" * 120]] * 64
    two = ["abcd1234", "abcd1235"]
    raw = raw_of(order(act="packages.update", nas=two, args=dict.fromkeys(two, pairs)))
    assert len(raw) > 16384
    assert check(raw, s.sign(raw), s, allow={"packages.update"})[0] == "format"


def test_window_longer_than_600s_is_refused():
    s = Signer()
    raw = raw_of(order(na=1601))
    assert check(raw, s.sign(raw), s)[0] == "format"


def test_bad_argument_for_the_action_is_refused():
    s = Signer()
    raw = raw_of(order(args={ME: "http"}))
    assert check(raw, s.sign(raw), s)[0] == "format"


OPEN = {"act": "access.open", "args": {ME: ["ssh", 60]}}


@pytest.mark.parametrize("minutes", [15, 60, 240])
def test_opening_ssh_for_a_fixed_time_passes(minutes):
    s = Signer()
    raw = raw_of(order(act="access.open", args={ME: ["ssh", minutes]}))
    assert check(raw, s.sign(raw), s, allow={"access.open"})[0] == ""


@pytest.mark.parametrize(
    "arg",
    [
        "ssh",
        ["ssh"],
        ["ssh", 0],
        ["ssh", 61],
        ["ssh", 1440],
        ["ssh", True],
        ["ssh", 60.0],
        ["ssh", "60"],
        ["telnet", 60],
        ["ssh", 60, 1],
        ["22", 60],
        {"ssh": 60},
        None,
    ],
)
def test_opening_anything_else_is_refused(arg):
    s = Signer()
    raw = raw_of(order(act="access.open", args={ME: arg}))
    assert check(raw, s.sign(raw), s, allow={"access.open"})[0] == "format"


def test_an_opening_names_a_single_nas():
    """Une signature obtenue par tromperie n'ouvre pas tout un parc."""
    s = Signer()
    raw = raw_of(
        order(
            act="access.open", nas=[ME, "11112222"], args={ME: ["ssh", 60], "11112222": ["ssh", 60]}
        )
    )
    assert check(raw, s.sign(raw), s, allow={"access.open"})[0] == "format"


def test_a_text_that_allows_closing_does_not_allow_opening():
    s = Signer()
    raw = raw_of(order(**OPEN))
    assert check(raw, s.sign(raw), s, allow={"access.close"})[0] == "action"


def test_order_for_another_nas_is_refused():
    s = Signer()
    raw = raw_of(order())
    assert check(raw, s.sign(raw), s, me="ffff0000")[0] == "nas"


def test_action_not_in_allow_is_refused():
    s = Signer()
    raw = raw_of(order())
    assert check(raw, s.sign(raw), s, allow={"packages.update"})[0] == "action"


@pytest.mark.parametrize("now", [1901, 699])
def test_time_skew_beyond_tolerance_is_refused(now):
    s = Signer()
    raw = raw_of(order())
    assert check(raw, s.sign(raw), s, now=now)[0] == "time"


def test_time_within_tolerance_passes():
    s = Signer()
    raw = raw_of(order())
    assert check(raw, s.sign(raw), s, now=1900)[0] == ""
    assert check(raw, s.sign(raw), s, now=700)[0] == ""


def test_replayed_order_is_refused():
    s = Signer()
    raw = raw_of(order())
    assert check(raw, s.sign(raw), s, seen={rv.order_id(raw)})[0] == "replay"


def test_no_key_is_refused():
    s = Signer()
    raw = raw_of(order())
    assert check(raw, s.sign(raw), s, keys=[])[0] == "key"


def test_signature_of_another_key_is_refused(signer):
    other = Signer(signer.alg)
    raw = raw_of(order())
    assert check(raw, other.sign(raw), signer)[0] == "signature"


def test_altered_order_is_refused():
    s = Signer()
    raw = raw_of(order())
    asr = s.sign(raw)
    altered = raw_of(order(args={ME: "ssh"}))
    assert check(altered, asr, s)[0] in ("signature", "client")


def test_altered_authenticator_data_is_refused():
    s = Signer()
    raw = raw_of(order())
    asr = s.sign(raw)
    asr["ad"] = b64url(b"\x00" + rv.b64d(asr["ad"])[1:])
    assert check(raw, asr, s)[0] == "signature"


def test_missing_user_verification_is_refused():
    s = Signer()
    raw = raw_of(order())
    assert check(raw, s.sign(raw, uv=False), s)[0] == "authenticator"


def test_missing_user_presence_is_refused():
    s = Signer()
    raw = raw_of(order())
    assert check(raw, s.sign(raw, up=False), s)[0] == "authenticator"


def test_other_rp_is_refused():
    s = Signer()
    raw = raw_of(order())
    assert check(raw, s.sign(raw, rp="evil.test"), s)[0] == "authenticator"


def test_other_origin_is_refused():
    s = Signer()
    raw = raw_of(order())
    assert check(raw, s.sign(raw, origin="https://evil.test:3410"), s)[0] == "client"


def test_create_type_is_refused():
    s = Signer()
    raw = raw_of(order())
    assert check(raw, s.sign(raw, typ="webauthn.create"), s)[0] == "client"


def test_challenge_of_another_order_is_refused():
    s = Signer()
    raw = raw_of(order())
    other = hashlib.sha256(raw_of(order(nonce="BBBBBBBBBBBBBBBBBBBBBB"))).digest()
    assert check(raw, s.sign(raw, challenge=other), s)[0] == "client"


def test_malformed_assertion_is_refused_not_raised():
    s = Signer()
    raw = raw_of(order())
    assert check(raw, {"cd": "!!", "ad": "", "sig": ""}, s)[0] == "signature"
    assert check(raw, "not a dict", s)[0] == "signature"


def test_without_cryptography_orders_are_refused_crypto(monkeypatch):
    import builtins

    real = builtins.__import__

    def blocked(name, *a, **k):
        if name.startswith("cryptography"):
            raise ImportError(name)
        return real(name, *a, **k)

    s = Signer()
    raw = raw_of(order())
    asr = s.sign(raw)
    monkeypatch.setattr(builtins, "__import__", blocked)
    assert check(raw, asr, s)[0] == "crypto"


def test_parse_keys_keeps_four_and_skips_malformed():
    signers = [Signer() for _ in range(5)]
    good = [s.text_key() for s in signers]
    bad = [
        "rs256 https://console.test:3410 AAAA",
        "es256 http://console.test:3410 " + good[0].split(" ")[2],
        "es256 https://console.test:3410 AAAA",
        "es256 https://console.test:3410",
        "ed25519 https://console.test:3410 " + good[0].split(" ")[2],
        "es256 https://console.test:3410 " + good[0].split(" ")[2] + "+/",
    ]
    keys = rv.parse_keys(",".join(bad + good))
    assert [k[2] for k in keys] == [s.raw for s in signers[:4]]
    assert keys[0][:2] == ("es256", "https://console.test:3410")
    assert rv.parse_keys("") == []


CID = "3" * 64


def test_restarting_one_container_passes():
    s = Signer()
    raw = raw_of(order(act="containers.restart", args={ME: [CID, "my_app-1.web"]}))
    assert check(raw, s.sign(raw), s, allow={"containers.restart"})[0] == ""


@pytest.mark.parametrize(
    "arg",
    [
        "web",
        ["web"],
        ["web", CID],
        [CID, ""],
        [CID, "a b"],
        [CID, "-rf"],
        [CID, "web\n"],
        [CID + "\n", "web"],
        [CID[:12], "web"],
        [CID, "web", "sh"],
        [CID, 1],
        None,
    ],
)
def test_restarting_anything_else_is_refused(arg):
    s = Signer()
    raw = raw_of(order(act="containers.restart", args={ME: arg}))
    assert check(raw, s.sign(raw), s, allow={"containers.restart"})[0] == "format"


def test_a_container_restarts_on_a_single_nas_per_signature():
    s = Signer()
    two = [ME, "abcd1235"]
    raw = raw_of(order(act="containers.restart", nas=two, args={n: [CID, "web"] for n in two}))
    assert check(raw, s.sign(raw), s, allow={"containers.restart"})[0] == "format"
