"""Le hub et la licence des actions (conception 2026-12-12-actions-payantes, sections 3 et 7) :
sans licence, des textes libres seulement ; avec, des textes qui épinglent le programme des
actions signé, servi par l'adresse de dépôt, et le jeton joint aux ordres."""

from __future__ import annotations

import gzip
import hashlib
import json
import re

from fastapi.testclient import TestClient

from nas_agent.app_factory import build_runtime
from nas_agent.deposit.server import deposit_app
from nas_agent.releveur.text import program_fingerprint, text_fingerprint
from tests.licence_fakes import PROGRAM, FakeRelay, claimed, token
from tests.orders_signer import Signer
from tests.test_hub import add, client_of, deposit, headers, survey_body
from tests.test_orders_hub import hub  # noqa: F401  (fixture)

ACTIONS = hashlib.sha256(PROGRAM).hexdigest()


def r_of(text: str) -> str:
    return re.search(r"^R='([0-9a-f]{64})'$", text, re.MULTILINE).group(1)


def with_actions(c, project, signer):
    return add(c, project, allow=["access.close"], keys=[signer.text_key()])


def test_without_a_licence_a_text_with_actions_is_refused(hub):  # noqa: F811
    project, _pin = hub
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        got = with_actions(c, project, Signer())
        assert got.status_code == 402 and got.json()["code"] == "licence_required"
        assert c.get("/v1/fleet", headers=headers(project)).json()["nas"] == []
        free = add(c, project)
        assert free.status_code == 201 and r_of(free.json()["text"]) == program_fingerprint()


def test_with_a_licence_the_text_pins_the_signed_actions_program(hub):  # noqa: F811
    project, _pin = hub
    runtime = build_runtime(project, licence=claimed(project.data_dir))
    with client_of(runtime) as c:
        got = with_actions(c, project, Signer())
        assert got.status_code == 201
        assert r_of(got.json()["text"]) == ACTIONS
        free = add(c, project)
        assert r_of(free.json()["text"]) == program_fingerprint()


def test_a_full_plan_refuses_one_more_nas_with_actions(hub):  # noqa: F811
    project, _pin = hub
    runtime = build_runtime(project, licence=claimed(project.data_dir))
    with client_of(runtime) as c:
        signer = Signer()
        assert with_actions(c, project, signer).status_code == 201
        assert with_actions(c, project, signer).status_code == 201
        third = with_actions(c, project, signer)
        assert third.status_code == 402 and third.json()["code"] == "licence_full"
        assert len(c.get("/v1/fleet", headers=headers(project)).json()["nas"]) == 2


def test_the_deposit_address_serves_the_verified_actions_program(hub):  # noqa: F811
    project, _pin = hub
    licence = claimed(project.data_dir)
    runtime = build_runtime(project, licence=licence)
    with client_of(runtime) as c:
        assert with_actions(c, project, Signer()).status_code == 201
    app = deposit_app(runtime.deposit_store, runtime.fleet.history_for, licence=licence)
    with TestClient(app) as d:
        got = d.get(f"/v1/program/{ACTIONS}")
        assert got.status_code == 200 and got.content == PROGRAM
        assert d.get(f"/v1/program/{program_fingerprint()}").status_code == 200


def test_orders_leave_with_the_token_of_the_day(hub):  # noqa: F811
    project, _pin = hub
    relay = FakeRelay()
    licence = claimed(project.data_dir, relay)
    runtime = build_runtime(project, licence=licence)
    signer = Signer()
    with client_of(runtime) as c:
        got = with_actions(c, project, signer).json()
        member = got["nas"]["id"]
        enroll = re.search(r"^T='([^']+)'$", got["text"], re.MULTILINE).group(1)
        secret = member.ljust(64, "0")
        fp = text_fingerprint(got["text"])
        body = survey_body()
        body["h"] = fp
        assert deposit(runtime, "survey", body, token=enroll, secret=secret).status_code == 204
        runtime.deposit_store.add_order(
            "o" * 64, '{"x":1}', "{}", "access.close", 2**40, {member: ("queued", None)}, "key"
        )
        app = deposit_app(runtime.deposit_store, runtime.fleet.history_for, licence=licence)
        hd = {"Authorization": f"Fulmar {secret}", "Content-Encoding": "gzip"}
        vitals = {"v": 1, "k": "vitals", "b": "5d0c3e0a-0000", "n": 2, "h": fp, "s": []}
        with TestClient(app) as d:
            answer = d.post(
                "/v1/vitals", content=gzip.compress(json.dumps(vitals).encode()), headers=hd
            )
        assert answer.status_code == 200
        assert answer.json()["licence"] == token([member])
        assert answer.json()["o"]


def test_prepare_refuses_a_nas_the_token_does_not_name(hub):  # noqa: F811
    project, _pin = hub
    relay = FakeRelay()
    runtime = build_runtime(project, licence=claimed(project.data_dir, relay))
    signer = Signer()
    with client_of(runtime) as c:
        got = with_actions(c, project, signer).json()
        member = got["nas"]["id"]
        enroll = re.search(r"^T='([^']+)'$", got["text"], re.MULTILINE).group(1)
        body = survey_body()
        body["h"] = text_fingerprint(got["text"])
        assert (
            deposit(runtime, "survey", body, token=enroll, secret=member.ljust(64, "0")).status_code
            == 204
        )
        relay.answer(
            "POST",
            "/v1/licence/token",
            200,
            {
                "token": token([]),
                "granted": [],
                "waiting": [member],
                "plan": "pro",
                "nas_limit": 0,
                "until": 2**31,
            },
        )
        import asyncio

        asyncio.run(runtime.fleet.refresh_licence())
        got = c.post(
            "/v1/orders/prepare",
            json={"nas": [member], "act": "access.close", "service": "telnet"},
            headers=headers(project),
        ).json()
        assert got["order"] is None and got["refused"] == [{"nas": member, "reason": "licence"}]


def test_the_console_claims_and_removes_a_licence(hub):  # noqa: F811
    project, _pin = hub
    relay = FakeRelay()
    from nas_agent.licence import Licence
    from tests.licence_fakes import KEYS, URL

    runtime = build_runtime(
        project, licence=Licence(project.data_dir, URL, transport=relay, keys=KEYS)
    )
    with client_of(runtime) as c:
        assert c.get("/v1/licence", headers=headers(project)).json()["active"] is False
        assert (
            c.post(
                "/v1/licence/start", json={"email": "owner@example.com"}, headers=headers(project)
            ).status_code
            == 202
        )
        got = c.post(
            "/v1/licence/claim",
            json={"email": "owner@example.com", "code": "12345678", "label": "Bureau"},
            headers=headers(project),
        )
        assert (
            got.status_code == 201
            and got.json()["active"]
            and got.json()["program"]["r"] == ACTIONS
        )
        assert c.delete("/v1/licence", headers=headers(project)).status_code == 204
        assert c.get("/v1/licence", headers=headers(project)).json()["active"] is False


def test_only_the_console_handles_the_licence(hub):  # noqa: F811
    project, _pin = hub
    runtime = build_runtime(project, licence=claimed(project.data_dir))
    with client_of(runtime) as c:
        _info, api = runtime.tokens.create("outil", ["fleet:manage"])
        hd = {"Authorization": f"Bearer {api}"}
        assert c.get("/v1/licence", headers=hd).status_code == 403
        assert c.delete("/v1/licence", headers=hd).status_code == 403


def test_licence_refusals_are_said_in_words():
    from nas_agent.orders import reason_text

    assert "Perso" in reason_text("licence", "fr") and "Pro" in reason_text("licence", "en")
    assert "place" in reason_text("licence:nas", "fr") and "place" in reason_text(
        "licence:nas", "en"
    )
    assert "expiré" in reason_text("licence:time", "fr") and "expired" in reason_text(
        "licence:time", "en"
    )
