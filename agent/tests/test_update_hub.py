"""Le hub propose une mise à jour signée à ses NAS (conception 2026-12-13-mise-a-jour-signee,
section 6) : il la garde par NAS, la joint aux réponses des dépôts tant que le NAS ne la tourne pas,
et dit lesquels sont à jour."""

from __future__ import annotations

import json
import re
from dataclasses import replace

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from nas_agent import update
from nas_agent.app_factory import build_runtime
from nas_agent.deposit.model import parse_vitals
from nas_agent.releveur import releveur as rv
from nas_agent.releveur import signing
from nas_agent.releveur.text import program_fingerprint
from tests.orders_signer import Signer
from tests.test_hub import CIDR, add, client_of, deposit, headers, survey_body
from tests.test_releveur_program import _certificate

RELEASE = Ed25519PrivateKey.from_private_bytes(bytes(range(7, 39)))
NUMBER = signing.version_number("9.9.9")


@pytest.fixture
def hub(settings, tmp_path, monkeypatch):
    """Un hub dont le programme libre est signé par une clé de publication d'essai."""
    cert, _key, _pin = _certificate(tmp_path)
    monkeypatch.setenv("FULMAR_RELEASE_KEYS", f"P1:{signing.public_key(RELEASE)}")
    sha = program_fingerprint()
    signatures = tmp_path / "signatures.json"
    signatures.write_text(
        json.dumps(
            {
                sha: {
                    "version": "9.9.9",
                    "n": NUMBER,
                    "k": "P1",
                    "s": signing.sign_update(NUMBER, sha, RELEASE),
                }
            }
        )
    )
    monkeypatch.setattr(update, "SIGNATURES", signatures)
    project = replace(
        settings,
        hub=True,
        console_token_file=tmp_path / "shared" / "console-token",
        console_cidrs=[CIDR],
        public_hosts=["agent"],
        deposit_cert=cert,
    )
    return project, sha


def linked(c, runtime, project, **body):
    """Un NAS relié (texte collé, relevé déposé) : son identifiant, son texte et son secret."""
    got = add(c, project, **body).json()
    member = got["nas"]["id"]
    token = re.search(r"^T='([^']+)'$", got["text"], re.MULTILINE).group(1)
    secret = member.ljust(64, "0")
    assert deposit(runtime, "survey", survey_body(), token=token, secret=secret).status_code == 204
    return member, got["text"], secret


def later(runtime):
    """Le dépôt des constantes suivant, plus de dix secondes après (sinon 429)."""
    runtime.deposit_store._conn.execute("UPDATE member SET vitals_at = vitals_at - 60")


def vitals(seq, program=None, refusal=None):
    body = {"v": 1, "k": "vitals", "b": "5d0c3e0a-0000", "n": seq, "h": "ab" * 32, "s": []}
    if program is not None:
        body["p"] = program
    if refusal is not None:
        body["u"] = refusal
    return body


def test_vitals_carry_the_running_program_and_a_refusal():
    got = parse_vitals(vitals(1, program=[4000, "c" * 64], refusal=[4001, "d" * 64, "hub"]))
    assert got.program == (4000, "c" * 64)
    assert got.update_refusal == (4001, "d" * 64, "hub")
    assert parse_vitals(vitals(1)).program is None


@pytest.mark.parametrize(
    "bad", [{"p": [True, "c" * 64]}, {"p": [1, "xyz"]}, {"u": [1, "d" * 64, "x" * 40]}, {"p": "no"}]
)
def test_badly_shaped_program_fields_are_refused(bad):
    from nas_agent.deposit.model import Invalid

    with pytest.raises(Invalid):
        parse_vitals({**vitals(1), **bad})


def test_a_free_nas_is_offered_the_signed_program_and_accepts_it(hub, monkeypatch):
    project, sha = hub
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        member, text, secret = linked(c, runtime, project)
        listed = c.get("/v1/updates", headers=headers(project)).json()
        assert listed["members"][0]["nas"] == member
        assert listed["members"][0]["target"] == {"version": "9.9.9", "n": NUMBER, "r": sha}
        prepared = c.post("/v1/updates/prepare", json={"nas": [member]}, headers=headers(project))
        assert prepared.json()["direct"] == [member] and prepared.json()["order"] is None
        done = c.post("/v1/updates", json={"nas": [member]}, headers=headers(project))
        assert done.status_code == 200, done.text
        assert done.json()["offered"] == [member]
        answer = deposit(runtime, "vitals", vitals(2, program=[4000, "c" * 64]), secret=secret)
        assert answer.status_code == 200
        offer = answer.json()
        values = dict(re.findall(r"^([HPTIAKMR])='([^']*)'$", text, re.MULTILINE))
        keys = signing.release_keys()
        why = rv.check_update(offer["u"], offer["m"], member, keys, values["M"], 4000, "c" * 64)
        assert why == ""
        state = c.get("/v1/updates", headers=headers(project)).json()["members"][0]
        assert state["state"] == "offered"
        # Le NAS tourne la mise à jour : plus rien n'est joint, il est à jour.
        later(runtime)
        answer = deposit(runtime, "vitals", vitals(3, program=[NUMBER, sha]), secret=secret)
        assert answer.status_code == 204
        state = c.get("/v1/updates", headers=headers(project)).json()["members"][0]
        assert state["state"] == "current" and state["running"] == {"n": NUMBER, "r": sha}


def test_a_refused_update_is_said_and_not_offered_again(hub):
    project, sha = hub
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        member, _text, secret = linked(c, runtime, project)
        c.post("/v1/updates", json={"nas": [member]}, headers=headers(project))
        refusal = [NUMBER, sha, "release"]
        # Le refus est retenu avec le dépôt qui le porte : la réponse ne repropose rien.
        answer = deposit(runtime, "vitals", vitals(2, refusal=refusal), secret=secret)
        assert answer.status_code == 204
        later(runtime)
        answer = deposit(runtime, "vitals", vitals(3), secret=secret)
        assert answer.status_code == 204
        state = c.get("/v1/updates", headers=headers(project)).json()["members"][0]
        assert state["state"] == "refused" and state["reason"] == "release"


def test_without_a_signed_program_nothing_is_offered(hub, tmp_path, monkeypatch):
    project, _sha = hub
    monkeypatch.setattr(update, "SIGNATURES", tmp_path / "absent.json")
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        member, _text, _secret = linked(c, runtime, project)
        prepared = c.post("/v1/updates/prepare", json={"nas": [member]}, headers=headers(project))
        assert prepared.json()["refused"] == [{"nas": member, "reason": "no_update"}]
        done = c.post("/v1/updates", json={"nas": [member]}, headers=headers(project))
        assert done.json()["offered"] == []


def test_a_nas_with_passkeys_needs_a_signed_order(hub):
    from tests.test_orders_hub import licensed

    project, _sha = hub
    signer = Signer()
    runtime = licensed(project)
    with client_of(runtime) as c:
        member, _text, secret = linked(
            c, runtime, project, allow=["access.close"], keys=[signer.text_key()]
        )
        # Le texte qui permet des actions épingle le programme des actions : sa mise à jour
        # demande la signature de mise à jour que le relais joint au programme.
        prepared = c.post("/v1/updates/prepare", json={"nas": [member]}, headers=headers(project))
        got = prepared.json()
        assert got["direct"] == [] and got["refused"] == []
        assert got["keys"] == [member]
        refused = c.post("/v1/updates", json={"nas": [member]}, headers=headers(project)).json()
        assert refused["refused"] == [{"nas": member, "reason": "order_required"}]
        asr = signer.sign(got["order"].encode())
        body = {"nas": [member], "order": got["order"], "asr": asr}
        done = c.post("/v1/updates", json=body, headers=headers(project)).json()
        assert done["offered"] == [member]
        answer = deposit(runtime, "vitals", vitals(2, program=[4000, "c" * 64]), secret=secret)
        assert answer.json()["ua"]["order"] == got["order"]


def test_only_the_console_offers_updates(hub):
    project, _sha = hub
    runtime = build_runtime(project)
    with client_of(runtime) as c:
        member, _text, _secret = linked(c, runtime, project)
        r = c.post("/v1/updates", json={"nas": [member]})
        assert r.status_code in (401, 403)


def test_test_signatures_file_is_read_from_the_environment(tmp_path, monkeypatch, caplog):
    """`FULMAR_UPDATE_SIGNATURES` (essais seulement) remplace les signatures publiées."""
    monkeypatch.setenv("FULMAR_RELEASE_KEYS", f"P1:{signing.public_key(RELEASE)}")
    sha = "e" * 64
    path = tmp_path / "sig.json"
    path.write_text(
        json.dumps(
            {
                sha: {
                    "version": "9.9.9",
                    "n": NUMBER,
                    "k": "P1",
                    "s": signing.sign_update(NUMBER, sha, RELEASE),
                }
            }
        )
    )
    monkeypatch.setattr(update, "SIGNATURES", tmp_path / "absent.json")
    assert update.free_signature(sha) is None
    monkeypatch.setenv("FULMAR_UPDATE_SIGNATURES", str(path))
    assert update.free_signature(sha)["n"] == NUMBER
    assert "for tests only" in caplog.text


def test_a_text_pinning_an_older_signed_program_stays_current(hub, tmp_path):
    """Après une mise à jour signée, le texte collé épingle toujours l'ancien programme : ce n'est
    pas un texte à recoller. La console ne dit « autre version » que pour un autre chargeur."""
    from nas_agent.releveur.text import current_text_fingerprint

    project, _sha = hub
    older, number = "1" * 64, signing.version_number("9.9.8")
    signed = json.loads(update.SIGNATURES.read_text())
    signed[older] = {
        "version": "9.9.8",
        "n": number,
        "k": "P1",
        "s": signing.sign_update(number, older, RELEASE),
    }
    update.SIGNATURES.write_text(json.dumps(signed))
    runtime = build_runtime(project)
    known = runtime.fleet.text_fingerprints()
    assert current_text_fingerprint(older) in known
    assert current_text_fingerprint("2" * 64) not in known


def test_a_signed_order_does_not_carry_other_nas(hub):
    """Une demande avec un ordre signé (NAS à clés d'accès) ne fait pas passer, au passage, un NAS
    sans clé : celui-là demande sa propre demande, confirmée dans la console."""
    from tests.test_orders_hub import licensed

    project, _sha = hub
    signer = Signer()
    runtime = licensed(project)
    with client_of(runtime) as c:
        keyed, _t, _s = linked(
            c, runtime, project, allow=["access.close"], keys=[signer.text_key()]
        )
        free, _t2, _s2 = linked(c, runtime, project, name="Libre")
        got = c.post("/v1/updates/prepare", json={"nas": [keyed]}, headers=headers(project)).json()
        asr = signer.sign(got["order"].encode())
        body = {"nas": [keyed, free], "order": got["order"], "asr": asr}
        done = c.post("/v1/updates", json=body, headers=headers(project)).json()
        assert done["offered"] == [keyed]
        assert {"nas": free, "reason": "order_scope"} in done["refused"]


def test_signatures_are_checked_once_per_published_list(hub, monkeypatch):
    """Chaque affichage du parc et chaque passage des contrôles les revérifiaient toutes, et
    relisaient le fichier autant de fois qu'il a de programmes (revue du 2026-12-23)."""
    calls = []
    real = update.verify_update
    monkeypatch.setattr(update, "verify_update", lambda *a: (calls.append(a), real(*a))[1])
    update._verified.cache_clear()
    first = update.signed_free_programs()
    assert first and len(calls) == len(json.loads(update.SIGNATURES.read_text()))
    assert update.signed_free_programs() == first
    assert update.free_signature(first[0])["n"] == NUMBER
    assert len(calls) == len(first)
