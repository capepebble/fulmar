"""Ce qu'une alerte doit dire quand l'état du contrôle, lui, ne change pas (2026-12-22).

Un disque en mauvais état depuis des semaines laisse le contrôle en rouge : le deuxième disque qui
lâchait ne changeait aucun état, donc ne faisait sonner personne. À l'inverse, des tâches qui
disparaissent rendent cinq contrôles « sans objet », qui étaient annoncés « rétablis »."""

import copy
from dataclasses import replace
from datetime import timedelta

import pytest

from nas_agent.aside import Aside, Later
from nas_agent.catalog.ops import build_catalog
from nas_agent.engine import Engine
from nas_agent.fleet import ASIDE_READER
from nas_agent.relay.alerts import FLAP_WINDOW, Memory, detect
from nas_agent.relay.state import build_state
from tests.conftest import FakeDsm
from tests.real_nas import real
from tests.test_audit_checks import READ_AT, nas_responses, without_backup
from tests.test_checks_2026_11_26 import smart_with

LOAD_INFO = "SYNO.Storage.CGI.Storage.load_info"
HEALTH = "SYNO.Storage.CGI.Smart.get_health_info"
LATER = READ_AT + timedelta(minutes=5)


def with_disks(*statuses, smart=None):
    """Un NAS à autant de disques, dans ces états ; `smart` : les secteurs de chacun."""
    responses = nas_responses()
    storage = copy.deepcopy(real("storage_load_info"))
    first = storage["disks"][0]
    storage["disks"] = [
        {**first, "id": f"sata{n}", "name": f"Drive {n}", "device": f"/dev/sata{n}", "status": s}
        for n, s in enumerate(statuses, 1)
    ]
    responses[LOAD_INFO] = storage
    raw = [smart_with(**v) for v in smart or [{} for _ in statuses]]
    responses[HEALTH] = lambda p: raw[int(p["device"].strip('"')[-1]) - 1]
    return responses


def with_volumes(*used_pct):
    responses = nas_responses()
    storage = copy.deepcopy(real("storage_load_info"))
    first = storage["volumes"][0]
    storage["volumes"] = [
        {
            **first,
            "id": f"volume_{n}",
            "vol_path": f"/volume{n}",
            "size": {**first["size"], "total": "1000", "used": str(pct * 10)},
        }
        for n, pct in enumerate(used_pct, 1)
    ]
    responses[LOAD_INFO] = storage
    return responses


@pytest.fixture
def state_of(audit, settings):
    async def build(responses, aside=None, lang="en"):
        engine = Engine(
            build_catalog(),
            FakeDsm(responses),
            audit,
            replace(settings, aside=aside or Aside(), language=lang),
            wall_clock=lambda: READ_AT,
        )
        return await build_state(engine, lambda: READ_AT, lang=lang)

    return build


@pytest.fixture
def follow(state_of):
    """Les alertes d'une suite de relevés, au dernier : (contrôle, niveau, constat, sonne)."""

    async def run(*steps, aside=None, every=FLAP_WINDOW):
        memory = Memory()
        events = []
        for n, responses in enumerate(steps):
            memory = Memory.load(memory.dump())
            events = detect(await state_of(responses, aside), memory, READ_AT + n * every)
        return [(e["id"], e["level"], e["ring"]) for e in events if e["kind"] == "check"]

    return run


async def test_a_second_failed_disk_rings(follow):
    before, after = with_disks("critical", "normal"), with_disks("critical", "critical")
    assert await follow(before, before) == []
    assert await follow(before, after) == [("storage.disks", "critical", True)]
    # Dit une fois, puis plus.
    assert await follow(before, after, after) == []


async def test_a_second_failed_disk_rings_even_minutes_after_the_first(follow):
    steps = (
        with_disks("normal", "normal"),
        with_disks("critical", "normal"),
        with_disks("critical", "critical"),
    )
    assert await follow(*steps, every=timedelta(minutes=3)) == [("storage.disks", "critical", True)]


async def test_a_worn_disk_that_gets_worse_rings_though_another_was_red(follow):
    """Le disque 2 n'avait que des erreurs de câble ; il a maintenant des secteurs illisibles."""
    before = with_disks("normal", "normal", smart=[{"pending": 8}, {"crc": 4}])
    after = with_disks("normal", "normal", smart=[{"pending": 8}, {"crc": 4, "uncorrectable": 2}])
    assert await follow(before, after) == [("storage.disk_wear", "critical", True)]


async def test_values_that_move_do_not_ring(follow):
    before = with_disks("normal", smart=[{"pending": 8}])
    assert await follow(before, with_disks("normal", smart=[{"pending": 9}])) == []


async def test_a_disk_replaced_while_another_stays_red_does_not_ring(follow):
    assert await follow(with_disks("critical", "critical"), with_disks("critical", "normal")) == []


async def test_one_disk_replaced_while_another_weakens_is_not_a_recovery(follow):
    """Le contrôle passe du rouge au jaune, mais pour un disque dont personne n'a parlé."""
    before = with_disks("normal", "normal", smart=[{"pending": 8}, {}])
    after = with_disks("normal", "normal", smart=[{}, {"crc": 4}])
    assert await follow(before, after) == [("storage.disk_wear", "warning", True)]


async def test_a_change_of_language_does_not_ring(state_of):
    """« Drive 1 » devient « Disque 1 » : le même disque."""
    responses = with_disks("critical", "normal")
    memory = Memory()
    detect(await state_of(responses), memory, READ_AT, "en")
    french = await state_of(responses, lang="fr")
    assert detect(french, Memory.load(memory.dump()), LATER, "fr") == []


async def test_another_volume_that_fills_up_rings(follow, settings):
    before, after = with_volumes(99, 10), with_volumes(99, 99)
    assert await follow(before, after) == [("storage.volume_usage", "critical", True)]


async def test_a_memory_from_an_older_hub_learns_without_ringing(state_of):
    state = await state_of(with_disks("critical", "normal"))
    memory = Memory()
    detect(state, memory, READ_AT)
    old = {k: v for k, v in memory.dump().items() if k != "subjects"}
    assert detect(state, Memory.load(old), LATER) == []


@pytest.mark.parametrize("gone", ["tasks", "package"])
async def test_backups_that_disappear_are_never_announced_as_recovered(follow, gone):
    assert await follow(nas_responses(), without_backup(gone)) == [
        ("backup.tasks", "warning", True)
    ]


async def test_known_backup_troubles_do_not_ring_again_when_the_package_comes_back(follow):
    """Hyper Backup s'arrête le temps de sa mise à jour : au retour, rien de neuf à dire."""
    steps = (nas_responses(), without_backup("package"), nas_responses())
    assert await follow(*steps) == [("backup.tasks", "recovered", True)]


async def test_a_check_that_starts_to_apply_rings(state_of):
    """Aucune tâche au départ : la première qui va mal n'est pas apprise en silence."""
    memory = Memory()
    detect(await state_of(without_backup("tasks")), memory, READ_AT)
    events = detect(await state_of(nas_responses()), memory, LATER)
    bad = {e["id"] for e in events if e["level"] in ("warning", "critical")}
    assert "backup.offsite" in bad


async def test_a_pause_ends_when_a_known_disk_gets_worse(state_of, audit, settings):
    """« Plus tard » vaut pour la situation vue : un disque qui passe de faible à mauvais en est
    une autre, même si le contrôle était déjà rouge."""
    before = with_disks("normal", "normal", smart=[{"pending": 8}, {"crc": 4}])
    after = with_disks("normal", "normal", smart=[{"pending": 8}, {"crc": 4, "uncorrectable": 2}])
    engine = Engine(build_catalog(), FakeDsm(before), audit, settings, wall_clock=lambda: READ_AT)
    report, _ = await engine.read_internal("audit.checks", None, ASIDE_READER, "en")
    check = next(c for c in report.checks if c.id == "storage.disk_wear")
    pause = Later(READ_AT + timedelta(days=30), "", check.situation())
    aside = Aside(later={"storage.disk_wear": pause})
    assert "storage.disk_wear" in (await state_of(before, aside)).muted
    assert "storage.disk_wear" not in (await state_of(after, aside)).muted
