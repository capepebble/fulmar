"""La boîte noire (conception 2026-12-24-boite-noire-escalade, section 4) : ce qu'un NAS était
juste avant de se taire, gardé par le hub et joint à l'état des téléphones."""

import json
from datetime import UTC, datetime, timedelta

from nas_agent.catalog.ops import build_catalog
from nas_agent.dsm.gateway import DsmUnreachable
from nas_agent.engine import Engine
from nas_agent.history import FailingRead, HistoryStore
from nas_agent.relay.blackbox import BlackBox
from nas_agent.relay.state import build_state
from nas_agent.relay.store import RelayStore
from tests.conftest import FakeDsm
from tests.test_audit_checks import nas_responses

T = datetime(2026, 12, 24, 14, 0, tzinfo=UTC)


class Nas:
    """Un NAS lu chaque minute par un hub, qu'on peut éteindre."""

    def __init__(self, audit, settings, conn, tmp_path):
        self.audit, self.settings, self.conn = audit, settings, conn
        self.now = T
        self.dsm = FakeDsm(nas_responses())
        self.history = HistoryStore(tmp_path / "history.db")
        self.hub_starts()

    def hub_starts(self):
        """Le hub démarre, ou redémarre : rien n'est gardé en mémoire."""
        self.box = BlackBox(RelayStore(self.conn), self.history)
        self.read_again()

    def read_again(self):
        """Un moteur sans cache : DSM est vraiment relu."""
        self.engine = Engine(
            build_catalog(),
            self.dsm,
            self.audit,
            self.settings,
            wall_clock=lambda: self.now,
            history=self.history,
        )

    def minutes(self, count, cpu=10.0, temperature=40.0):
        for _ in range(count):
            self.now += timedelta(minutes=1)
            self.history.record(
                self.now, [("cpu_pct", "", cpu), ("temperature_c", "", temperature)]
            )

    def off(self, minutes):
        """Il s'éteint, et le hub le constate `minutes` plus tard."""
        since = self.now
        self.now += timedelta(minutes=minutes)
        for key in list(self.dsm.responses):
            self.dsm.responses[key] = DsmUnreachable("down")
        self.history.status.failing["system.utilization"] = FailingRead(
            "dsm_unreachable", None, since
        )
        self.read_again()

    def on(self):
        self.dsm.responses = dict(nas_responses())
        self.history.status.failing.clear()
        self.read_again()

    async def state(self):
        return await build_state(
            self.engine, lambda: self.now, unreachable_minutes=5, lang="fr", black_box=self.box
        )


async def test_every_state_carries_the_last_half_hour(audit, settings, conn, tmp_path):
    nas = Nas(audit, settings, conn, tmp_path)
    nas.minutes(40, cpu=10.0)
    nas.now += timedelta(minutes=1)  # une minute non relevée
    nas.minutes(1, cpu=93.26)
    built = await nas.state()
    minutes = built.content["vitals"]["minutes"]
    assert minutes["step_s"] == 60
    assert minutes["from"] == int((nas.now - timedelta(minutes=29)).timestamp())
    cpu = minutes["values"]["cpu_pct"]
    assert len(cpu) == 30 and cpu[-3:] == [10.0, None, 93.3]
    assert set(minutes["values"]) == {"cpu_pct", "temperature_c"}
    assert "black_box" not in built.content
    # Jamais une raison de renvoyer l'état, ni dans l'état court.
    nas.minutes(1)
    assert (await nas.state()).digest == built.digest
    assert b'"minutes"' not in built.encode_short()


async def test_a_nas_that_went_silent_leaves_its_black_box(audit, settings, conn, tmp_path):
    nas = Nas(audit, settings, conn, tmp_path)
    nas.minutes(40)
    before = await nas.state()
    assert before.content["volumes"] and before.content["disks"]
    nas.minutes(3, cpu=99.0, temperature=61.0)
    died = nas.now
    nas.off(7)
    after = await nas.state()
    assert after.content["volumes"] == []  # le NAS ne se lit plus
    box = after.content["black_box"]
    assert box["at"] == died.isoformat().replace("+00:00", "Z")
    state = box["state"]
    assert state["schema"] == "state/1"
    assert state["volumes"] == before.content["volumes"]
    assert [(c["id"], c["status"]) for c in state["checks"]] == [
        (c["id"], c["status"]) for c in before.content["checks"]
    ]
    assert state["vitals"]["minutes"]["values"]["cpu_pct"][-4:] == [10.0, 99.0, 99.0, 99.0]
    assert state["vitals"]["now"]["temperature_c"] == 61.0
    assert any(s["metric"] == "cpu_pct" for s in state["vitals"]["series"])
    assert "months" not in state and "black_box" not in state
    # Un NAS que personne ne lit par le relais n'emporte pas sa boîte noire.
    assert b'"black_box"' not in after.encode_short()


async def test_it_survives_a_hub_restart_and_the_daily_cleanup(audit, settings, conn, tmp_path):
    nas = Nas(audit, settings, conn, tmp_path)
    nas.minutes(40)
    await nas.state()
    nas.off(7)
    first = (await nas.state()).content["black_box"]
    # Deux jours plus tard, les minutes sont effacées de l'historique, et le hub redémarre.
    nas.now += timedelta(days=2)
    nas.history.prune(nas.now)
    nas.hub_starts()
    assert (await nas.state()).content["black_box"] == first


async def test_a_hub_restarted_after_the_nas_went_off_still_has_it(audit, settings, conn, tmp_path):
    """Coupure de courant : le hub revient, le NAS non. Le dernier état lu avant la coupure sert."""
    nas = Nas(audit, settings, conn, tmp_path)
    nas.minutes(40)
    before = await nas.state()
    nas.off(1)
    nas.hub_starts()
    # Trop tôt pour conclure : rien de scellé, rien d'annoncé.
    assert "black_box" not in (await nas.state()).content
    nas.now += timedelta(minutes=10)
    box = (await nas.state()).content["black_box"]
    assert box["state"]["volumes"] == before.content["volumes"]


async def test_it_goes_away_when_the_nas_is_back(audit, settings, conn, tmp_path):
    nas = Nas(audit, settings, conn, tmp_path)
    nas.minutes(40)
    await nas.state()
    nas.off(7)
    first = (await nas.state()).content["black_box"]
    nas.on()
    nas.minutes(5)
    assert "black_box" not in (await nas.state()).content
    nas.off(8)
    again = (await nas.state()).content["black_box"]
    assert again["at"] > first["at"]


async def test_a_nas_never_read_has_none(audit, settings, conn, tmp_path):
    nas = Nas(audit, settings, conn, tmp_path)
    nas.off(30)
    assert "black_box" not in (await nas.state()).content


async def test_the_database_is_written_only_when_something_changed(
    audit, settings, conn, tmp_path, monkeypatch
):
    nas = Nas(audit, settings, conn, tmp_path)
    written = []
    real = RelayStore.set
    monkeypatch.setattr(
        RelayStore, "set", lambda self, k, v: (written.append(k), real(self, k, v))[1]
    )
    for _ in range(5):
        nas.minutes(1)
        await nas.state()
    assert written == ["black_box_last"]
    nas.off(7)
    for _ in range(3):
        nas.now += timedelta(minutes=1)
        await nas.state()
    assert written == ["black_box_last", "black_box"]


async def test_the_black_box_names_nobody(audit, settings, conn, tmp_path):
    """Lue avec les droits des téléphones : jamais un nom de compte."""
    nas = Nas(audit, settings, conn, tmp_path)
    nas.minutes(3)
    built = await nas.state()
    kept = RelayStore(conn).get("black_box_last")
    assert json.dumps(kept["state"], sort_keys=True) == json.dumps(
        json.loads(built.encode_short()), sort_keys=True
    )
