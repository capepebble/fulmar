"""DSM muet : l'état des alertes sonne même quand plus rien ne se lit (2026-11-26)."""

from dataclasses import replace
from datetime import UTC, datetime, timedelta

from nas_agent.aside import Aside
from nas_agent.catalog.ops import build_catalog
from nas_agent.dsm.gateway import DsmNeverLinked, DsmUnreachable
from nas_agent.engine import Engine
from nas_agent.history import FailingRead, HistoryStore
from nas_agent.relay.alerts import Memory, detect
from nas_agent.relay.state import build_state
from nas_agent.sampler import error_code

T = datetime(2026, 11, 26, 14, 0, tzinfo=UTC)


class DeadDsm:
    async def call(self, api, method, *, max_version, min_version=1, params=None):
        raise DsmUnreachable("down")


async def state_with(audit, settings, tmp_path, minutes):
    store = HistoryStore(tmp_path / "history.db")
    store.status.failing["system.utilization"] = FailingRead(
        "dsm_unreachable", None, T - timedelta(minutes=minutes)
    )
    engine = Engine(
        build_catalog(), DeadDsm(), audit, settings, wall_clock=lambda: T, history=store
    )
    return await build_state(engine, lambda: T, unreachable_minutes=5, lang="fr")


async def test_silent_dsm_rings_without_the_audit(audit, settings, tmp_path):
    state = await state_with(audit, settings, tmp_path, 12)
    assert state.checks["system.reachable"] == (
        "failed",
        "NAS joignable",
        "Rien reçu de ce NAS depuis 12 min.",
    )
    (check,) = [c for c in state.content["checks"] if c["id"] == "system.reachable"]
    assert check["status"] == "failed"
    # Ce qu'il faut vérifier, comme « Rien n'arrive ? » dans la console (vu sur le DS1821+ le
    # 2026-12-11) : tâche en root et exécutée, adresse de dépôt jointe, autre tailnet.
    for part in ("root", "adresse de dépôt", "autogroup:shared"):
        assert part in check["advice"]
    assert {"op": "audit.checks", "reason": "dsm_unreachable"} in state.content["unavailable"]


async def test_a_short_silence_does_not_ring(audit, settings, tmp_path):
    state = await state_with(audit, settings, tmp_path, 2)
    assert state.checks["system.reachable"][0] == "ok"


async def test_a_nas_never_linked_never_rings(audit, settings, tmp_path):
    """Vu le 2026-12-24 en rejouant le premier lancement : cinq minutes après l'ajout d'un NAS dont
    le texte n'était pas encore collé, une alerte grave partait, « NAS joignable, en échec »."""
    code, _ = error_code(DsmNeverLinked("added, its text has never run"))
    assert code == "never_linked"
    store = HistoryStore(tmp_path / "history.db")
    for op in ("system.utilization", "system.info", "storage.overview"):
        store.status.failing[op] = FailingRead(code, None, T - timedelta(hours=3))

    class NeverLinked:
        async def call(self, api, method, *, max_version, min_version=1, params=None):
            raise DsmNeverLinked("added, its text has never run")

    engine = Engine(
        build_catalog(), NeverLinked(), audit, settings, wall_clock=lambda: T, history=store
    )
    state = await build_state(engine, lambda: T, unreachable_minutes=5, lang="fr", name="Bureau")
    assert state.checks["system.reachable"] == (
        "unknown",
        "NAS joignable",
        "Pas encore relié : son texte n'a pas encore été exécuté dans DSM.",
    )
    memory = Memory()
    memory.started = True
    assert detect(state, memory, T, "fr") == []
    # Et il porte le nom donné à l'ajout, pas « NAS ».
    assert state.content["nas"]["name"] == "Bureau"


async def test_a_nas_switched_off_on_purpose_stays_quiet(audit, settings, tmp_path):
    """« En ligne » ignoré (un NAS éteint la nuit) : son silence ne sonne pas, son retour non plus."""
    ignored = replace(settings, aside=Aside(here=frozenset({"system.reachable"})))
    memory = Memory()
    memory.started, memory.checks = True, {"system.reachable": "ok"}
    silent = await state_with(audit, ignored, tmp_path, 12)
    assert silent.checks["system.reachable"][0] == "failed"
    assert detect(silent, memory, T, "fr") == []
    (check,) = [c for c in silent.content["checks"] if c["id"] == "system.reachable"]
    assert check["aside"] is not None
    # Sans rien d'ignoré, il sonne.
    memory.checks = {"system.reachable": "ok"}
    (event,) = detect(await state_with(audit, settings, tmp_path, 12), memory, T, "fr")
    assert (event["level"], event["ring"]) == ("critical", True)


async def test_a_hub_restart_does_not_call_a_silent_nas_back(audit, settings, tmp_path):
    """Hub redémarré (mise à jour) pendant qu'un NAS est muet : son délai de grâce ne dit pas
    « rétabli », et l'alerte déjà donnée ne retombe pas cinq minutes plus tard (2026-12-22)."""
    memory = Memory()
    memory.started, memory.checks = True, {"system.reachable": "failed"}
    assert detect(await state_with(audit, settings, tmp_path, 1), memory, T, "fr") == []
    assert detect(await state_with(audit, settings, tmp_path, 6), memory, T, "fr") == []
    assert memory.checks["system.reachable"] == "failed"
    # Un NAS dont le hub ne savait encore rien sonne toujours s'il reste muet.
    memory = Memory()
    memory.started = True
    detect(await state_with(audit, settings, tmp_path, 1), memory, T, "fr")
    (event,) = detect(await state_with(audit, settings, tmp_path, 6), memory, T, "fr")
    assert event["level"] == "critical"
