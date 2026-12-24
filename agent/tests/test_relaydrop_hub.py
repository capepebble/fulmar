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
import time

import pytest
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

    def envelope(self, relay: FakeRelay, kind: str, body: dict, at: int = 0) -> None:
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
                "at": at,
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


def test_the_pull_rhythm_spares_the_relay_without_calling_a_nas_silent(hub):  # noqa: F811
    """Le relais compte chaque relève, vide ou non : un hub en faisait 5 760 par jour, plus du
    double de ce que déposent ses trois NAS (mesuré le 2026-12-24). Un dépôt perdu en route ne
    fait pas pour autant dire un NAS muet."""
    project, _sha = hub
    _relay, _runtime, drop = relay_hub(project)
    vitals_every = 24 * 5  # par le relais, un lot toutes les deux minutes (`vitals_batch`)
    assert 86400 / drop.interval <= 2880
    silent_after = project.audit.unreachable_minutes * 60
    assert 2 * vitals_every + drop.interval <= silent_after - 30


# --- Le hub revient après une absence (essai réel du 2026-12-24) ---


def vitals(n: int, **more) -> dict:
    return {"v": 1, "k": "vitals", "b": "5d0c3e0a-0000", "n": n, "h": "ab" * 32, "s": [], **more}


@pytest.mark.parametrize("told", [True, False], ids=["relais à l'heure", "relais d'avant"])
def test_the_backlog_of_an_absence_ends_on_the_latest_state(hub, told):  # noqa: F811
    """Une heure de dépôts attend au relais. Le hub gardait le plus ancien, daté de maintenant, et
    refusait les suivants comme trop rapprochés : un vieil état pris pour celui du moment."""
    project, _sha = hub
    relay, runtime, drop = relay_hub(project)
    with client_of(runtime) as c:
        nas = Nas(add(c, project, relay=True).json()["text"])
        asyncio.run(drop.publish_key())
        relay.now = 100_000 if told else None
        for i, ago in enumerate((3000, 1200, 600), start=1):
            nas.envelope(relay, "survey", survey_body() | {"n": i}, at=100_000 - ago)
        for i, ago in enumerate((240, 120, 0), start=10):
            samples = {"s": [[10.0, [["load_1m", "", float(i)]]]]}
            nas.envelope(relay, "vitals", vitals(i) | samples, at=100_000 - ago)
        now = time.time()
        assert asyncio.run(drop.pull_once()) == 6
        seq, survey_at, vitals_at = runtime.deposit_store._conn.execute(
            "SELECT survey_seq, survey_at, vitals_at FROM member"
        ).fetchone()
        assert seq == 3
        # Chaque dépôt garde son heure : le relevé a dix minutes, les constantes sont fraîches.
        assert abs(now - 600 - survey_at) < 5 and abs(now - vitals_at) < 5


def test_an_order_told_during_an_absence_is_heard_and_the_answer_goes_with_the_last(hub):  # noqa: F811
    """L'issue d'un ordre était dans un dépôt refusé, donc perdue. Et une réponse laissée à un
    ancien dépôt, suivie des refus des autres, n'était pas lue par le NAS."""
    project, _sha = hub
    relay, runtime, drop = relay_hub(project)
    heard = []
    runtime.gate.on_outcome = lambda *a: heard.append(a[2:])
    with client_of(runtime) as c:
        nas = Nas(add(c, project, relay=True).json()["text"])
        asyncio.run(drop.publish_key())
        runtime.deposit_store.outcome = lambda *a: "access.close"
        relay.now = 100_000
        nas.envelope(relay, "vitals", vitals(1), at=99_700)
        nas.envelope(relay, "vitals", vitals(2, o=[["ab" * 32, "done", None, "closed"]]), at=99_820)
        nas.envelope(relay, "vitals", vitals(3), at=99_940)
        c.post("/v1/updates", json={"nas": [nas.values["I"]]}, headers=headers(project))
        assert asyncio.run(drop.pull_once()) == 3
        assert heard == [("done", None, "closed")]
        assert len(relay.drop_answers[nas.values["B"]]) == 1
        assert "u" in nas.answers(relay)[0]


def test_a_forged_late_envelope_does_not_take_the_answer(hub):  # noqa: F811
    project, _sha = hub
    relay, runtime, drop = relay_hub(project)
    with client_of(runtime) as c:
        nas = Nas(add(c, project, relay=True).json()["text"])
        asyncio.run(drop.publish_key())
        relay.now = 100_000
        nas.envelope(relay, "vitals", vitals(1), at=99_900)
        relay.envelopes.append(
            {"id": 9000, "box": nas.values["B"], "k": "vitals", "e": "x.y", "at": 99_990}
        )
        c.post("/v1/updates", json={"nas": [nas.values["I"]]}, headers=headers(project))
        assert asyncio.run(drop.pull_once()) == 1
        assert "u" in nas.answers(relay)[0]


def test_a_nas_removed_during_the_pull_deposits_nothing_more(hub):  # noqa: F811
    """La relève reconnaît tous les NAS, puis traite leurs dépôts en laissant la main au hub entre
    deux : un NAS retiré du parc à ce moment ne dépose plus rien, et ne reçoit plus d'ordre."""
    project, _sha = hub
    relay, runtime, drop = relay_hub(project)
    with client_of(runtime) as c:
        nas = Nas(add(c, project, relay=True).json()["text"])
        asyncio.run(drop.publish_key())
        relay.now = 100_000
        nas.envelope(relay, "vitals", vitals(1), at=99_880)
        nas.envelope(relay, "survey", survey_body(), at=99_900)
        c.post("/v1/updates", json={"nas": [nas.values["I"]]}, headers=headers(project))
        member, handle = nas.values["I"], drop._handle

        def remove_after_the_first(o, last):
            done = handle(o, last)
            if o.kind == "vitals":
                runtime.deposit_store.revoke(member)
            return done

        drop._handle = remove_after_the_first
        assert asyncio.run(drop.pull_once()) == 1
        kept = runtime.deposit_store._conn.execute("SELECT COUNT(*) FROM survey").fetchone()
        assert kept == (0,)
        # Le NAS apprend son retrait, comme en direct.
        assert [a.get("c") for a in nas.answers(relay)] == [403]


def test_a_reinstalled_nas_is_not_locked_out_by_its_old_deposits(hub):  # noqa: F811
    """Dans une même relève, des dépôts d'avant la réinstallation puis le premier d'après : le
    numéro de marche d'avant, plus haut, ne doit pas revenir sur celui du NAS réinstallé."""
    project, _sha = hub
    relay, runtime, drop = relay_hub(project)
    with client_of(runtime) as c:
        nas = Nas(add(c, project, relay=True).json()["text"])
        asyncio.run(drop.publish_key())
        relay.now = 100_000
        nas.envelope(relay, "vitals", vitals(1, e=50), at=99_000)
        assert asyncio.run(drop.pull_once()) == 1
        nas.envelope(relay, "vitals", vitals(2, e=50), at=99_700)
        # Réinstallé : un secret neuf, le jeton d'un texte neuf, une marche qui repart de un.
        nas.secret, nas.enrolled = "e" * 64, False
        nas.values["T"] = runtime.deposit_store.issue(nas.values["I"])
        nas.envelope(relay, "vitals", vitals(1, e=1, b="0a0a0a0a-0000"), at=99_900)
        assert asyncio.run(drop.pull_once()) == 1
        epoch = runtime.deposit_store._conn.execute("SELECT epoch FROM member").fetchone()
        assert epoch == (1,)
