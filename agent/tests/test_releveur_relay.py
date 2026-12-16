"""Le releveur en mode relais (conception 2026-12-13-depot-par-le-relais) : son texte a une boîte
(B) et aucun épinglage ; il scelle chaque dépôt pour la clé du moteur (signée par M), le dépose au
relais, et ouvre les réponses du moteur, signées par M."""

from __future__ import annotations

import gzip
import json

import pytest

from nas_agent import relaydrop, update
from nas_agent.releveur import releveur as rv

BOX = "b0" * 16
SECRET = "5e" * 32


@pytest.fixture
def nas(tmp_path, monkeypatch):
    """Un NAS relié par le relais, le relais remplacé par un faux qui garde ce qu'on lui donne."""
    hub_dir = tmp_path / "hub"
    record = relaydrop.drop_key_record(hub_dir)
    m = update.hub_public_key(hub_dir)
    keep = tmp_path / "keep"
    monkeypatch.setattr(rv, "K", f"{keep}/")
    monkeypatch.setattr(
        rv, "C", {"H": "api.nasrelay.com:443", "P": "", "B": BOX, "M": m, "T": "t" * 43}
    )
    monkeypatch.setattr(rv, "BOOT", "5d0c3e0a-0000", raising=False)
    monkeypatch.setattr(rv, "F", "ab" * 32, raising=False)
    monkeypatch.setattr(rv, "DROP", {})
    relay = {"posted": [], "answers": [], "record": record, "status": 200}

    def get(path):
        assert path == f"/v1/drop/{BOX}/key"
        return 200, relay["record"]

    def post(path, obj):
        assert path == f"/v1/drop/{BOX}"
        relay["posted"].append(obj)
        return relay["status"], {"a": relay.pop("answers") if relay.get("answers") else []}

    monkeypatch.setattr(rv, "relay_get", get)
    monkeypatch.setattr(rv, "relay_post", post)
    return {"hub": hub_dir, "relay": relay, "m": m}


def test_relay_mode_is_read_from_the_text(nas):
    assert rv.relay_mode()
    rv.C["B"] = ""
    assert not rv.relay_mode()


def test_a_deposit_is_sealed_for_the_hub_and_opens_there(nas):
    code, data = rv.send("vitals", {"s": []}, SECRET, True)
    assert code == 204 and data == b""
    posted = nas["relay"]["posted"][0]
    assert posted["k"] == "vitals" and SECRET not in json.dumps(posted)
    head, body = relaydrop.open_deposit(nas["hub"], BOX, posted["e"])
    assert head["k"] == "vitals" and head["a"] == SECRET and head["e"] == "t" * 43
    assert json.loads(gzip.decompress(body))["s"] == []
    # La clé publique du NAS voyage dans l'en-tête : le moteur lui répond avec.
    assert head["n"] == rv.drop_public()


def test_a_hub_key_not_signed_by_m_stops_the_deposit(nas):
    nas["relay"]["record"] = relaydrop.drop_key_record(nas["hub"].parent / "other")
    rv.DROP.clear()
    code, _data = rv.send("vitals", {"s": []}, SECRET, False)
    assert code == 0 and nas["relay"]["posted"] == []


def answer_to_last(nas, answer: dict) -> None:
    """La réponse du moteur au dernier dépôt, son numéro compris, laissée au relais."""
    head, _ = relaydrop.open_deposit(nas["hub"], BOX, nas["relay"]["posted"][-1]["e"])
    body = json.dumps({**answer, "q": head["q"]}).encode()
    nas["relay"]["answers"] = [relaydrop.seal_answer(nas["hub"], BOX, rv.drop_public(), body)]


def test_the_hub_answer_comes_back_opened(nas):
    answer = {"o": [], "u": {"n": 4001}}
    rv.send("vitals", {"s": []}, SECRET, False)
    answer_to_last(nas, answer)
    code, data = rv.send("vitals", {"s": []}, SECRET, False)
    assert code == 200 and {k: v for k, v in json.loads(data).items() if k != "q"} == answer


def test_a_refusal_from_the_hub_is_its_status(nas):
    rv.send("vitals", {"s": []}, SECRET, False)
    answer_to_last(nas, {"c": 401})
    code, _data = rv.send("vitals", {"s": []}, SECRET, False)
    assert code == 401


def test_a_forged_answer_is_ignored(nas, tmp_path):
    other = tmp_path / "other"
    sealed = relaydrop.seal_answer(other, BOX, rv.drop_public(), b'{"c": 401}')
    nas["relay"]["answers"] = [sealed]
    code, _data = rv.send("vitals", {"s": []}, SECRET, False)
    assert code == 204


def test_the_relay_refusing_is_said(nas):
    nas["relay"]["status"] = 402
    code, _data = rv.send("vitals", {"s": []}, SECRET, False)
    assert code == 402


def test_the_nas_key_is_kept_private(nas, tmp_path):
    first = rv.drop_public()
    rv.DROP.clear()
    assert rv.drop_public() == first
    import os
    import stat

    assert stat.S_IMODE(os.stat(tmp_path / "keep" / "drop").st_mode) == 0o600


def test_vitals_go_every_two_minutes_by_the_relay(nas):
    assert rv.vitals_batch() == 24
    rv.C["B"] = ""
    assert rv.vitals_batch() == 6


def test_an_old_answer_replayed_by_the_relay_is_ignored(nas):
    """Chaque réponse porte le numéro tiré pour un dépôt récent de ce NAS, et ne sert qu'une fois :
    le relais ne peut pas rejouer un ancien refus pour faire taire le NAS."""
    rv.send("vitals", {"s": []}, SECRET, False)
    head, _ = relaydrop.open_deposit(nas["hub"], BOX, nas["relay"]["posted"][-1]["e"])
    sealed = relaydrop.seal_answer(
        nas["hub"], BOX, rv.drop_public(), json.dumps({"c": 401, "q": head["q"]}).encode()
    )
    nas["relay"]["answers"] = [sealed]
    assert rv.send("vitals", {"s": []}, SECRET, False)[0] == 401
    nas["relay"]["answers"] = [sealed]  # la même, rejouée
    assert rv.send("vitals", {"s": []}, SECRET, False)[0] == 204
    unbound = relaydrop.seal_answer(nas["hub"], BOX, rv.drop_public(), b'{"c": 401}')
    nas["relay"]["answers"] = [unbound]  # sans numéro
    assert rv.send("vitals", {"s": []}, SECRET, False)[0] == 204
