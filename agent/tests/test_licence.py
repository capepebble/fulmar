"""La licence des actions côté hub (conception 2026-12-12-actions-payantes, section 7) : la clé,
le jeton du jour, les programmes des actions vérifiés. Le relais est un faux, en mémoire."""

from __future__ import annotations

import hashlib
import json
import stat

import pytest

from nas_agent.licence import Licence, LicenceError
from nas_agent.releveur.signing import sign_program
from tests.licence_fakes import KEYS, NOW, OTHER, PROGRAM, URL, FakeRelay, token


@pytest.fixture
def relay():
    return FakeRelay()


@pytest.fixture
def clock():
    return {"t": NOW}


@pytest.fixture
def lic(tmp_path, relay, clock):
    return Licence(tmp_path, URL, transport=relay, clock=lambda: clock["t"], keys=KEYS)


async def claimed(lic: Licence) -> Licence:
    await lic.start("owner@example.com")
    await lic.claim("owner@example.com", "12345678", "Bureau")
    return lic


async def test_start_and_claim_use_the_same_claim_id_and_keep_the_key_private(lic, relay, tmp_path):
    await claimed(lic)
    (_, start, _, first), (_, claim, _, second) = relay.calls
    assert (start, claim) == ("/v1/licence/start", "/v1/licence/claim")
    assert first["claim"] == second["claim"] and len(first["claim"]) == 32
    assert second == {
        "email": "owner@example.com",
        "claim": first["claim"],
        "code": "12345678",
        "label": "Bureau",
    }
    stored = tmp_path / "licence" / "key.json"
    assert stat.S_IMODE(stored.stat().st_mode) == 0o600
    status = lic.status()
    assert status["active"] and status["plan"] == "pro" and status["label"] == "Bureau"
    assert "k" * 43 not in json.dumps(status)


async def test_claim_without_start_is_refused(lic):
    with pytest.raises(LicenceError) as err:
        await lic.claim("owner@example.com", "12345678", "Bureau")
    assert err.value.code == "no_claim"


async def test_claim_on_a_free_account_says_a_plan_is_required(lic, relay):
    relay.answer("POST", "/v1/licence/claim", 402, {"code": "plan_required"})
    await lic.start("owner@example.com")
    with pytest.raises(LicenceError) as err:
        await lic.claim("owner@example.com", "12345678", "Bureau")
    assert err.value.code == "plan_required" and not lic.status()["active"]


async def test_refresh_keeps_the_token_and_the_members_it_names(lic, relay):
    await claimed(lic)
    await lic.refresh(["aaaa0001", "aaaa0002", "aaaa0003"])
    method, path, headers, body = relay.calls[-2]
    assert (method, path, headers["authorization"]) == (
        "POST",
        "/v1/licence/token",
        "Bearer " + "k" * 43,
    )
    assert body == {"members": ["aaaa0001", "aaaa0002", "aaaa0003"]}
    assert lic.granted() == frozenset({"aaaa0001", "aaaa0002"})
    assert lic.token_for_answer() == token(["aaaa0001", "aaaa0002"])
    status = lic.status()
    assert status["granted"] == ["aaaa0001", "aaaa0002"] and status["waiting"] == ["aaaa0003"]


async def test_the_daily_token_says_a_newer_version(lic, relay):
    """L'appel quotidien rapporte la dernière version publiée : la console prévient, sans autre
    connexion à Cape Pebble que cet appel (promesse de SECURITY.md)."""
    from nas_agent import __version__

    await claimed(lic)
    await lic.refresh([])
    status = lic.status()
    assert status["version"] == __version__
    assert status["latest"] == "99.0.0" and status["newer"] is True
    relay.latest = __version__
    await lic.refresh([])
    assert lic.status()["newer"] is False
    relay.latest = "not a version"
    await lic.refresh([])
    assert lic.status()["latest"] is None and lic.status()["newer"] is False


async def test_an_expired_token_is_never_given(lic, clock):
    await claimed(lic)
    await lic.refresh(["aaaa0001"])
    clock["t"] = NOW + 15 * 86400
    assert lic.token_for_answer() is None and lic.granted() == frozenset()


async def test_refresh_keeps_a_program_only_if_the_release_key_signed_it(lic, relay):
    await claimed(lic)
    await lic.refresh(["aaaa0001"])
    r = hashlib.sha256(PROGRAM).hexdigest()
    assert lic.program(r) == PROGRAM
    assert lic.current_program() == {"version": "0.4.0", "r": r}


@pytest.mark.parametrize("lie", ["signature", "fingerprint", "key"])
async def test_a_program_that_does_not_verify_is_never_kept(lic, relay, lie):
    if lie == "signature":
        relay.sig = sign_program(PROGRAM, OTHER)
    await claimed(lic)
    answer = await relay("GET", URL + "/v1/licence/program", {}, None)
    body = dict(answer[1])
    if lie == "fingerprint":
        body["r"] = "0" * 64
    if lie == "key":
        body["key"] = "P9"
    relay.answer("GET", "/v1/licence/program", 200, body)
    await lic.refresh(["aaaa0001"])
    assert (
        lic.current_program() is None and lic.program(hashlib.sha256(PROGRAM).hexdigest()) is None
    )
    assert lic.status()["error"] == "program_refused"


async def test_a_relay_failure_keeps_the_last_token(lic, relay):
    await claimed(lic)
    await lic.refresh(["aaaa0001"])
    relay.answer("POST", "/v1/licence/token", 503, None)
    await lic.refresh(["aaaa0001"])
    assert lic.granted() == frozenset({"aaaa0001"}) and lic.status()["error"] == "unavailable"


@pytest.mark.parametrize(
    "body",
    [
        {"token": "x", "granted": [], "waiting": [], "plan": "pro", "nas_limit": 1, "until": NOW},
        {
            "token": {"t": "a", "s": "b"},
            "granted": [],
            "waiting": [],
            "plan": "pro",
            "nas_limit": 1,
            "until": NOW,
        },
        {
            "token": token(["aaaa0001"]),
            "granted": ["../x"],
            "waiting": [],
            "plan": "pro",
            "nas_limit": 1,
            "until": NOW,
        },
        {
            "token": token(["aaaa0001"]),
            "granted": [],
            "waiting": [],
            "plan": "pro",
            "nas_limit": 1,
            "until": "soon",
        },
    ],
)
async def test_a_hostile_token_answer_is_refused(lic, relay, body):
    await claimed(lic)
    await lic.refresh(["aaaa0001"])
    relay.answer("POST", "/v1/licence/token", 200, body)
    await lic.refresh(["aaaa0001"])
    assert lic.granted() == frozenset({"aaaa0001"}) and lic.status()["error"] == "bad_response"


async def test_a_revoked_key_forgets_the_licence(lic, relay):
    await claimed(lic)
    relay.answer("POST", "/v1/licence/token", 401, {"code": "unauthorized"})
    await lic.refresh(["aaaa0001"])
    assert not lic.status()["active"] and lic.token_for_answer() is None


async def test_forget_revokes_at_the_relay_and_erases_everything(lic, relay, tmp_path):
    await claimed(lic)
    await lic.refresh(["aaaa0001"])
    await lic.forget()
    assert relay.calls[-1][:2] == ("DELETE", "/v1/licence")
    assert not (tmp_path / "licence").exists() and not lic.status()["active"]
    assert lic.current_program() is None


async def test_without_a_licence_nothing_is_asked(lic, relay):
    await lic.refresh(["aaaa0001"])
    assert relay.calls == [] and lic.token_for_answer() is None
