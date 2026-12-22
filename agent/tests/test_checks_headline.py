"""La première phrase d'un constat nomme le problème (revue du 2026-12-21) : la console et le
téléphone en font le titre d'une ligne de « À faire », les alertes la mettent en tête. Courte,
sans jargon, et sans nom venu du NAS (dossier, tâche, domaine) : ces phrases sortent du hub dans
les alertes. Le détail suit dans une deuxième phrase, ou dans les éléments en cause."""

import copy
from datetime import UTC, datetime

import pytest

from tests.real_nas import nas_responses, real
from tests.test_audit_checks import run, with_shares
from tests.test_checks_2026_11_26 import audit_of

STORAGE = "SYNO.Storage.CGI.Storage.load_info"
CERTS = "SYNO.Core.Certificate.CRT.list"
TASKS = "SYNO.Backup.Task.list"


def headline(check) -> str:
    return check["observed"].split(". ")[0].removesuffix(".")


async def headlines(audit, settings, responses=None, lang=None):
    checks = await audit_of(audit, settings, responses, lang=lang)
    return {k: headline(c) for k, c in checks.items() if c["status"] in ("failed", "warning")}


@pytest.mark.parametrize("lang", ["fr", "en"])
async def test_every_problem_on_the_test_nas_reads_as_a_short_sentence(audit, settings, lang):
    responses = with_shares({"name": "Coffre", "encryption": 1, "vol_path": "/volume1"})
    responses["SYNO.Core.User.list"] = {
        **responses["SYNO.Core.User.list"],
        "users": [{**u, "expired": "normal"} for u in responses["SYNO.Core.User.list"]["users"]],
    }
    responses["SYNO.Core.Terminal.get"] = {
        **responses["SYNO.Core.Terminal.get"],
        "enable_telnet": True,
    }
    found = await headlines(audit, settings, responses, lang)
    assert len(found) > 12
    for check_id, text in found.items():
        assert len(text) <= 80, (check_id, text)
        assert "Coffre" not in text and "Essai" not in text and "synology" not in text, text
        assert "en cause sur" not in text and "at fault" not in text, text


async def test_the_test_nas_in_french(audit, settings):
    found = await headlines(audit, settings)
    assert found["access.firewall"] == "Pare-feu coupé"
    assert found["accounts.admin_two_factor"] == ("2 administrateurs sans double authentification")
    assert found["accounts.password_policy"] == "DSM accepte des mots de passe trop faciles"
    assert found["accounts.protection"] == "Protection des comptes coupée"
    assert found["backup.recent_success"] == "1 sauvegarde sur 2 en retard"
    assert found["backup.last_result"] == "1 sauvegarde sur 2 en échec"
    assert found["backup.integrity"] == "1 sauvegarde sans contrôle d'intégrité récent"
    assert found["backup.offsite"] == "Hyper Backup ne copie rien hors de ce NAS"
    assert found["security_advisor.critical"] == "1 point critique dans Security Advisor"
    assert found["storage.redundancy"] == "1 groupe de stockage sans redondance"


def backups(*names, days_late: int = 0):
    """Les tâches du NAS d'essai, réduites à celles-ci (« Essai local » est en retard)."""
    responses = nas_responses()
    listing = copy.deepcopy(real("backup_sched_list"))
    listing["task_list"] = [t for t in listing["task_list"] if t["name"] in names]
    responses[TASKS] = listing
    return responses


async def test_no_backup_succeeded_says_for_how_long(audit, settings):
    found = await headlines(audit, settings, backups("Essai local"))
    assert found["backup.recent_success"] == (
        "Aucune sauvegarde Hyper Backup réussie depuis 3 jours"
    )
    found = await headlines(audit, settings, backups("Essai local"), "en")
    assert found["backup.recent_success"] == "No successful Hyper Backup backup for 3 days"


async def test_an_unscheduled_backup_and_a_single_failed_one(audit, settings):
    found = await headlines(audit, settings, backups("Essai en échec"))
    assert found["backup.recent_success"] == "1 sauvegarde sans planning"
    assert found["backup.last_result"] == "La dernière sauvegarde a échoué"


@pytest.mark.parametrize(
    ("till", "fr", "en"),
    [
        (
            "Nov 30 10:00:00 2026 GMT",
            "Un certificat expire dans 21 jours",
            "A certificate expires in 21 days",
        ),
        (
            "Nov  6 10:00:00 2026 GMT",
            "Un certificat est expiré depuis 3 jours",
            "A certificate expired 3 days ago",
        ),
    ],
)
async def test_a_certificate_says_when(audit, settings, till, fr, en):
    responses = nas_responses()
    certs = real("certificate_list")
    certs["certificates"][0]["valid_till"] = till
    responses[CERTS] = certs
    assert (await headlines(audit, settings, responses))["certificates.validity"] == fr
    assert (await headlines(audit, settings, responses, "en"))["certificates.validity"] == en


async def test_a_full_volume_is_named_with_what_is_left(audit, settings):
    responses = nas_responses()
    storage = copy.deepcopy(real("storage_load_info"))
    size = storage["volumes"][0]["size"]
    storage["volumes"][0]["size"] = {
        **size,
        "total": str(10 * 1024**4),
        "used": str(int(8.4 * 1024**4)),
    }
    responses[STORAGE] = storage
    assert (await headlines(audit, settings, responses))["storage.volume_usage"] == (
        "Volume 1 rempli à 84 %, 1,6 To libres"
    )
    assert (await headlines(audit, settings, responses, "en"))["storage.volume_usage"] == (
        "Volume 1 is 84% full, 1.6 TB free"
    )


async def test_a_hot_disk_says_how_hot(audit, settings):
    responses = nas_responses()
    storage = copy.deepcopy(real("storage_load_info"))
    storage["disks"][0]["temp"] = 61
    responses[STORAGE] = storage
    found = await headlines(audit, settings, responses)
    assert found["system.temperature"] == "Un disque est trop chaud, 61 °C"


async def test_security_advisor_not_run_for_weeks(audit, settings):
    later = datetime(2027, 1, 15, 9, 0, tzinfo=UTC)
    data = await run(audit, settings, at=later)
    check = {c["id"]: c for c in data["checks"]}["security_advisor.critical"]
    # Le point critique passe avant l'âge de l'analyse, qui reste dit ensuite.
    assert headline(check) == "1 point critique dans Security Advisor"
    assert "il y a 67 jours" in check["observed"]
    responses = nas_responses()
    rules = copy.deepcopy(real("advisor_rules"))
    for rule in rules["items"].values():
        rule["status"] = "pass"
    responses["SYNO.Core.SecurityScan.Status.rule_get"] = rules
    data = await run(audit, settings, responses, at=later)
    check = {c["id"]: c for c in data["checks"]}["security_advisor.critical"]
    assert headline(check) == "Security Advisor n'a rien analysé depuis 67 jours"
