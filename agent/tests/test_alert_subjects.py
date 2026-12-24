"""Ce qu'une alerte doit dire quand l'état du contrôle, lui, ne change pas (2026-12-22).

Un disque en mauvais état depuis des semaines laisse le contrôle en rouge : le deuxième disque qui
lâchait ne changeait aucun état, donc ne faisait sonner personne. À l'inverse, des tâches qui
disparaissent rendent cinq contrôles « sans objet », qui étaient annoncés « rétablis »."""

import copy
from dataclasses import replace
from datetime import timedelta

import pytest

from nas_agent.aside import Aside, ItemRule, Later
from nas_agent.catalog.ops import build_catalog
from nas_agent.engine import Engine
from nas_agent.fleet import ASIDE_READER
from nas_agent.relay.alerts import FLAP_WINDOW, Memory, detect
from nas_agent.relay.state import build_state
from tests.conftest import FakeDsm
from tests.real_nas import real
from tests.test_audit_checks import READ_AT, nas_responses, run, without_backup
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
        | {"serial": f"SERIAL{n}"}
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


async def test_an_unused_disk_is_not_a_failed_one(audit, settings):
    """« not_use » : dans aucun groupe de stockage, SMART bon. Dit « en mauvais état » à tort
    (vu le 2026-12-23 sur un vrai NAS)."""

    async def check(*statuses, **over):
        responses = with_disks(*statuses)
        responses[LOAD_INFO]["disks"][-1].update(over)
        data = await run(audit, settings, responses)
        return next(c for c in data["checks"] if c["id"] == "storage.disks")

    got = await check("normal", "normal", "not_use")
    assert got["status"] == "ok"
    assert got["observed"] == "3 disques, sains. 1 disque inutilisé."
    assert got["items"] == ["Drive 3 : dans aucun groupe de stockage"]
    # Inutilisé et malade : malade d'abord. Une panne reste une panne.
    assert (await check("normal", "not_use", smart_status="failing"))["status"] == "failed"
    assert (await check("normal", "critical"))["status"] == "failed"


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
    before = with_disks("normal", "normal", smart=[{"pending": 8}, {"reallocated": 4}])
    after = with_disks(
        "normal", "normal", smart=[{"pending": 8}, {"reallocated": 4, "uncorrectable": 2}]
    )
    assert await follow(before, after) == [("storage.disk_wear", "critical", True)]


async def test_values_that_move_do_not_ring(follow):
    before = with_disks("normal", smart=[{"pending": 8}])
    assert await follow(before, with_disks("normal", smart=[{"pending": 9}])) == []


async def test_a_disk_replaced_while_another_stays_red_does_not_ring(follow):
    assert await follow(with_disks("critical", "critical"), with_disks("critical", "normal")) == []


async def test_one_disk_replaced_while_another_weakens_is_not_a_recovery(follow):
    """Le contrôle passe du rouge au jaune, mais pour un disque dont personne n'a parlé."""
    before = with_disks("normal", "normal", smart=[{"pending": 8}, {}])
    after = with_disks("normal", "normal", smart=[{}, {"reallocated": 4}])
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
    before = with_disks("normal", "normal", smart=[{"pending": 8}, {"reallocated": 4}])
    after = with_disks(
        "normal", "normal", smart=[{"pending": 8}, {"reallocated": 4, "uncorrectable": 2}]
    )
    engine = Engine(build_catalog(), FakeDsm(before), audit, settings, wall_clock=lambda: READ_AT)
    report, _ = await engine.read_internal("audit.checks", None, ASIDE_READER, "en")
    check = next(c for c in report.checks if c.id == "storage.disk_wear")
    pause = Later(READ_AT + timedelta(days=30), "", check.situation())
    aside = Aside(later={"storage.disk_wear": pause})
    assert "storage.disk_wear" in (await state_of(before, aside)).muted
    assert "storage.disk_wear" not in (await state_of(after, aside)).muted


# --- Un disque mis de côté, seul (2026-12-23) ---

WEAR = "storage.disk_wear"


@pytest.fixture
def wear(audit, settings):
    """Le contrôle d'usure de ce relevé, avec ces règles."""

    async def read(responses, aside=None, lang="en"):
        engine = Engine(
            build_catalog(),
            FakeDsm(responses),
            audit,
            replace(settings, aside=aside or Aside(), language=lang),
            wall_clock=lambda: READ_AT,
        )
        report, _ = await engine.read_internal("audit.checks", None, ASIDE_READER, lang)
        return next(c for c in report.checks if c.id == WEAR)

    return read


@pytest.fixture
def ignoring(wear):
    async def rules(responses, *names, kind="ignored", until=None):
        check = await wear(responses)
        facts = [check.fact(n) for n in names]
        return Aside(
            items={WEAR: {f.key: ItemRule(kind, until, "", f.level, f.counts) for f in facts}}
        )

    return rules


TWO = [{"pending": 8, "reallocated": 3}, {"reallocated": 4}]


async def test_an_ignored_disk_leaves_the_verdict_to_the_others(wear, ignoring):
    responses = with_disks("normal", "normal", smart=TWO)
    before = await wear(responses)
    assert (before.status, len(before.items)) == ("failed", 2)
    after = await wear(responses, await ignoring(responses, "Drive 1"))
    assert (after.status, after.items) == ("warning", ["Drive 2: 4 reallocated sectors"])
    assert after.observed == "1 disk shows signs of wear. 1 other is set aside."
    assert [(i.name, i.kind) for i in after.items_aside] == [("Drive 1", "ignored")]
    assert after.aside is None


async def test_every_disk_ignored_sets_the_check_aside(wear, ignoring):
    responses = with_disks("normal", "normal", smart=TWO)
    check = await wear(responses, await ignoring(responses, "Drive 1", "Drive 2"))
    assert (check.status, check.aside.kind) == ("failed", "ignored")
    assert len(check.items) == 2
    until = READ_AT + timedelta(days=30)
    rules = await ignoring(responses, "Drive 1", "Drive 2", kind="later", until=until)
    assert (await wear(responses, rules)).aside.until == until.isoformat()


@pytest.mark.parametrize("lang", ["en", "fr"])
async def test_an_ignored_disk_comes_back_when_a_counter_rises(wear, ignoring, lang):
    before = with_disks("normal", "normal", smart=TWO)
    after = with_disks(
        "normal", "normal", smart=[{"pending": 8, "reallocated": 5}, {"reallocated": 4}]
    )
    check = await wear(after, await ignoring(before, "Drive 1", "Drive 2"), lang)
    assert (check.status, check.aside) == ("failed", None)
    assert len(check.items) == 1
    said = {
        "en": "Drive 1 got worse since you set it aside: 3, then 5 reallocated sectors.",
        "fr": "Drive 1 a empiré depuis que vous l'avez mis de côté : 3, puis 5 secteurs réalloués.",
    }[lang]
    assert check.observed.endswith(said)


async def test_a_new_disk_in_the_same_bay_inherits_nothing(wear, ignoring):
    before = with_disks("normal", smart=[{"reallocated": 300}])
    rules = await ignoring(before, "Drive 1")
    after = with_disks("normal", smart=[{"reallocated": 2}])
    after[LOAD_INFO]["disks"][0]["serial"] = "ANOTHER"
    assert (await wear(after, rules)).aside is None


async def test_ignoring_a_disk_is_not_a_recovery_and_its_return_rings(state_of, ignoring):
    before = with_disks("normal", "normal", smart=TWO)
    after = with_disks(
        "normal", "normal", smart=[{"pending": 9, "reallocated": 3}, {"reallocated": 4}]
    )
    rules = await ignoring(before, "Drive 1")
    memory = Memory()
    detect(await state_of(before), memory, READ_AT)
    # Ignoré : le contrôle passe au jaune, personne n'annonce « rétabli ».
    assert detect(await state_of(before, rules), memory, LATER) == []
    # Il empire : il sonne, une fois.
    (event,) = detect(await state_of(after, rules), memory, LATER + FLAP_WINDOW)
    assert (event["id"], event["level"], event["ring"]) == (WEAR, "critical", True)
    assert "Drive 1 got worse" in event["observed"]
    assert detect(await state_of(after, rules), memory, LATER + 2 * FLAP_WINDOW) == []
    # Ignoré de nouveau, puis pire encore : il sonne de nouveau.
    again = await ignoring(after, "Drive 1")
    assert detect(await state_of(after, again), memory, LATER + 3 * FLAP_WINDOW) == []
    worse = with_disks(
        "normal", "normal", smart=[{"pending": 12, "reallocated": 3}, {"reallocated": 4}]
    )
    assert len(detect(await state_of(worse, again), memory, LATER + 4 * FLAP_WINDOW)) == 1


async def test_following_a_disk_again_does_not_ring(state_of, ignoring):
    responses = with_disks("normal", "normal", smart=TWO)
    memory = Memory()
    detect(await state_of(responses), memory, READ_AT)
    both = await ignoring(responses, "Drive 1", "Drive 2")
    muted = await state_of(responses, both)
    assert WEAR in muted.muted
    assert detect(muted, memory, LATER) == []
    assert detect(await state_of(responses), memory, LATER + FLAP_WINDOW) == []


async def test_another_disk_that_weakens_rings_while_one_is_ignored(state_of, ignoring):
    before = with_disks("normal", "normal", smart=[{"pending": 8}, {}])
    after = with_disks("normal", "normal", smart=[{"pending": 8}, {"reallocated": 4}])
    rules = await ignoring(before, "Drive 1")
    memory = Memory()
    detect(await state_of(before, rules), memory, READ_AT)
    (event,) = detect(await state_of(after, rules), memory, LATER)
    assert (event["id"], event["level"], event["ring"]) == (WEAR, "warning", True)
