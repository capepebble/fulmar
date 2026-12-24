import copy
import json
from dataclasses import replace
from datetime import UTC, datetime

import pytest

from nas_agent.aside import Aside
from nas_agent.catalog.ops import build_catalog
from nas_agent.catalog.ops.checks import _ago
from nas_agent.catalog.ops.checks_help import CAUTION, WHY
from nas_agent.config import AuditThresholds
from nas_agent.dsm.gateway import DsmError, DsmNoAnswer, DsmUnreachable, DsmUnsupported
from nas_agent.engine import Engine, OpError
from nas_agent.relay.alerts import Memory, detect
from nas_agent.relay.state import BuiltState
from tests.conftest import FakeDsm, load_fixture, principal
from tests.real_nas import SynologyPages, nas_responses, real

# Heure UTC de la dernière lecture du NAS d'essai (10:37:57 à l'heure du NAS, UTC+1).
READ_AT = datetime(2026, 11, 9, 9, 37, 57, tzinfo=UTC)


async def run(audit, settings, responses=None, *scopes, at=READ_AT, lang=None):
    dsm = FakeDsm(nas_responses() if responses is None else responses)
    engine = Engine(build_catalog(), dsm, audit, settings, wall_clock=lambda: at)
    engine.synology = SynologyPages()
    env = await engine.run(
        "audit.checks",
        {},
        principal(*(scopes or ("audit:checks",))),
        channel="rest",
        client_ip=None,
        lang=lang,
    )
    return env.data


def by_id(data):
    return {c["id"]: c for c in data["checks"]}


def statuses(data):
    return {c["id"]: c["status"] for c in data["checks"]}


# Réponses réelles du NAS d'essai (DS420+, DSM 7.4.1), nettoyées : la forme qui fait foi.


async def test_audit_real_ds420p_dsm741(audit, settings):
    data = await run(audit, settings)
    assert statuses(data) == {
        "system.reachable": "ok",
        "system.releveur": "ok",
        "system.cpu": "ok",
        "system.memory": "ok",
        "system.temperature": "ok",
        "system.ntp": "ok",
        "updates.dsm": "ok",
        "updates.packages": "ok",
        "updates.reboot": "ok",
        "updates.advisories": "failed",
        "updates.lifecycle": "ok",
        "accounts.admin_two_factor": "failed",
        "accounts.builtin_admin": "ok",
        "accounts.guest": "ok",
        "accounts.password_policy": "warning",
        "accounts.protection": "warning",
        "access.ssh": "warning",
        "access.telnet": "ok",
        "access.firewall": "warning",
        "access.auto_block": "ok",
        "access.quickconnect": "ok",
        "access.smb1": "ok",
        "access.cleartext": "ok",
        "access.https": "warning",
        "access.logins": "ok",
        "certificates.validity": "ok",
        "backup.tasks": "ok",
        "backup.recent_success": "failed",
        "backup.last_result": "failed",
        "backup.integrity": "warning",
        "backup.offsite": "warning",
        "backup.coverage": "warning",
        "backup.encryption": "ok",
        "backup.vault_received": "ok",
        "backup.abb_devices": "ok",
        "backup.cloud_accounts": "ok",
        "backup.abb_offsite": "ok",
        "storage.volume_usage": "ok",
        "storage.disks": "ok",
        "storage.pools": "ok",
        "storage.disk_wear": "ok",
        "storage.smart_tests": "warning",
        "storage.scrubbing": "ok",
        "storage.redundancy": "warning",
        "containers.state": "ok",
        "ups.configured": "warning",
        "security_advisor.critical": "failed",
        "shares.encrypted_mounted": "ok",
        "shares.recycle_bin": "warning",
        "shares.snapshots": "warning",
        "shares.file_activity": "ok",
    }
    assert data["summary"] == {
        "status": "failed",
        "total": 51,
        "ok": 33,
        "warning": 13,
        "failed": 5,
        "unknown": 0,
        "aside": 0,
    }
    # Active Backup for Business n'était pas installé lors de ces lectures.
    assert data["unavailable"] == [
        {"op": "backup.activebackup", "reason": "unsupported", "dsm_code": None}
    ]
    assert data["thresholds"] == {
        "volume_warning_pct": 80,
        "volume_failure_pct": 90,
        "volume_warning_free_gb": 5120,
        "volume_failure_free_gb": 1024,
        "volume_limits": {},
        "certificate_min_days": 30,
        "certificate_renewed_min_days": 21,
        "backup_max_age_hours": 26,
        "integrity_max_age_days": 35,
        "advisor_max_age_days": 30,
        "cpu_warning_pct": 90,
        "memory_warning_pct": 90,
        "disk_temperature_warning_c": 50,
        "disk_temperature_failure_c": 60,
        "ssd_temperature_warning_c": 65,
        "ssd_temperature_failure_c": 75,
        "system_temperature_warning_c": 70,
        "unreachable_minutes": 5,
        "scrubbing_max_age_days": 180,
        "scrubbing_scheduled_max_age_days": 400,
        "container_stopped_days": 30,
        "password_min_length": 10,
        "login_failures_warning": 10,
        "login_burst": 20,
        "mass_change_count": 200,
        "pc_backup_max_age_days": 7,
        "vault_max_age_days": 8,
        "vault_receiving_max_days": 2,
        "vault_first_copy_max_days": 30,
    }
    checks = by_id(data)
    # Lu en Update 1 le 2026-11-09 : SA-26:21 (2026-11-19) le touche, l'Update 2 le corrige.
    assert checks["updates.advisories"]["items"] == [
        "Synology-SA-26:21, critique : DSM 7.4.1-90080-2 la corrige, annoncée pour le 2026-11-20"
    ]
    assert checks["updates.lifecycle"]["observed"] == (
        "Synology suit le DS420+ : mises à jour complètes."
    )
    assert checks["accounts.admin_two_factor"] == {
        "id": "accounts.admin_two_factor",
        "category": "accounts",
        "title": "Double authentification des administrateurs",
        "severity": "high",
        "status": "failed",
        "observed": "2 administrateurs sans double authentification. Elle n'est imposée à "
        "personne.",
        "expected": "Tous les administrateurs actifs ont la double authentification.",
        "advice": "Activer la double authentification sur chaque compte administrateur, puis "
        "l'imposer aux administrateurs (Panneau de configuration, Sécurité, Compte). Fulmar n'a "
        "pas de compte : rien de son côté ne s'en trouve bloqué.",
        "why": WHY["accounts.admin_two_factor"]("fr"),
        "caution": CAUTION["accounts.admin_two_factor"]("fr"),
        "items": [],
        "levels": [],
        "sources": ["users.list", "security.settings"],
        "aside": None,
        "items_aside": [],
    }
    # « Essai local » : planifiée chaque jour, dernière réussite le 6 à 16 h 15 (heure du NAS).
    assert checks["backup.recent_success"]["items"] == [
        "Essai en échec : sans planning, dernière réussite il y a 18 h",
        "Essai local : dernière réussite il y a 3 jours, au plus 26 h attendues",
    ]
    assert checks["backup.last_result"]["items"] == ["Essai en échec : failed_checking"]
    assert checks["backup.integrity"]["items"] == ["Essai en échec : jamais contrôlée"]
    assert checks["security_advisor.critical"]["items"] == [
        "ruleDB.Terminal.SSH.sshPortCheck (risk)"
    ]
    assert checks["access.ssh"]["observed"] == "SSH ouvert, port 22."
    # Accord au singulier, vu en direct sur le NAS d'essai.
    assert checks["certificates.validity"]["observed"] == "1 certificat utilisé, valide."
    assert checks["storage.disks"]["observed"] == "1 disque, sain."
    # Ajouts du 2026-11-26, vus sur le NAS d'essai : un disque de 5 ans, seul, sans protection.
    assert checks["storage.disk_wear"]["observed"] == (
        "1 disque sans signe d'usure, le plus ancien en marche depuis 5,4 ans."
    )
    assert checks["storage.redundancy"]["items"] == ["/volume1 : SHR sans protection"]
    assert checks["backup.coverage"]["items"] == ["Compta été", "docker", "homes"]
    # Fulmar ne lit que les tâches Hyper Backup : il ne dit pas « dans aucune sauvegarde »
    # (réplication, Cloud Sync, USB Copy lui échappent ; vu le 2026-12-11 sur le DS1821+).
    assert checks["backup.coverage"]["observed"] == (
        "3 dossiers partagés dans aucune tâche Hyper Backup."
    )
    assert checks["backup.coverage"]["expected"] == (
        "Chaque dossier partagé est dans une tâche Hyper Backup."
    )
    assert checks["accounts.password_policy"]["items"] == [
        "longueur minimale 8 (au moins 10 attendus)",
        "mots de passe courants acceptés",
    ]
    assert checks["containers.state"]["observed"] == (
        "5 conteneurs, 5 en marche, aucun en difficulté."
    )
    assert checks["system.cpu"]["observed"] == "Processeur à 3 % en ce moment."
    assert checks["access.logins"]["observed"] == "3 échecs de connexion en 24 h."
    # Sans personal:read, les adresses ne sortent pas.
    assert checks["access.logins"]["items"] == []
    assert checks["shares.file_activity"]["observed"] == (
        "2 suppressions et 2 renommages en 24 h, aucune rafale."
    )
    assert checks["shares.snapshots"]["severity"] == "info"
    assert checks["shares.snapshots"]["items"] == ["Compta été", "docker", "homes", "sauvegardes"]
    assert checks["access.firewall"]["advice"]
    assert checks["updates.dsm"]["advice"] is None


async def test_audit_names_accounts_only_with_personal_read(audit, settings):
    data = await run(audit, settings, None, "audit:checks", "personal:read")
    # Le compte « claude » de l'ancien agent n'est plus mis à part : un administrateur sans
    # double authentification comme un autre (bloc 1 du 2026-12-08).
    assert by_id(data)["accounts.admin_two_factor"]["items"] == ["utilisateur", "claude"]
    data = await run(audit, settings, None, "audit:checks", "system:read", "security:read")
    assert by_id(data)["accounts.admin_two_factor"]["items"] == []


async def test_audit_needs_audit_checks_only(audit, settings):
    with pytest.raises(OpError) as info:
        await run(audit, settings, None, "system:read", "storage:read", "personal:read")
    assert info.value.status == 403


async def test_audit_journal_scope_does_not_open_checks(audit, settings):
    # Un jeton fait pour lire le journal de l'agent ne voit pas l'état de sécurité du NAS.
    with pytest.raises(OpError) as info:
        await run(audit, settings, None, "audit:read")
    assert info.value.status == 403


async def test_audit_unavailable_read_gives_unknown(audit, settings):
    responses = nas_responses()
    responses["SYNO.Core.SecurityScan.Conf.get"] = DsmUnsupported("SYNO.Core.SecurityScan.Conf")
    responses["SYNO.Core.ExternalDevice.UPS.get"] = DsmError(105)
    data = await run(audit, settings, responses)
    checks = by_id(data)
    assert checks["security_advisor.critical"]["status"] == "unknown"
    assert checks["security_advisor.critical"]["observed"] == (
        "Lecture impossible : security.advisor n'est pas pris en charge par ce NAS."
    )
    assert checks["ups.configured"]["observed"] == (
        "Lecture impossible : DSM a refusé ups.status (code 105)."
    )
    assert data["unavailable"] == [
        {"op": "ups.status", "reason": "dsm_error", "dsm_code": 105},
        {"op": "security.advisor", "reason": "unsupported", "dsm_code": None},
        {"op": "backup.activebackup", "reason": "unsupported", "dsm_code": None},
    ]
    assert data["summary"]["unknown"] == 2


async def test_audit_without_hyper_backup(audit, settings):
    responses = nas_responses()
    responses["SYNO.Backup.Task.list"] = DsmUnsupported("SYNO.Backup.Task")
    checks = by_id(await run(audit, settings, responses))
    # Une seule cause, un seul point (2026-12-22, trois par NAS sur un vrai parc) : son propre
    # contrôle le dit, les autres sont sans objet.
    assert checks["backup.tasks"]["status"] == "warning"
    assert checks["backup.tasks"]["observed"] == (
        "Hyper Backup ne sauvegarde rien. Le paquet est absent ou arrêté."
    )
    for check in (
        "backup.recent_success",
        "backup.offsite",
        "backup.coverage",
        "backup.last_result",
        "backup.integrity",
    ):
        assert checks[check]["status"] == "ok"
        assert checks[check]["observed"] == "Sans objet : Hyper Backup est absent ou arrêté."


async def test_audit_with_hyper_backup_but_no_task(audit, settings):
    """Retour d'essai du 2026-12-21 : Hyper Backup installé sans tâche, « tâches en erreur » et
    « vérification d'intégrité » disaient « inconnu ». Sans objet : l'absence de sauvegarde est
    dite une fois, par `backup.tasks` (2026-12-22)."""
    responses = nas_responses()
    responses["SYNO.Backup.Task.list"] = {
        **responses["SYNO.Backup.Task.list"],
        "task_list": [],
        "total": 0,
    }
    checks = by_id(await run(audit, settings, responses))
    assert checks["backup.tasks"]["status"] == "warning"
    assert checks["backup.tasks"]["observed"] == (
        "Hyper Backup ne sauvegarde rien. Ce NAS n'a aucune tâche."
    )
    for check in (
        "backup.recent_success",
        "backup.offsite",
        "backup.coverage",
        "backup.last_result",
        "backup.integrity",
    ):
        assert checks[check]["status"] == "ok", check
        assert checks[check]["observed"].startswith("Sans objet"), check


async def test_audit_fails_when_dsm_is_unreachable(audit, settings):
    responses = nas_responses()
    responses["SYNO.Core.User.list"] = DsmUnreachable("x")
    with pytest.raises(OpError) as info:
        await run(audit, settings, responses)
    assert info.value.status == 503


def silence(responses, prefix):
    """Les appels de cette API restent sans réponse."""
    names = [name for name in responses if name.startswith(prefix)]
    assert names
    return responses | dict.fromkeys(names, DsmNoAnswer("x"))


async def test_one_silent_package_costs_only_its_checks(audit, settings):
    # Premier passage sur le premier vrai NAS (2026-12-03) : les 48 contrôles étaient perdus.
    before = statuses(await run(audit, settings))
    responses = silence(nas_responses(), "SYNO.ActiveBackupGSuite")
    data = await run(audit, settings, responses)
    after = statuses(data)
    assert {c for c in before if before[c] != after[c]} == {"backup.cloud_accounts"}
    check = by_id(data)["backup.cloud_accounts"]
    assert (check["status"], check["observed"]) == (
        "unknown",
        "Lecture impossible : backup.activebackup_cloud n'a pas répondu à temps.",
    )
    assert data["unavailable"][-1]["reason"] == "no_answer"


async def test_a_silent_secondary_read_never_makes_a_false_verdict(audit, settings):
    # « Dossiers sauvegardés » lit aussi Active Backup, par une fonction d'aide : sans elle, un
    # dossier qui reçoit des sauvegardes passerait pour oublié.
    responses = silence(nas_responses(), "SYNO.ActiveBackup.")
    checks = by_id(await run(audit, settings, responses))
    assert checks["backup.coverage"]["status"] == "unknown"
    assert "backup.activebackup" in checks["backup.coverage"]["observed"]


async def test_backup_age_needs_the_nas_offset(audit, settings):
    # Sans l'heure du NAS, les heures locales de Hyper Backup ne se comparent à rien.
    responses = nas_responses()
    responses["SYNO.Core.System.info"] = DsmUnsupported("SYNO.Core.System")
    checks = by_id(await run(audit, settings, responses))
    assert checks["backup.recent_success"]["items"] == [
        "Essai en échec : sans planning",
        "Essai local : âge inconnu, heure du NAS illisible",
    ]
    assert checks["backup.recent_success"]["status"] == "warning"
    # « Jamais contrôlée » se lit sans l'heure : un avertissement certain passe avant l'inconnu.
    assert checks["backup.integrity"]["items"] == [
        "Essai en échec : jamais contrôlée",
        "Essai local : âge inconnu, heure du NAS illisible",
    ]
    assert checks["backup.integrity"]["status"] == "warning"


async def test_backup_weekly_schedule_allows_a_week(audit, settings):
    responses = nas_responses()
    status = real("backup_sched_status_1")
    status["schedule"]["schedule"]["week_name"] = "4"  # le jeudi
    responses["SYNO.Backup.Task.status"] = lambda p: (
        status if p["task_id"] == 1 else real("backup_sched_status_2")
    )
    checks = by_id(await run(audit, settings, responses))
    assert checks["backup.recent_success"]["items"] == [
        "Essai en échec : sans planning, dernière réussite il y a 18 h"
    ]
    assert checks["backup.recent_success"]["status"] == "warning"


async def test_integrity_check_too_old(audit, settings):
    later = datetime(2026, 12, 20, 9, 0, tzinfo=UTC)
    # L'heure du NAS suit l'horloge (UTC+1) : sinon l'agent la juge fausse et l'âge est inconnu.
    responses = nas_responses()
    responses["SYNO.Core.System.info"] = {**real("system_info"), "time": "2026-12-20 10:00:00"}
    checks = by_id(await run(audit, settings, responses, at=later))
    assert checks["backup.integrity"]["items"] == [
        "Essai en échec : jamais contrôlée",
        "Essai local : dernier contrôle il y a 41 jours, au plus 35 attendus",
    ]


@pytest.mark.parametrize(("used_pct", "status"), [(79, "ok"), (85, "warning"), (95, "failed")])
async def test_volume_thresholds(audit, settings, used_pct, status):
    responses = nas_responses()
    storage = real("storage_load_info")
    storage["volumes"][0]["size"].update(total="1000", used=str(used_pct * 10))
    responses["SYNO.Storage.CGI.Storage.load_info"] = storage
    check = by_id(await run(audit, settings, responses))["storage.volume_usage"]
    assert check["status"] == status
    free = f"{(100 - used_pct) * 10} o"
    assert check["items"] == ([] if status == "ok" else [f"/volume1 : {used_pct} %, {free} libres"])


TIB = 1024**4


def big_volume(responses, total_tib, free_tib):
    storage = real("storage_load_info")
    total = round(total_tib * TIB)
    storage["volumes"][0]["size"].update(total=str(total), used=str(total - round(free_tib * TIB)))
    responses["SYNO.Storage.CGI.Storage.load_info"] = storage
    return responses


@pytest.mark.parametrize(
    ("free_tib", "status"),
    [(11.3, "ok"), (4.5, "warning"), (0.6, "failed")],
)
async def test_a_big_volume_counts_its_free_space(audit, settings, free_tib, status):
    # Retour d'essai du 2026-12-21 : 87 % d'un volume de 87 To, avec 11 To libres, n'est pas à
    # surveiller ; il le devient sous 5 To libres, et en échec sous 1 To.
    responses = big_volume(nas_responses(), 87, free_tib)
    check = by_id(await run(audit, settings, responses))["storage.volume_usage"]
    assert check["status"] == status


async def test_a_volume_can_have_its_own_limits(audit, settings):
    from nas_agent.config import VolumeLimit

    limits = {"/volume1": VolumeLimit(warning_free_gb=12 * 1024, failure_free_gb=3 * 1024)}
    tuned = replace(settings, audit=AuditThresholds(volume_limits=limits))
    responses = big_volume(nas_responses(), 87, 11.3)
    check = by_id(await run(audit, tuned, responses))["storage.volume_usage"]
    assert check["status"] == "warning"
    assert check["items"] == ["/volume1 : 87 %, 11,3 To libres"]
    # Un réglage par volume ne regarde que la place libre, quel que soit le pourcentage.
    small = big_volume(nas_responses(), 20, 2.5)
    check = by_id(await run(audit, tuned, small))["storage.volume_usage"]
    assert (check["status"], check["items"]) == ("failed", ["/volume1 : 87,5 %, 2,5 To libres"])


async def test_thresholds_come_from_settings(audit, settings):
    responses = nas_responses()
    storage = real("storage_load_info")
    storage["volumes"][0]["size"].update(total="1000", used="750")
    responses["SYNO.Storage.CGI.Storage.load_info"] = storage
    tuned = replace(settings, audit=AuditThresholds(volume_warning_pct=70, volume_failure_pct=75))
    data = await run(audit, tuned, responses)
    assert by_id(data)["storage.volume_usage"]["status"] == "failed"
    assert data["thresholds"]["volume_warning_pct"] == 70


@pytest.mark.parametrize(
    ("valid_till", "status"),
    [("Nov 20 11:56:52 2026 GMT", "warning"), ("Nov  1 11:56:52 2026 GMT", "failed")],
)
async def test_certificate_in_use_expiring(audit, settings, valid_till, status):
    responses = nas_responses()
    certs = real("certificate_list")
    certs["certificates"][0]["valid_till"] = valid_till
    responses["SYNO.Core.Certificate.CRT.list"] = certs
    check = by_id(await run(audit, settings, responses))["certificates.validity"]
    assert check["status"] == status and check["items"][0].startswith("synology : ")


async def test_two_factor_enforced_is_only_a_warning(audit, settings):
    # Imposée : chaque administrateur la règle à sa prochaine connexion.
    responses = nas_responses()
    responses["SYNO.Core.OTP.EnforcePolicy.get"] = {"otp_enforce_option": "admin"}
    check = by_id(await run(audit, settings, responses))["accounts.admin_two_factor"]
    assert check["status"] == "warning"
    assert check["observed"].endswith("Elle est imposée aux administrateurs.")


def with_shares(*extra):
    responses = nas_responses()
    shares = real("share_list")
    shares["shares"] = [*shares["shares"], *extra]
    responses["SYNO.Core.Share.list"] = shares
    known = {s["name"] for s in real("share_list")["shares"]}

    # Les dossiers ajoutés n'ont pas d'instantané : réponse vide, comme DSM la donne.
    def snaps(kind, empty):
        real_one = responses[kind]
        return lambda p: real_one(p) if json.loads(p["name"]) in known else empty

    responses["SYNO.Core.Share.Snapshot.list"] = snaps(
        "SYNO.Core.Share.Snapshot.list", {"snapshots": [], "total": 0}
    )
    responses["SYNO.Core.Share.Snapshot.get_schedule"] = snaps(
        "SYNO.Core.Share.Snapshot.get_schedule", {"enable_snapshot_schedule": False}
    )
    return responses


async def test_no_encrypted_folder_is_not_applicable(audit, settings):
    check = by_id(await run(audit, settings))["shares.encrypted_mounted"]
    assert (check["status"], check["items"]) == ("ok", [])
    assert check["observed"] == "Sans objet : aucun dossier partagé chiffré."


async def test_encrypted_folders_all_mounted(audit, settings):
    responses = with_shares({"name": "Coffre", "encryption": 2, "vol_path": "/volume1"})
    check = by_id(await run(audit, settings, responses))["shares.encrypted_mounted"]
    assert (check["status"], check["items"]) == ("ok", [])
    assert check["observed"] == "Dossiers partagés chiffrés montés (1)."


async def test_encrypted_folder_left_unmounted_after_a_restart(audit, settings):
    # Après un redémarrage, DSM laisse un dossier chiffré démonté s'il ne se monte pas seul.
    responses = with_shares(
        {"name": "Coffre", "encryption": 1, "enc_auto_mount": False, "vol_path": "/volume1"},
        {"name": "Archives", "encryption": 1, "enc_auto_mount": True, "vol_path": "/volume1"},
        {"name": "Courant", "encryption": 2, "vol_path": "/volume1"},
    )
    check = by_id(await run(audit, settings, responses))["shares.encrypted_mounted"]
    assert check["status"] == "failed"
    assert check["observed"] == "2 dossiers partagés chiffrés non montés."
    assert check["items"] == [
        "Coffre",
        "Archives : montage automatique prévu, mais le dossier n'est pas monté",
    ]
    assert check["why"] and check["caution"]


async def test_vault_copies_received_are_recent_or_not(audit, settings):
    # Retour d'essai du 2026-12-21 : « il y a quand même les deux aspects du backup ». Le NAS qui
    # reçoit voit qu'une source ne dépose plus, même si cette source s'est tue.
    later = datetime(2026, 12, 21, 18, 0, tzinfo=UTC)
    responses = nas_responses()
    responses["SYNO.Core.System.info"] = {**real("system_info"), "time": "2026-12-21 19:00:00"}
    responses["SYNO.Backup.Service.VersionBackup.Target.list"] = load_fixture(
        "vault_target_list_synthetic"
    )
    check = by_id(await run(audit, settings, responses, at=later))["backup.vault_received"]
    assert check["status"] == "warning"
    assert check["observed"] == "1 copie reçue sans nouvelle sauvegarde depuis plus de 8 jours."
    assert check["items"] == ["ancien_3.hbk : dernière sauvegarde reçue il y a 91 jours"]
    assert check["why"]
    # Rien de reçu : sans objet.
    assert by_id(await run(audit, settings))["backup.vault_received"]["observed"] == (
        "Sans objet : ce NAS ne reçoit aucune sauvegarde."
    )


@pytest.mark.parametrize(
    ("days", "previous", "item"),
    [
        # Vu le 2026-12-22 sur un vrai NAS (terminée seule après 4 jours et 20 heures).
        (4.7, 30_037, "atelier_2.hbk : en cours depuis 5 jours, la précédente avait duré 8 h"),
        (2.5, 900, "atelier_2.hbk : en cours depuis 2 jours, la précédente avait duré 15 min"),
        # Une grosse sauvegarde a le droit d'être longue : jusqu'à trois fois la précédente…
        (1.9, 900, None),
        (2.9, 86_400, None),
        # … sans la dépasser de plus de deux jours : une copie déjà très longue ne devient pas une
        # référence qui ferait taire la suivante pendant deux semaines.
        (3.9, 2 * 86_400, None),
        (
            4.1,
            2 * 86_400,
            "atelier_2.hbk : en cours depuis 4 jours, la précédente avait duré 2 jours",
        ),
        (6.7, 418_042, None),
        (7, 418_042, "atelier_2.hbk : en cours depuis 7 jours, la précédente avait duré 5 jours"),
        # Une première copie peut durer des semaines : aucune durée à quoi la comparer.
        (20, None, None),
        (31, None, "atelier_2.hbk : première sauvegarde en cours depuis 31 jours"),
    ],
)
async def test_a_copy_being_received_for_too_long_is_told(audit, settings, days, previous, item):
    now = datetime(2026, 12, 21, 18, 0, tzinfo=UTC)
    listing = copy.deepcopy(load_fixture("vault_target_list_synthetic"))
    busy = next(t for t in listing["target_list"] if t["status"] == "backuping")
    busy["start_time"] = int(now.timestamp() - days * 86_400)
    if previous is None:
        busy["last_backup_start_time"] = busy["last_backup_duration"] = 0
    else:
        busy["last_backup_start_time"] = busy["start_time"] - 86_400
        busy["last_backup_duration"] = previous
    listing["target_list"] = [listing["target_list"][0], busy]
    responses = nas_responses()
    responses["SYNO.Core.System.info"] = {**real("system_info"), "time": "2026-12-21 19:00:00"}
    responses["SYNO.Backup.Service.VersionBackup.Target.list"] = listing
    check = by_id(await run(audit, settings, responses, at=now))["backup.vault_received"]
    if item is None:
        assert check["status"] == "ok"
        assert check["observed"] == "2 copies reçues, à jour, dont 1 en cours."
    else:
        assert check["status"] == "warning"
        assert check["observed"] == "1 réception anormalement longue."
        assert check["items"] == [item]


async def test_late_copies_and_one_too_long_are_both_told(audit, settings):
    now = datetime(2026, 12, 21, 18, 0, tzinfo=UTC)
    listing = copy.deepcopy(load_fixture("vault_target_list_synthetic"))
    busy = next(t for t in listing["target_list"] if t["status"] == "backuping")
    busy["start_time"] = int(now.timestamp() - 5 * 86_400)
    responses = nas_responses()
    responses["SYNO.Core.System.info"] = {**real("system_info"), "time": "2026-12-21 19:00:00"}
    responses["SYNO.Backup.Service.VersionBackup.Target.list"] = listing
    check = by_id(await run(audit, settings, responses, at=now))["backup.vault_received"]
    assert check["observed"] == (
        "1 copie reçue sans nouvelle sauvegarde depuis plus de 8 jours. "
        "1 réception anormalement longue."
    )
    assert [i.split(" : ")[0] for i in check["items"]] == ["atelier_2.hbk", "ancien_3.hbk"]
    english = by_id(await run(audit, settings, responses, at=now, lang="en"))
    check = english["backup.vault_received"]
    assert check["observed"].endswith("1 backup taking unusually long to arrive.")
    assert check["items"][0] == "atelier_2.hbk: running for 5 days, the last one took 15 min"


async def test_security_advisor_never_or_long_ago(audit, settings):
    responses = nas_responses()
    status = real("advisor_status")
    status["lastScanTime"] = ""
    responses["SYNO.Core.SecurityScan.Status.system_get"] = status
    assert by_id(await run(audit, settings, responses))["security_advisor.critical"]["status"] == (
        "unknown"
    )
    later = datetime(2027, 1, 15, 9, 0, tzinfo=UTC)
    check = by_id(await run(audit, settings, at=later))["security_advisor.critical"]
    assert check["status"] == "failed" and "il y a 67 jours" in check["observed"]


def test_audit_checks_scope_and_composition():
    catalog = build_catalog()
    op = catalog.get("audit.checks")
    assert op.scope == "audit:checks" and op.personal is False and op.calls == ()
    assert set(op.composes) == {
        "system.time",
        "dsm.update",
        "packages.list",
        "users.list",
        "security.settings",
        "certificates.list",
        "backup.hyperbackup.tasks",
        "storage.overview",
        "ups.status",
        "security.advisor",
        "shares.list",
        "system.info",
        "system.utilization",
        "containers.list",
        "storage.smart",
        "services.list",
        "security.logins",
        "files.activity",
        "backup.activebackup",
        "backup.activebackup_cloud",
        "backup.vault",
        "updates.synology",
        "agent.releveur",
    }


@pytest.mark.parametrize(
    ("hours", "text"),
    [
        (0.4, "0 h"),
        (18.2, "18 h"),
        (47.4, "47 h"),
        (48, "2 jours"),
        (66, "3 jours"),
        (387, "16 jours"),
    ],
)
def test_ago_reads_hours_then_days(hours, text):
    # Au-delà de deux jours, « il y a 387 h » se lit mal : on passe en jours.
    assert _ago(hours) == text


async def test_audit_ups_whose_state_dsm_does_not_know(audit, settings):
    """Onduleur suivi par le réseau, état « unknown » (vu le 2026-12-22) : une phrase, pas un code
    de DSM entre guillemets."""
    responses = nas_responses()
    ups = responses["SYNO.Core.ExternalDevice.UPS.get"]
    responses["SYNO.Core.ExternalDevice.UPS.get"] = {
        **ups,
        "enable": True,
        "mode": "SLAVE",
        "status": "usb_ups_status_unknown",
    }
    found = by_id(await run(audit, settings, responses))["ups.configured"]
    assert found["status"] == "warning"
    assert found["observed"] == "DSM ne connaît pas l'état de l'onduleur."


def without_backup(gone):
    responses = nas_responses()
    responses["SYNO.Backup.Task.list"] = (
        DsmUnsupported("SYNO.Backup.Task")
        if gone == "package"
        else {**responses["SYNO.Backup.Task.list"], "task_list": [], "total": 0}
    )
    return responses


OTHER_BACKUP_CHECKS = ("recent_success", "last_result", "integrity", "offsite", "coverage")


@pytest.mark.parametrize("gone", ["tasks", "package"])
async def test_audit_ignoring_other_checks_never_hides_that_backups_stopped(audit, settings, gone):
    """« Ignorer » est définitif, et chacun de ces contrôles s'ignore pour une autre raison (une
    tâche sans planning, une copie sur le NAS même). Des tâches qui disparaissent restent dites
    (relectures de sécurité du 2026-12-22)."""
    here = frozenset(f"backup.{c}" for c in OTHER_BACKUP_CHECKS)
    ignoring = replace(settings, aside=Aside(here=here))
    found = by_id(await run(audit, ignoring, without_backup(gone)))["backup.tasks"]
    assert (found["status"], found["aside"]) == ("warning", None)


@pytest.mark.parametrize("gone", ["tasks", "package"])
async def test_backups_that_stop_always_ring(audit, settings, gone):
    """Une alerte part d'un état qui change. « Dernière réussite » et « Une copie hors du NAS »
    peuvent être déjà en jaune ou en rouge quand les tâches disparaissent ; ce contrôle-ci part
    toujours du vert."""
    before = by_id(await run(audit, settings))["backup.tasks"]
    assert before["status"] == "ok"
    memory = Memory()
    for responses, rings in ((None, []), (without_backup(gone), ["backup.tasks"])):
        checks = by_id(await run(audit, settings, responses))
        state = BuiltState(
            content={"checks": []},
            digest="",
            checks={i: (c["status"], c["title"], c["observed"]) for i, c in checks.items()},
            backups={},
        )
        events = detect(state, memory, READ_AT)
        assert [e["id"] for e in events if e["level"] != "recovered"] == rings
