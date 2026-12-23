"""storage.smart et les ajouts de storage.overview (redondance, nettoyage des données)."""

import copy

from nas_agent.catalog.ops import build_catalog
from nas_agent.catalog.ops.checks_base import size_text
from nas_agent.dsm.gateway import DsmError, DsmUnsupported
from nas_agent.engine import Engine
from tests.conftest import FakeDsm, load_fixture, principal

LOAD = "SYNO.Storage.CGI.Storage.load_info"
HEALTH = "SYNO.Storage.CGI.Smart.get_health_info"
TESTS = "SYNO.Core.Storage.Disk.get_smart_test_log"
SCHED = "SYNO.Storage.CGI.Smart.Scheduler.list"


def real():
    return {
        LOAD: load_fixture("ds420p_dsm741_storage_load_info_20261126"),
        HEALTH: lambda p: load_fixture("ds420p_dsm741_smart_health_sata1"),
        TESTS: lambda p: load_fixture("ds420p_dsm741_smart_test_log_sata1"),
        SCHED: load_fixture("ds420p_dsm741_smart_scheduler_list"),
    }


async def run(responses, audit, settings, op="storage.smart"):
    dsm = FakeDsm(responses)
    engine = Engine(build_catalog(), dsm, audit, settings)
    env = await engine.run(op, {}, principal("storage:read"), channel="rest", client_ip=None)
    return env.data, dsm


async def test_real_ds420p_disk_is_sound_and_old(audit, settings):
    data, dsm = await run(real(), audit, settings)
    (disk,) = data["disks"]
    assert {k: disk[k] for k in disk if k != "attributes"} == {
        "id": "sata1",
        "device": "/dev/sata1",
        "name": "Drive 1",
        "model": disk["model"],
        "is_ssd": False,
        "smart_status": "normal",
        "power_on_hours": 46982,
        "reallocated_sectors": 0,
        "pending_sectors": 0,
        "uncorrectable_sectors": 0,
        "reported_uncorrect": 0,
        "command_timeouts": 0,
        "crc_errors": 0,
        "ssd_life_pct": None,
        "failing_attributes": [],
        "last_test_result": "completed",
        "last_test_at": None,
    }
    power = next(a for a in disk["attributes"] if a["id"] == 9)
    assert power == {
        "id": 9,
        "name": "Power_On_Hours",
        "current": 47,
        "worst": 47,
        "threshold": 0,
        "raw": "46982",
        "status": "OK",
    }
    assert data["scheduled_tests"] == []
    assert ("SYNO.Storage.CGI.Smart", "get_health_info", {"device": "/dev/sata1"}) in dsm.calls


async def test_failing_disk_counts_and_scheduled_tests(audit, settings):
    health = load_fixture("ds420p_dsm741_smart_health_sata1")
    sick = copy.deepcopy(health)
    for attr in sick["healthInfo"]["smartInfo"]:
        if attr["id"] in ("5", "197", "199"):
            attr["raw"] = {"5": "24", "197": "8", "199": "3"}[attr["id"]]
    sick["healthInfo"]["overview"]["smart_fail"] = ["Reallocated_Sector_Ct"]
    log = load_fixture("ds420p_dsm741_smart_test_log_sata1")
    log["testInfo"][0]["latest_test_result"] = "damage"
    log["latest_test_time"] = "2026-11-20 03:00:12"
    responses = {
        **real(),
        HEALTH: lambda p: sick,
        TESTS: lambda p: log,
        # Champs lus par l'interface de DSM (Gestionnaire de stockage, planificateur de tests).
        SCHED: {
            "items": [
                {
                    "enabled": True,
                    "id": 1,
                    "can_run": True,
                    "task_name": "Test rapide",
                    "app_name": "Storage Manager",
                    "action": "S.M.A.R.T. Test - Quick test",
                    "next_trigger_time": "2026-11-29 03:00",
                },
                {
                    "enabled": False,
                    "id": 2,
                    "task_name": "Test étendu",
                    "action": "S.M.A.R.T. Test - Extended test",
                    "next_trigger_time": "",
                },
            ],
            "total": 2,
        },
    }
    data, _ = await run(responses, audit, settings)
    (disk,) = data["disks"]
    assert (disk["reallocated_sectors"], disk["pending_sectors"], disk["crc_errors"]) == (24, 8, 3)
    assert disk["failing_attributes"] == ["Reallocated_Sector_Ct"]
    assert (disk["last_test_result"], disk["last_test_at"]) == ("damage", "2026-11-20T03:00:12")
    assert data["scheduled_tests"] == [
        {
            "name": "Test rapide",
            "action": "S.M.A.R.T. Test - Quick test",
            "enabled": True,
            "next_run": "2026-11-29T03:00:00",
        },
        {
            "name": "Test étendu",
            "action": "S.M.A.R.T. Test - Extended test",
            "enabled": False,
            "next_run": None,
        },
    ]


async def test_ssd_life_and_missing_optional_reads(audit, settings):
    health = load_fixture("ds420p_dsm741_smart_health_sata1")
    health["healthInfo"]["overview"]["remain_life"] = {"trustable": True, "value": 7}
    health["healthInfo"]["overview"]["isSsd"] = True
    responses = {
        **real(),
        HEALTH: lambda p: health,
        TESTS: DsmError(105),
        SCHED: DsmUnsupported("absent"),
    }
    data, _ = await run(responses, audit, settings)
    (disk,) = data["disks"]
    assert (disk["is_ssd"], disk["ssd_life_pct"], disk["last_test_result"]) == (True, 7, None)
    assert data["scheduled_tests"] is None


async def test_overview_pool_redundancy_and_scrubbing(audit, settings):
    data, _ = await run(real(), audit, settings, op="storage.overview")
    (pool,) = data["pools"]
    assert (pool["raid"], pool["redundant"]) == ("shr_without_disk_protect", False)
    assert (pool["scrubbing_last_at"], pool["scrubbing_scheduled"]) == (None, False)
    assert data["scrubbing_schedule_enabled"] is False
    raid5 = load_fixture("ds420p_dsm741_storage_load_info_20261126")
    raid5["storagePools"][0].update(
        device_type="raid_5", last_done_time=1790000000, is_scheduled=True
    )
    raid5["env"]["data_scrubbing"]["sche_enabled"] = "1"
    data, _ = await run({LOAD: raid5}, audit, settings, op="storage.overview")
    (pool,) = data["pools"]
    assert (pool["redundant"], pool["scrubbing_last_at"]) == (True, "2026-09-21T14:13:20Z")
    assert data["scrubbing_schedule_enabled"] is True


async def test_overview_pool_says_what_it_is_doing(audit, settings):
    # Vu sur un vrai NAS le 2026-12-21, pendant un nettoyage planifié : état
    # « background_scrubbing », « schedule_running », avancement en texte.
    data, _ = await run(real(), audit, settings, op="storage.overview")
    (pool,) = data["pools"]
    assert (pool["number"], pool["activity"], pool["activity_pct"]) == (1, None, None)
    busy = load_fixture("ds420p_dsm741_storage_load_info_20261126")
    busy["storagePools"][0].update(
        status="background_scrubbing",
        scrubbingStatus="schedule_running",
        progress={"cur_step": 0, "percent": "7.63", "step": "waiting", "total_step": 0},
    )
    data, _ = await run({LOAD: busy}, audit, settings, op="storage.overview")
    (pool,) = data["pools"]
    assert (pool["activity"], pool["activity_pct"]) == ("scrubbing", 7.63)
    # C'est la planification de DSM qui l'a lancé : ni une panne, ni quelqu'un (2026-12-23).
    assert pool["activity_scheduled"] is True
    # Une reconstruction donne son propre état ; un pourcentage absurde n'est pas repris.
    busy["storagePools"][0].update(
        status="repairing", scrubbingStatus="ready", progress={"percent": "142"}
    )
    data, _ = await run({LOAD: busy}, audit, settings, op="storage.overview")
    (pool,) = data["pools"]
    assert (pool["activity"], pool["activity_pct"]) == ("repairing", None)
    assert pool["activity_scheduled"] is False


async def test_volumes_and_pools_come_in_their_own_order(audit, settings):
    """DSM les rend dans le désordre (vu le 2026-12-22 : volume 3, 2, 4, 1)."""
    responses = real()
    load = copy.deepcopy(responses[LOAD])
    volume, pool = load["volumes"][0], load["storagePools"][0]
    order = (3, 10, 2, 1)
    load["volumes"] = [{**volume, "id": f"volume_{n}", "vol_path": f"/volume{n}"} for n in order]
    load["storagePools"] = [{**pool, "id": f"reuse_{n}", "num_id": n} for n in order]
    responses[LOAD] = load
    data, _ = await run(responses, audit, settings, "storage.overview")
    assert [v["path"] for v in data["volumes"]] == ["/volume1", "/volume2", "/volume3", "/volume10"]
    assert [p["number"] for p in data["pools"]] == [1, 2, 3, 10]


def test_a_size_never_shows_a_thousand():
    assert size_text(1004 * 1024**3) == "1 To"
    assert size_text(999 * 1024**3, "en") == "999 GB"


# Ce que DSM rend d'un disque M.2 (relevé du 2026-12-23, valeurs changées) : sa propre liste, dont
# les numéros sont ceux des lignes de « nvme smart-log », pas ceux des attributs SMART.
NVME = (
    ("Critical Warning", "0"),
    ("Temperature", "31 C"),
    ("Available Spare", "100%"),
    ("Available Spare Threshold", "5%"),
    ("Percentage Used", "23%"),
    ("Data Units Read", "1755350"),
    ("Data Units Written", "1646806"),
    ("Host Read Commands", "28278"),
    ("Host Write Commands", "42791"),
    ("Controller Busy Time", "24678"),
    ("Power Cycles", "79"),
    ("Power On Hours", "48169"),
    ("Unsafe Shutdowns", "53"),
    ("Media errors", "0"),
    ("Number of error log entries", "52"),
)


def nvme(**raw):
    load = load_fixture("ds420p_dsm741_storage_load_info_20261126")
    load["disks"] = [{**load["disks"][0], "device": "/dev/nvme0n1", "id": "nvme0n1"}]
    health = load_fixture("ds420p_dsm741_smart_health_sata1")
    overview = health["healthInfo"]["overview"]
    overview.update(isSsd=True, remain_life={"trustable": True, "value": 77}, poweron="")
    health["healthInfo"]["smartInfo"] = [
        {"id": str(i), "name": name, "raw": raw.get(name.replace(" ", "_"), value), "status": "OK"}
        for i, (name, value) in enumerate(NVME, start=1)
    ]
    return {**real(), LOAD: load, HEALTH: lambda p: health}


async def test_nvme_wear_is_never_read_as_bad_sectors(audit, settings):
    """« Percentage Used » porte le numéro 5, comme les secteurs réalloués d'un disque SATA : un
    SSD sain, usé à 23 %, était dit « 23 secteurs réalloués » (2026-12-23)."""
    data, _ = await run(nvme(), audit, settings)
    (disk,) = data["disks"]
    sectors = ("reallocated_sectors", "pending_sectors", "uncorrectable_sectors", "crc_errors")
    assert [disk[k] for k in sectors] == [None] * 4
    assert (disk["ssd_life_pct"], disk["power_on_hours"]) == (77, 48169)
    assert (disk["reported_uncorrect"], disk["command_timeouts"]) == (0, None)


async def test_nvme_media_errors_are_reported(audit, settings):
    data, _ = await run(nvme(Media_errors="4"), audit, settings)
    assert data["disks"][0]["reported_uncorrect"] == 4
