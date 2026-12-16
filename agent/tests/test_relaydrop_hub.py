"""Le moteur relève les boîtes du relais (conception 2026-12-13-depot-par-le-relais, section 4) :
un NAS relié par le relais dépose chez nous, le moteur ouvre, passe par la même porte que les
dépôts directs, et laisse sa réponse scellée pour le NAS."""

from __future__ import annotations

import asyncio
import base64
import gzip
import json
import os
import re

from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from nas_agent.app_factory import build_runtime
from nas_agent.relaypull import RelayDrop
from nas_agent.releveur import releveur as rv
from tests.licence_fakes import FakeRelay, claimed
from tests.test_hub import add, client_of, headers, survey_body
from tests.test_update_hub import hub  # noqa: F401


def b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


class Nas:
    """Un NAS relié par le relais, tel que le releveur s'y prend : sa paire X25519, son secret."""

    def __init__(self, text: str):
        self.values = dict(re.findall(r"^([HPTIAKMBR])='([^']*)'$", text, re.MULTILINE))
        self.key = X25519PrivateKey.generate()
        self.pub = b64(self.key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw))
        self.secret = self.values["I"].ljust(64, "0")
        self.enrolled = False

    def envelope(self, relay: FakeRelay, kind: str, body: dict) -> None:
        hub_x = rv.drop_hub_key(self.values["M"], relay.drop_record)
        assert hub_x is not None, "la clé du moteur doit être signée par sa clé M"
        head = {
            "k": kind,
            "a": self.secret,
            "e": "" if self.enrolled else self.values["T"],
            "n": self.pub,
            "q": b64(os.urandom(16)),
        }
        self.enrolled = True
        env = rv.drop_seal(hub_x, self.values["B"], head, gzip.compress(json.dumps(body).encode()))
        relay.envelopes.append(
            {
                "id": len(relay.envelopes) + 1000,
                "box": self.values["B"],
                "k": kind,
                "e": env,
                "at": 0,
            }
        )

    def answers(self, relay: FakeRelay) -> list[dict]:
        got = []
        for sealed in relay.drop_answers.pop(self.values["B"], []):
            plain = rv.drop_open_answer(self.values["M"], self.values["B"], self.key, sealed)
            assert plain is not None
            got.append(json.loads(plain))
        return got


def relay_hub(project):
    relay = FakeRelay(places=5)
    runtime = build_runtime(project, licence=claimed(project.data_dir, relay))
    drop = RelayDrop(project.data_dir, runtime.fleet.licence, runtime.deposit_store, runtime.gate)
    return relay, runtime, drop


def test_a_nas_linked_by_the_relay_gets_a_relay_text(hub):  # noqa: F811
    project, _sha = hub
    relay, runtime, _drop = relay_hub(project)
    with client_of(runtime) as c:
        got = add(c, project, relay=True).json()
        values = dict(re.findall(r"^([HPTIAKMBR])='([^']*)'$", got["text"], re.MULTILINE))
        assert values["P"] == "" and re.match(r"^[0-9a-f]{32}$", values["B"])
        assert values["H"] == "relay.invalid:443"
        assert relay.boxes == [values["B"]]


def test_the_hub_opens_relay_deposits_and_answers_sealed(hub):  # noqa: F811
    project, _sha = hub
    relay, runtime, drop = relay_hub(project)
    with client_of(runtime) as c:
        nas = Nas(add(c, project, relay=True).json()["text"])
        asyncio.run(drop.publish_key())
        nas.envelope(relay, "survey", survey_body())
        assert asyncio.run(drop.pull_once()) == 1
        assert relay.envelopes == []  # accusées, donc effacées au relais
        listed = c.get("/v1/fleet", headers=headers(project)).json()["nas"]
        assert listed[0]["deposit"]["last_at"]
        # Une mise à jour proposée part dans la réponse scellée du dépôt suivant.
        c.post("/v1/updates", json={"nas": [nas.values["I"]]}, headers=headers(project))
        runtime.deposit_store._conn.execute("UPDATE member SET vitals_at = NULL")
        nas.envelope(
            relay,
            "vitals",
            {"v": 1, "k": "vitals", "b": "5d0c3e0a-0000", "n": 2, "h": "ab" * 32, "s": []},
        )
        asyncio.run(drop.pull_once())
        answers = nas.answers(relay)
        assert answers and "u" in answers[0] and "m" in answers[0]


def test_an_envelope_in_the_wrong_box_is_refused(hub):  # noqa: F811
    project, _sha = hub
    relay, runtime, drop = relay_hub(project)
    with client_of(runtime) as c:
        one = Nas(add(c, project, relay=True).json()["text"])
        two = Nas(add(c, project, relay=True, name="Deux").json()["text"])
        asyncio.run(drop.publish_key())
        # Le secret de l'un, déposé dans la boîte de l'autre : refusé, et accusé quand même.
        two.secret, two.values["T"] = one.secret, one.values["T"]
        two.envelope(relay, "survey", survey_body())
        assert asyncio.run(drop.pull_once()) == 0
        assert relay.envelopes == []
        listed = c.get("/v1/fleet", headers=headers(project)).json()["nas"]
        assert all(not (n.get("deposit") or {}).get("last_at") for n in listed)


def test_an_unreadable_envelope_is_dropped(hub):  # noqa: F811
    project, _sha = hub
    relay, runtime, drop = relay_hub(project)
    with client_of(runtime) as c:
        nas = Nas(add(c, project, relay=True).json()["text"])
        asyncio.run(drop.publish_key())
        relay.envelopes.append(
            {"id": 7, "box": nas.values["B"], "k": "survey", "e": "x.y", "at": 0}
        )
        assert asyncio.run(drop.pull_once()) == 0
        assert relay.envelopes == []


def test_the_hub_publishes_its_key_signed_by_m(hub):  # noqa: F811
    project, _sha = hub
    relay, runtime, drop = relay_hub(project)
    with client_of(runtime) as c:
        nas = Nas(add(c, project, relay=True).json()["text"])
    asyncio.run(drop.publish_key())
    assert rv.drop_hub_key(nas.values["M"], relay.drop_record) == relay.drop_record["x"]


def test_a_poisoned_envelope_is_acknowledged_and_does_not_block(hub):  # noqa: F811
    """Une enveloppe bien scellée pour le moteur, mais à la clé de NAS d'ordre faible : la réponse
    ne peut pas être scellée ; elle est accusée, et l'enveloppe suivante passe."""
    project, _sha = hub
    relay, runtime, drop = relay_hub(project)
    with client_of(runtime) as c:
        nas = Nas(add(c, project, relay=True).json()["text"])
        asyncio.run(drop.publish_key())
        nas.pub = b64(bytes(32))  # point d'ordre faible : l'échange X25519 échoue
        nas.secret = "0" * 64  # inconnu, sans jeton d'ajout : le moteur voudrait répondre 401
        nas.enrolled = True
        nas.envelope(relay, "survey", survey_body())
        assert asyncio.run(drop.pull_once()) == 0
        assert relay.envelopes == []


def test_the_hub_deposits_the_programs_its_relay_nas_load(hub):  # noqa: F811
    """Le chargeur d'un NAS relié par le relais prend son programme au relais : le moteur y dépose
    celui que son texte épingle (vu sur le NAS d'essai le 2026-12-13 : sans lui, le NAS se taisait)."""
    import hashlib

    from nas_agent.releveur.text import program

    project, _sha = hub
    relay, runtime, drop = relay_hub(project)
    with client_of(runtime) as c:
        nas = Nas(add(c, project, relay=True).json()["text"])
    asyncio.run(drop.publish_key())
    body = relay.drop_programs[nas.values["R"]]
    assert body == program() and hashlib.sha256(body).hexdigest() == nas.values["R"]
