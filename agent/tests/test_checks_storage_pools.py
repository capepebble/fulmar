"""Le contrôle `storage.pools` face au « attention » de DSM (vu le 2026-12-11 sur un DS1821+) :
DSM met un groupe et son volume en « attention » quand le volume est presque plein, sans aucune
dégradation. Le remplissage a son propre contrôle (`storage.volume_usage`) : `storage.pools` ne
doit pas en faire un échec grave. Variantes synthétiques des vraies réponses du NAS d'essai,
façonnées comme la réponse du DS1821+ (seuls les champs d'état et de taille changent)."""

import copy

from tests.real_nas import nas_responses, real
from tests.test_checks_2026_11_26 import audit_of

KEY = "SYNO.Storage.CGI.Storage.load_info"


def almost_full(storage: dict) -> dict:
    """Le groupe et le volume comme DSM 7.4 les donne pour un volume plein à 87,5 %."""
    pool, volume = storage["storagePools"][0], storage["volumes"][0]
    pool["status"] = pool["summary_status"] = "attention"
    pool["space_status"] = {
        **pool["space_status"],
        "detail": "fs_almost_full",
        "status": "pool_normal",
        "summary_status": "attention",
    }
    volume["status"] = volume["summary_status"] = "attention"
    volume["space_status"] = {
        **volume["space_status"],
        "detail": "fs_almost_full",
        "status": "fs_almost_full",
        "summary_status": "attention",
    }
    volume["size"] = {**volume["size"], "total": "8000000000000", "used": "7000000000000"}
    return storage


def responses_with(storage: dict) -> dict:
    responses = nas_responses()
    responses[KEY] = storage
    return responses


async def test_almost_full_volume_is_not_a_degraded_pool(audit, settings):
    storage = almost_full(copy.deepcopy(real("storage_load_info")))
    checks = await audit_of(audit, settings, responses_with(storage))
    pools = checks["storage.pools"]
    assert pools["status"] == "ok"
    assert pools["items"] == []
    assert pools["observed"] == (
        "1 groupe de stockage et 1 volume sans dégradation ; DSM signale "
        "1 volume presque plein (voir « Remplissage des volumes »)."
    )
    # Le remplissage reste signalé, par le contrôle qui en a la charge.
    assert checks["storage.volume_usage"]["status"] == "warning"


async def test_almost_full_volume_in_english(audit, settings):
    storage = almost_full(copy.deepcopy(real("storage_load_info")))
    checks = await audit_of(audit, settings, responses_with(storage), lang="en")
    assert checks["storage.pools"]["status"] == "ok"
    assert checks["storage.pools"]["observed"] == (
        "1 storage pool and 1 volume, none degraded; DSM flags 1 almost full volume "
        "(see “Volume usage”)."
    )


async def test_attention_with_a_disk_in_trouble_still_fails(audit, settings):
    # Même remplissage, mais un disque du groupe n'est plus « normal » dans le RAID : le
    # « attention » ne vient plus seulement de la place, l'échec reste.
    storage = almost_full(copy.deepcopy(real("storage_load_info")))
    storage["storagePools"][0]["raids"][0]["devices"][0]["status"] = "warning"
    checks = await audit_of(audit, settings, responses_with(storage))
    assert checks["storage.pools"]["status"] == "failed"
    # Le groupe est en cause ; son volume, lui, n'est « attention » que par sa place.
    assert checks["storage.pools"]["items"] == ["Groupe de stockage 1 : à vérifier"]


async def test_attention_with_a_disk_failure_still_fails(audit, settings):
    storage = almost_full(copy.deepcopy(real("storage_load_info")))
    storage["storagePools"][0]["disk_failure_number"] = 1
    checks = await audit_of(audit, settings, responses_with(storage))
    assert checks["storage.pools"]["status"] == "failed"


async def test_attention_without_a_space_reason_still_fails(audit, settings):
    storage = copy.deepcopy(real("storage_load_info"))
    storage["volumes"][0]["status"] = "attention"
    checks = await audit_of(audit, settings, responses_with(storage))
    assert checks["storage.pools"]["status"] == "failed"
    assert checks["storage.pools"]["items"] == ["/volume1 : à vérifier"]


async def test_degraded_pool_still_fails(audit, settings):
    storage = almost_full(copy.deepcopy(real("storage_load_info")))
    storage["storagePools"][0]["status"] = "degraded"
    checks = await audit_of(audit, settings, responses_with(storage))
    assert checks["storage.pools"]["status"] == "failed"
    assert "Groupe de stockage 1 : dégradé" in checks["storage.pools"]["items"]


async def test_crashed_volume_that_is_also_almost_full_still_fails(audit, settings):
    # La place dit « attention », le volume « crashed » : son état ne vient pas de la place.
    storage = almost_full(copy.deepcopy(real("storage_load_info")))
    storage["volumes"][0]["status"] = "crashed"
    checks = await audit_of(audit, settings, responses_with(storage))
    assert checks["storage.pools"]["status"] == "failed"
    assert checks["storage.pools"]["items"] == ["/volume1 : en panne"]


async def test_space_attention_that_is_not_about_filling_still_fails(audit, settings):
    # Une raison de place qui ne parle pas de remplissage (valeur inventée) : prudence, échec.
    storage = almost_full(copy.deepcopy(real("storage_load_info")))
    for element in (storage["storagePools"][0], storage["volumes"][0]):
        element["space_status"]["detail"] = element["space_status"]["status"] = "fs_error"
    checks = await audit_of(audit, settings, responses_with(storage))
    assert checks["storage.pools"]["status"] == "failed"
    assert len(checks["storage.pools"]["items"]) == 2


async def test_a_pool_being_scrubbed_is_not_degraded(audit, settings):
    """Vu le 2026-12-21 sur un DS1821+ : un groupe en « background_scrubbing » (nettoyage des
    données en cours, opération normale et planifiée) classé en échec grave. Un groupe
    dégradé, lui, reste en échec (en réparation : `test_checks_2026_12_24.py`)."""
    storage = copy.deepcopy(real("storage_load_info"))
    storage["storagePools"][0]["status"] = "background_scrubbing"
    checks = await audit_of(audit, settings, responses_with(storage))
    assert checks["storage.pools"]["status"] == "ok"
    assert checks["storage.pools"]["items"] == []
    storage["storagePools"][0]["status"] = "degrade"
    checks = await audit_of(audit, settings, responses_with(storage))
    assert checks["storage.pools"]["status"] == "failed"
