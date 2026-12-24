"""Revue complète du 2026-12-24, lot 3 : fausses alertes et faux « tout va bien » des contrôles.
Chaque essai a été vu en échec avant sa correction. Les cas viennent de vrais NAS (lus par le hub)
ou des états que connaît le code de DSM 7.4 lui-même."""

import copy
from datetime import timedelta

import pytest

from nas_agent.catalog.ops.backup import _task as backup_task
from tests.real_nas import nas_responses, real
from tests.test_checks_2026_11_26 import AT, audit_of, record, smart_with, store  # noqa: F401

STORAGE = "SYNO.Storage.CGI.Storage.load_info"
CERTS = "SYNO.Core.Certificate.CRT.list"
CONTAINERS = "SYNO.Docker.Container.list"


def with_containers(change):
    responses = nas_responses()
    listing = copy.deepcopy(real("docker_container_list"))
    change(listing["containers"])
    responses[CONTAINERS] = listing
    return responses


def with_storage(change):
    responses = nas_responses()
    storage = copy.deepcopy(real("storage_load_info_20261126"))
    change(storage)
    responses[STORAGE] = storage
    return responses


def stopped(code, days):
    at = (AT - timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%S.123456789Z")
    return {"Running": False, "Status": "exited", "ExitCode": code, "FinishedAt": at}


# Conteneurs ---------------------------------------------------------------------------------


async def test_a_container_stopped_cleanly_is_not_unhealthy(audit, settings):
    """Docker garde le dernier état de santé d'un conteneur arrêté (vu sur un vrai NAS)."""

    def change(rows):
        rows[0]["State"].update(stopped(0, 1), Health={"Status": "unhealthy"})

    c = (await audit_of(audit, settings, with_containers(change)))["containers.state"]
    assert (c["status"], c["items"]) == ("ok", [])


async def test_a_container_stopped_long_ago_is_no_longer_news(audit, settings):
    def change(rows):
        rows[0]["State"].update(stopped(2, 390))
        rows[1]["State"].update(stopped(1, 3))

    c = (await audit_of(audit, settings, with_containers(change)))["containers.state"]
    assert c["status"] == "warning"
    assert c["items"] == ["nas-moteur-essai-agent-1 : arrêté seul (code 1)"]


# Certificats --------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("renewable", "days", "status"),
    [(True, 25, "ok"), (True, 20, "warning"), (False, 25, "warning")],
)
async def test_a_certificate_dsm_renews_itself_waits(audit, settings, renewable, days, status):
    """DSM renouvelle un certificat Let's Encrypt près d'expirer, par une tâche hebdomadaire :
    avertir dès 30 jours sonnait à chaque renouvellement."""
    responses = nas_responses()
    certs = copy.deepcopy(real("certificate_list"))
    until = AT + timedelta(days=days, hours=1)
    certs["certificates"][0].update(
        renewable=renewable, valid_till=until.strftime("%b %d %H:%M:%S %Y GMT")
    )
    responses[CERTS] = certs
    check = (await audit_of(audit, settings, responses))["certificates.validity"]
    assert check["status"] == status
    if renewable and status == "warning":
        assert "80" in check["advice"]


async def test_a_certificate_without_a_readable_date_is_unknown(audit, settings):
    responses = nas_responses()
    certs = copy.deepcopy(real("certificate_list"))
    certs["certificates"][0]["valid_till"] = "illisible"
    responses[CERTS] = certs
    check = (await audit_of(audit, settings, responses))["certificates.validity"]
    assert check["status"] == "unknown"


# Stockage -----------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("state", "acting", "status", "observed"),
    [
        ("expanding", True, "ok", "1 groupe de stockage et 1 volume en état normal, une opération en cours."),
        ("add_disk", True, "ok", "1 groupe de stockage et 1 volume en état normal, une opération en cours."),
        ("repairing", True, "warning", "1 groupe de stockage en réparation. D'ici la fin, il supporte un disque en panne de moins."),
        ("degrade", True, "failed", "1 groupe de stockage dégradé."),
        ("crashed", False, "failed", "1 groupe de stockage en panne."),
        ("attention", False, "failed", "1 groupe de stockage à vérifier."),
    ],
)  # fmt: skip
async def test_a_pool_at_work_is_not_a_pool_in_trouble(
    audit, settings, state, acting, status, observed
):
    def change(d):
        d["storagePools"][0].update(status=state, summary_status=state, is_actioning=acting)

    check = (await audit_of(audit, settings, with_storage(change)))["storage.pools"]
    assert (check["status"], check["observed"]) == (status, observed)


async def test_no_pool_read_is_not_all_is_well(audit, settings):
    checks = await audit_of(
        audit, settings, with_storage(lambda d: d.update(storagePools=[], volumes=[]))
    )
    assert checks["storage.pools"]["status"] == "unknown"
    assert checks["storage.volume_usage"]["status"] == "unknown"
    assert "survit" not in checks["storage.redundancy"]["observed"]


async def test_an_unknown_raid_type_is_unknown(audit, settings):
    checks = await audit_of(
        audit,
        settings,
        with_storage(lambda d: d["storagePools"][0].update(device_type="raid_nouveau")),
    )
    assert checks["storage.redundancy"]["status"] == "unknown"


@pytest.mark.parametrize(("days", "status"), [(100, "ok"), (700, "warning")])
async def test_a_schedule_that_never_runs_is_not_a_scrubbing(audit, settings, days, status):
    def change(d):
        d["env"]["data_scrubbing"]["sche_enabled"] = "1"
        d["storagePools"][0].update(
            device_type="raid_5", last_done_time=int((AT - timedelta(days=days)).timestamp())
        )

    check = (await audit_of(audit, settings, with_storage(change)))["storage.scrubbing"]
    assert check["status"] == status
    if status == "warning":
        assert (
            check["observed"] == "Nettoyage des données planifié, mais pas fait depuis 700 jours."
        )


async def test_old_cable_errors_are_history_new_ones_are_not(audit, settings, store):  # noqa: F811
    responses = nas_responses()
    responses["SYNO.Storage.CGI.Smart.get_health_info"] = lambda p: smart_with(crc=166)
    check = (await audit_of(audit, settings, responses, history=store))["storage.disk_wear"]
    assert check["status"] == "ok"
    record(store, "disk_crc", "sata1", [150.0, 166.0], step=timedelta(days=10))
    check = (await audit_of(audit, settings, responses, history=store))["storage.disk_wear"]
    assert check["status"] == "warning"
    assert check["items"] == ["Drive 1 : 166 erreurs de câble (+16 en 30 jours)"]
    assert "câble" in check["advice"]


@pytest.mark.parametrize(("temp", "status"), [(58, "ok"), (66, "warning"), (76, "failed")])
async def test_an_ssd_runs_hotter_than_a_hard_disk(audit, settings, temp, status):
    checks = await audit_of(
        audit, settings, with_storage(lambda d: d["disks"][0].update(isSsd=True, temp=temp))
    )
    assert checks["system.temperature"]["status"] == status


async def test_no_temperature_read_is_unknown(audit, settings):
    responses = with_storage(lambda d: d["disks"][0].update(temp=-1))
    responses["SYNO.DSM.Info.getinfo"] = {
        **responses["SYNO.DSM.Info.getinfo"],
        "temperature": None,
    }
    check = (await audit_of(audit, settings, responses))["system.temperature"]
    assert check["status"] == "unknown"


# Accès --------------------------------------------------------------------------------------


async def test_what_dsm_does_not_say_is_not_reassuring(audit, settings):
    responses = nas_responses()
    smb = real("service_smb")
    responses["SYNO.Core.FileServ.SMB.get"] = {**smb, "smb_min_protocol": None}
    for api in ("SYNO.Core.FileServ.FTP", "SYNO.Backup.Service.NetworkBackup", "SYNO.Core.SNMP"):
        responses[f"{api}.get"] = {}
    responses["SYNO.Core.FileServ.AFP.get"] = {}
    policy = copy.deepcopy(real("password_policy"))
    policy["strong_password"].update(min_length=12)
    del policy["strong_password"]["exclude_common_password"]
    responses["SYNO.Core.User.PasswordPolicy.get"] = policy
    users = responses["SYNO.Core.User.list"]
    responses["SYNO.Core.User.list"] = {
        **users,
        "users": [{k: v for k, v in u.items() if k != "expired"} for u in users["users"]],
    }
    checks = await audit_of(audit, settings, responses)
    assert checks["access.smb1"]["status"] == "unknown"
    assert checks["access.cleartext"]["status"] == "unknown"
    assert checks["accounts.password_policy"]["status"] == "unknown"
    assert checks["accounts.admin_two_factor"]["status"] == "unknown"


async def test_a_firewall_turned_off_is_a_warning(audit, settings):
    """Coupé d'origine dans DSM, et derrière une box ; Synology ne le reproche que sur une
    interface à IP publique (sa règle `firewallDenyCheck`, niveau « info »)."""
    assert (await audit_of(audit, settings))["access.firewall"]["status"] == "warning"


async def test_the_advisor_does_not_say_updates_twice(audit, settings):
    """`updates.dsm` et `updates.packages` le disent déjà, et du jour ; le Conseiller, de sa
    dernière analyse."""
    responses = nas_responses()
    key = "SYNO.Core.SecurityScan.Status.rule_get"
    rules = copy.deepcopy(responses[key])
    items = rules["items"]
    for row in items if isinstance(items, list) else items.values():
        if row.get("status") == "fail" or row.get("severity") not in (None, "", "safe"):
            row.update(id="ruleDB.Update.Package.check_latest_pkg", severity="outOfDate")
    responses[key] = rules
    check = (await audit_of(audit, settings, responses))["security_advisor.critical"]
    assert check["items"] == []


# Hyper Backup -------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("result", "running", "failed"),
    [
        ("resuming", True, False),
        ("cancel", False, False),
        ("suspend", False, False),
        ("done", False, False),
        ("partial", False, True),
        ("failed_checking", False, True),
    ],
)
def test_the_results_hyper_backup_itself_knows(result, running, failed):
    task = backup_task({"task_id": 1, "last_bkp_result": result}, {}, {})
    assert (task.running, task.failed) == (running, failed)


async def test_a_partial_backup_warns(audit, settings):
    responses = nas_responses()
    listing = copy.deepcopy(real("backup_sched_list"))
    for row in listing["task_list"]:
        row["last_bkp_result"] = "partial"
    responses["SYNO.Backup.Task.list"] = listing
    responses["SYNO.Backup.Task.status"] = lambda p: {"last_bkp_result": "partial"}
    check = (await audit_of(audit, settings, responses))["backup.last_result"]
    assert check["status"] == "warning"
    assert check["observed"] == "2 sauvegardes sur 2 incomplètes."
