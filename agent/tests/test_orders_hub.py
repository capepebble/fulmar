"""Les ordres signés au hub : préparer, vérifier, mettre en attente (plan
2026-12-12-ecritures-ordre-signe, tâche 6)."""

from __future__ import annotations

import asyncio
import hashlib
import json
import re
import time
from dataclasses import replace

import pytest

from nas_agent.app_factory import build_runtime
from nas_agent.orders import READER
from nas_agent.releveur import protocol as rv
from tests.licence_fakes import FakeRelay, claimed
from tests.orders_signer import Signer
from tests.test_hub import (
    CIDR,
    add,
    client_of,
    deposit,
    headers,
    member_headers,
    survey_body,
)
from tests.test_releveur_program import _certificate

UPDATE = "7.2.2-72806 Update 3"


def licensed(project):
    """Un hub qui a une licence Pro (faux relais, cinquante places) : ses textes permettent des
    actions (conception 2026-12-12-actions-payantes)."""
    return build_runtime(project, licence=claimed(project.data_dir, FakeRelay(places=50)))


@pytest.fixture
def hub(settings, tmp_path):
    """Le hub de `tests/test_hub.py`, sur son propre certificat de dépôt."""
    cert, _key, pin = _certificate(tmp_path)
    return replace(
        settings,
        hub=True,
        console_token_file=tmp_path / "shared" / "console-token",
        console_cidrs=[CIDR],
        public_hosts=["agent"],
        deposit_cert=cert,
    ), pin


def with_dsm_update(body: dict) -> dict:
    """Le relevé du NAS d'essai, avec une mise à jour de DSM proposée."""
    for entry in body["r"]:
        if entry[0] == "Core.Upgrade.Server" and entry[1] == "check":
            entry[5] = {"update": {"available": True, "version": UPDATE, "rss_result": "success"}}
    return body


def writer(c, runtime, project, signer, allow=("access.close",), body=None):
    """Un NAS relié par un texte qui permet `allow` à la clé de `signer`, son relevé déposé."""
    got = add(c, project, allow=list(allow), keys=[signer.text_key()]).json()
    member_id = got["nas"]["id"]
    token = re.search(r"^T='([^']+)'$", got["text"], re.MULTILINE).group(1)
    secret = f"{member_id}".ljust(64, "0")
    assert (
        deposit(runtime, "survey", body or survey_body(), token=token, secret=secret).status_code
        == 204
    )
    return member_id


def prepare(c, project, **body):
    return c.post("/v1/orders/prepare", json=body, headers=headers(project))


def submit(c, project, order: str, asr: dict):
    return c.post("/v1/orders", json={"order": order, "asr": asr}, headers=headers(project))


def test_prepare_reads_versions_from_the_latest_survey(hub):
    project, _pin = hub
    signer = Signer()
    runtime = licensed(project)
    with client_of(runtime) as c:
        nas = writer(
            c,
            runtime,
            project,
            signer,
            ("dsm.update", "access.close"),
            with_dsm_update(survey_body()),
        )
        r = prepare(c, project, act="dsm.update", nas=[nas])
        assert r.status_code == 200, r.text
        got = r.json()
        order = json.loads(got["order"])
        assert order["act"] == "dsm.update" and order["args"] == {nas: UPDATE}
        assert order["na"] - order["nb"] == 600 and order["ack"] == []
        assert got["challenge"] == rv.b64e(hashlib.sha256(got["order"].encode()).digest())
        assert got["plan"] == [{"nas": nas, "args": UPDATE}] and got["refused"] == []
        assert rv.canon(order) == got["order"].encode()
        # Le NAS d'essai a SSH ouvert et Telnet fermé.
        assert json.loads(
            prepare(c, project, act="access.close", nas=[nas], service="ssh").json()["order"]
        )["args"] == {nas: "ssh"}
        closed = prepare(c, project, act="access.close", nas=[nas], service="telnet").json()
        assert closed["order"] is None and closed["refused"] == [
            {"nas": nas, "reason": "nothing_to_do"}
        ]


def test_prepare_packages_takes_the_available_versions(hub):
    project, _pin = hub
    signer = Signer()
    runtime = licensed(project)
    with client_of(runtime) as c:
        nas = writer(c, runtime, project, signer, ("packages.update",))
        env = asyncio.run(
            runtime.fleet.runtimes()[nas].engine.run(
                "packages.list", {}, READER, channel="internal", client_ip=None
            )
        )
        expected = sorted(
            [p["id"], p["available_version"]]
            for p in env.data["packages"]
            if p["update_available"] and p["id"] and p["available_version"]
        )
        got = prepare(c, project, act="packages.update", nas=[nas]).json()
        if expected:
            assert json.loads(got["order"])["args"] == {nas: expected}
        else:
            assert got["refused"] == [{"nas": nas, "reason": "nothing_to_do"}]


def with_package_updates(body: dict, *ids: str) -> dict:
    """Le relevé du NAS d'essai, où ces paquets ont une mise à jour."""
    for entry in body["r"]:
        if entry[:2] == ["Core.Package.Server", "list"]:
            entry[5] = {
                "packages": [
                    {"id": i, "version": "99.0-1", "beta": False, "source": "syno"} for i in ids
                ]
            }
    return body


def test_a_package_that_just_failed_goes_last(hub):
    """Le NAS s'arrête au premier échec : un paquet que DSM refuse, en tête de liste, empêchait
    tous les suivants d'être mis à jour, à chaque fois (vu le 2026-12-23)."""
    project, _pin = hub
    signer = Signer()
    runtime = licensed(project)
    with client_of(runtime) as c:
        body = survey_body()
        installed = next(e[5] for e in body["r"] if e[:2] == ["Core.Package", "list"])
        first, second, third = sorted(p["id"] for p in installed["packages"])[:3]
        body = with_package_updates(body, first, second, third)
        nas = writer(c, runtime, project, signer, ("packages.update",), body=body)

        def order_of():
            got = prepare(c, project, act="packages.update", nas=[nas]).json()
            assert got["order"], got["refused"]
            return got["order"], [p[0] for p in json.loads(got["order"])["args"][nas]]

        raw, asked = order_of()
        assert asked == [first, second, third]
        assert submit(c, project, raw, signer.sign(raw.encode())).status_code == 200
        order_id = rv.order_id(raw.encode())
        runtime.fleet.deposits.outcome(nas, order_id, "failed", None, f"version:{first}")
        assert order_of()[1] == [second, third, first]
        # Ce qu'on demandait se relit avec l'issue : la console dit lesquels n'ont pas été essayés.
        (row,) = c.get("/v1/orders", headers=headers(project)).json()["orders"]
        (target,) = row["targets"]
        assert target["detail"] == f"version:{first}"
        assert [p[0] for p in target["args"]] == asked
        assert target["updated"] >= row["created"]


def test_prepare_refuses_a_nas_whose_text_does_not_allow_the_act(hub):
    project, _pin = hub
    signer = Signer()
    runtime = licensed(project)
    with client_of(runtime) as c:
        nas = writer(c, runtime, project, signer, ("packages.update",))
        reader = add(c, project).json()["nas"]["id"]
        got = prepare(
            c, project, act="access.close", nas=[nas, reader, "ffff0000"], service="ssh"
        ).json()
        assert got["order"] is None
        assert {(r["nas"], r["reason"]) for r in got["refused"]} == {
            (nas, "not_allowed"),
            (reader, "not_writer"),
            ("ffff0000", "not_found"),
        }


def test_submit_queues_a_well_signed_order(hub):
    project, _pin = hub
    signer = Signer()
    runtime = licensed(project)
    with client_of(runtime) as c:
        nas = writer(c, runtime, project, signer)
        prepared = prepare(c, project, act="access.close", nas=[nas], service="ssh").json()
        asr = signer.sign(prepared["order"].encode())
        r = submit(c, project, prepared["order"], asr)
        assert r.status_code == 200, r.text
        got = r.json()
        assert got["id"] == rv.order_id(prepared["order"].encode())
        assert got["queued"] == [nas] and got["refused"] == []
        listed = c.get("/v1/orders", headers=headers(project)).json()["orders"]
        assert listed[0]["id"] == got["id"] and listed[0]["act"] == "access.close"
        (target,) = listed[0]["targets"]
        assert target.pop("updated") >= listed[0]["created"]
        assert target == {
            "nas": nas,
            "state": "queued",
            "code": None,
            "detail": None,
            "args": "ssh",
        }


def test_the_monthly_report_counts_the_orders_a_nas_carried_out(hub):
    project, _pin = hub
    signer = Signer()
    runtime = licensed(project)
    with client_of(runtime) as c:
        nas = writer(c, runtime, project, signer)
        prepared = prepare(c, project, act="access.close", nas=[nas], service="ssh").json()
        submit(c, project, prepared["order"], signer.sign(prepared["order"].encode()))

        def orders():
            r = c.get(f"/nas/{nas}/v1/report/month", headers=member_headers(project, nas))
            assert r.status_code == 200, r.text
            return r.json()["data"]["fulmar"]["orders"]

        assert orders() == []
        store = runtime.fleet.deposits
        with store._lock:
            store._conn.execute("UPDATE order_target SET state = 'done'")
        assert orders() == [{"op": "access.close", "count": 1}]


def test_submit_refuses_per_nas_when_the_key_is_not_in_that_text(hub):
    project, _pin = hub
    mine, other = Signer(), Signer()
    runtime = licensed(project)
    with client_of(runtime) as c:
        a = writer(c, runtime, project, mine)
        b = writer(c, runtime, project, other)
        prepared = prepare(c, project, act="access.close", nas=[a, b], service="ssh").json()
        got = submit(c, project, prepared["order"], mine.sign(prepared["order"].encode())).json()
        assert got["queued"] == [a] and got["refused"] == [{"nas": b, "reason": "signature"}]


def test_a_key_removed_in_the_console_is_refused_by_the_hub(hub):
    project, _pin = hub
    signer = Signer()
    runtime = licensed(project)
    with client_of(runtime) as c:
        nas = writer(c, runtime, project, signer)
        c.post(
            "/v1/fleet/revoked-keys", json={"raw": rv.b64e(signer.raw)}, headers=headers(project)
        )
        prepared = prepare(c, project, act="access.close", nas=[nas], service="ssh").json()
        got = submit(c, project, prepared["order"], signer.sign(prepared["order"].encode())).json()
        assert got["queued"] == [] and got["refused"] == [{"nas": nas, "reason": "revoked"}]


def test_replayed_submission_is_refused(hub):
    project, _pin = hub
    signer = Signer()
    runtime = licensed(project)
    with client_of(runtime) as c:
        nas = writer(c, runtime, project, signer)
        prepared = prepare(c, project, act="access.close", nas=[nas], service="ssh").json()
        asr = signer.sign(prepared["order"].encode())
        assert submit(c, project, prepared["order"], asr).json()["queued"] == [nas]
        again = submit(c, project, prepared["order"], asr)
        assert again.status_code == 409


def test_submit_refuses_an_order_the_console_did_not_sign_well(hub):
    project, _pin = hub
    signer = Signer()
    runtime = licensed(project)
    with client_of(runtime) as c:
        nas = writer(c, runtime, project, signer)
        assert submit(c, project, "{not json", signer.sign(b"{not json")).status_code == 400
        assert submit(c, project, "{not json", {}).status_code == 422
        prepared = prepare(c, project, act="access.close", nas=[nas], service="ssh").json()
        asr = signer.sign(prepared["order"].encode(), uv=False)
        got = submit(c, project, prepared["order"], asr).json()
        assert got["refused"] == [{"nas": nas, "reason": "authenticator"}]


def test_queued_orders_survive_a_restart(hub):
    project, _pin = hub
    signer = Signer()
    runtime = licensed(project)
    with client_of(runtime) as c:
        nas = writer(c, runtime, project, signer)
        prepared = prepare(c, project, act="access.close", nas=[nas], service="ssh").json()
        oid = submit(c, project, prepared["order"], signer.sign(prepared["order"].encode())).json()[
            "id"
        ]
    again = licensed(project)
    with client_of(again) as c:
        listed = c.get("/v1/orders", headers=headers(project)).json()["orders"]
        assert [o["id"] for o in listed] == [oid]
        assert again.fleet.deposits.queued_for(nas, now=listed[0]["created"] + 1)[0][0] == oid


def test_an_api_token_cannot_submit_an_order(hub):
    project, _pin = hub
    signer = Signer()
    runtime = licensed(project)
    with client_of(runtime) as c:
        nas = writer(c, runtime, project, signer)
        prepared = prepare(c, project, act="access.close", nas=[nas], service="ssh").json()
        _info, raw = runtime.tokens.create("outil", ["fleet:manage", "system:read"])
        hd = {"Authorization": f"Bearer {raw}"}
        body = {"order": prepared["order"], "asr": signer.sign(prepared["order"].encode())}
        assert c.post("/v1/orders", json=body, headers=hd).status_code == 403
        assert (
            c.post(
                "/v1/orders/prepare", json={"act": "access.close", "nas": [nas]}, headers=hd
            ).status_code
            == 403
        )


@pytest.mark.parametrize(
    "body",
    [
        {"act": "reboot", "nas": ["abcd1234"]},
        {"act": "access.close", "nas": []},
        {"act": "access.close", "nas": ["NOTHEX00"]},
        {"act": "access.close", "nas": ["abcd1234"], "service": "http"},
        {"act": "access.close", "nas": ["abcd1234"], "extra": 1},
    ],
)
def test_prepare_refuses_bad_values(hub, body):
    project, _pin = hub
    with client_of(licensed(project)) as c:
        assert prepare(c, project, **body).status_code in (400, 422)


def test_failure_outcome_sends_an_alert(hub):
    """Une issue « failed » ou « refused » rendue par un NAS part en alerte, en anglais et en
    français, par le service d'alertes de ce NAS."""
    from nas_agent.orders import outcome_event

    failed = outcome_event("dsm.update", "failed", 4501, "not_offered", "fr")
    assert failed["ring"] is True and failed["level"] == "critical"
    assert "mise à jour de DSM" in failed["title"] and "4501" in failed["observed"]
    refused = outcome_event("access.close", "refused", None, "time", "en")
    assert refused["level"] == "warning" and "refused" in refused["title"]
    assert "clock" in refused["observed"]
    assert outcome_event("access.close", "done", None, "", "en") is None


def test_queued_orders_of_a_revoked_key_are_not_delivered(hub):
    """Revue de sécurité du 2026-12-12 : une clé retirée de la console après l'envoi d'un ordre
    encore en attente l'annule aussitôt ; il ne part pas au NAS."""
    project, _pin = hub
    signer = Signer()
    runtime = licensed(project)
    with client_of(runtime) as c:
        nas = writer(c, runtime, project, signer)
        prepared = prepare(c, project, act="access.close", nas=[nas], service="ssh").json()
        submit(c, project, prepared["order"], signer.sign(prepared["order"].encode()))
        c.post(
            "/v1/fleet/revoked-keys", json={"raw": rv.b64e(signer.raw)}, headers=headers(project)
        )
        store = runtime.fleet.deposits
        assert store.deliver(nas, store.active_text(nas)) == []
        target = c.get("/v1/orders", headers=headers(project)).json()["orders"][0]["targets"][0]
        assert (target["state"], target["detail"]) == ("refused", "revoked")


def test_reasons_with_a_detail_are_said_in_both_languages():
    from nas_agent.orders import reason_text

    assert reason_text("not_offered:TextEditor", "fr") == (
        "Synology ne propose pas cette version à ce NAS (TextEditor)"
    )
    assert reason_text("warning:4556:Hyper Backup is running", "en") == (
        "DSM warns before the action (4556: Hyper Backup is running): accept it by signing again"
    )
    assert reason_text("blocked:Not enough space", "fr") == "DSM refuse l'action : Not enough space"
    assert reason_text("blocked:", "en") == "DSM refuses the action"
    assert reason_text("time", "en").startswith("the NAS clock")
    assert reason_text("strange", "fr") == "strange"


def test_prepare_reads_the_latest_survey_not_a_cached_answer(hub):
    """Trouvé sur le NAS d'essai le 2026-12-12 : l'état des accès était gardé cinq minutes en
    cache, et Telnet rouvert restait « rien à faire »."""
    from nas_agent.deposit.model import parse_survey

    project, _pin = hub
    signer = Signer()
    runtime = licensed(project)
    with client_of(runtime) as c:
        nas = writer(c, runtime, project, signer)
        closed = prepare(c, project, act="access.close", nas=[nas], service="telnet").json()
        assert closed["refused"] == [{"nas": nas, "reason": "nothing_to_do"}]
        body = survey_body(seq=2)
        for entry in body["r"]:
            if entry[0] == "Core.Terminal" and entry[1] == "get":
                entry[5] = dict(entry[5], enable_telnet=True)
        store = runtime.fleet.deposits
        store._clock = lambda: time.time() + 120  # le relevé suivant, deux minutes plus tard
        assert store.accept(nas, parse_survey(body)) == 204
        opened = prepare(c, project, act="access.close", nas=[nas], service="telnet").json()
        assert json.loads(opened["order"])["args"] == {nas: "telnet"}
