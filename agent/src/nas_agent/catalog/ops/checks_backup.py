"""La règle 3-2-1 des sauvegardes (conception 2026-11-26-meilleur-produit, section 3.4) : une
copie hors du NAS, chaque dossier partagé sauvegardé, les copies distantes chiffrées.

Lu dans le détail des tâches Hyper Backup (destination, sources, chiffrement), la liste des
dossiers partagés et les destinations d'Active Backup ; aucun appel propre.
"""

from __future__ import annotations

from datetime import datetime

from nas_agent.catalog.ops.checks_base import (
    Reads,
    Spec,
    Verdict,
    ago,
    hours_between,
    minutes_text,
    pair,
    plural,
)
from nas_agent.i18n import Lang, Text, say

# Dossiers qui reçoivent eux-mêmes des sauvegardes, ou des enregistrements qui se gardent
# rarement : jamais exigés dans une tâche.
_RECEIVING = frozenset({"netbackup", "activebackupforbusiness", "surveillance"})


def is_local(task) -> bool:
    """« image:image_local » : dossier du NAS ou disque USB branché dessus."""
    return (task.kind or "").endswith("image_local") or (task.destination_share or "").startswith(
        "usbshare"
    )


def receiving(r: Reads) -> set[str]:
    """Dossiers qui reçoivent des sauvegardes : destinations locales de Hyper Backup, dossiers
    d'Active Backup, et ceux qui en reçoivent par nature (`_RECEIVING`, casse ignorée)."""
    hyper_backup = r.get("backup.hyperbackup.tasks")
    names = {t.destination_share for t in hyper_backup.tasks} if hyper_backup else set()
    abb = r.get("backup.activebackup")
    names |= set(abb.storages) if abb is not None else set()
    shares = r.get("shares.list")
    names |= {
        x.name for x in (shares.shares if shares else []) if (x.name or "").lower() in _RECEIVING
    }
    return {n for n in names if n}


def _name(task, lang: Lang) -> str:
    return task.name or say(lang, fr=f"tâche {task.id}", en=f"task {task.id}")


def _no_task(lang: Lang) -> Verdict:
    """Sans objet : l'absence de sauvegarde est dite une fois, par `backup.tasks`."""
    return Verdict(
        "ok",
        say(
            lang,
            fr="Sans objet : aucune tâche Hyper Backup.",
            en="Not applicable: no Hyper Backup task.",
        ),
    )


def _offsite(b, r: Reads) -> Verdict:
    if not b.tasks:
        return _no_task(r.lang)
    away = [t for t in b.tasks if not is_local(t)]
    if not away:
        n = len(b.tasks)
        return Verdict(
            "warning",
            r.say(
                fr="Hyper Backup ne copie rien hors de ce NAS. "
                f"{plural(n, 'tâche', 'tâches')} vers le NAS lui-même ou un disque branché "
                "dessus : un vol, un incendie ou un rançongiciel emporterait tout.",
                en="Hyper Backup copies nothing off this NAS. "
                f"{plural(n, 'task', 'tasks')} to the NAS itself or a disk plugged into it: a "
                "theft, a fire or ransomware would take everything.",
            ),
            tuple(_name(t, r.lang) for t in b.tasks),
        )
    return Verdict(
        "ok",
        r.say(
            fr=f"{plural(len(away), 'tâche sauvegarde', 'tâches sauvegardent')} hors du NAS.",
            en=f"{plural(len(away), 'task backs', 'tasks back')} up off the NAS.",
        ),
    )


def _coverage(b, r: Reads) -> Verdict:
    if not b.tasks:
        return _no_task(r.lang)
    shares = r.get("shares.list")
    if shares is None:
        return Verdict(
            "unknown", r.say(fr="Dossiers partagés illisibles.", en="Shared folders unreadable.")
        )
    covered = {
        (s.path or "").strip("/").split("/")[0] for t in b.tasks for s in t.sources if s.path
    }
    # Les dossiers qui reçoivent des sauvegardes (dont ceux d'Active Backup, dont la copie a
    # son contrôle) ne sont pas exigés dans une tâche.
    skip = receiving(r)
    missing = [
        s.name
        for s in shares.shares
        if s.name and not s.usb and s.name not in covered and s.name not in skip
    ]
    if missing:
        n = len(missing)
        return Verdict(
            "warning",
            r.say(
                fr=f"{plural(n, 'dossier partagé', 'dossiers partagés')} dans aucune tâche "
                "Hyper Backup.",
                en=f"{plural(n, 'shared folder', 'shared folders')} in no Hyper Backup task.",
            ),
            tuple(sorted(missing)),
        )
    return Verdict(
        "ok",
        r.say(
            fr="Chaque dossier partagé est dans une tâche Hyper Backup.",
            en="Every shared folder is in a Hyper Backup task.",
        ),
    )


def _encryption(b, r: Reads) -> Verdict:
    away = [t for t in b.tasks if not is_local(t)]
    if not away:
        return Verdict(
            "ok",
            r.say(
                fr="Sans objet : aucune copie hors du NAS.",
                en="Not applicable: no copy off the NAS.",
            ),
        )
    clear = [t for t in away if t.encrypted is False]
    if clear:
        return Verdict(
            "warning",
            r.say(
                fr=f"{plural(len(clear), 'copie', 'copies')} hors du NAS sans chiffrement côté "
                "client.",
                en=f"{plural(len(clear), 'copy', 'copies')} off the NAS without client-side "
                "encryption.",
            ),
            tuple(_name(t, r.lang) for t in clear),
        )
    return Verdict(
        "ok",
        r.say(fr="Copies hors du NAS chiffrées.", en="Copies off the NAS encrypted."),
    )


def _no_copy(lang: Lang) -> Verdict:
    return Verdict(
        "ok",
        say(
            lang,
            fr="Sans objet : aucune copie hors du NAS.",
            en="Not applicable: no copy off the NAS.",
        ),
    )


def no_hyper_backup(lang: Lang) -> Verdict:
    """Sans objet : l'absence de sauvegarde est dite une fois, par `backup.tasks`."""
    return Verdict(
        "ok",
        say(
            lang,
            fr="Sans objet : Hyper Backup est absent ou arrêté.",
            en="Not applicable: Hyper Backup is missing or stopped.",
        ),
    )


def _no_vault(lang: Lang) -> Verdict:
    return Verdict(
        "ok",
        say(
            lang,
            fr="Sans objet : Hyper Backup Vault n'est pas installé, ou le programme de ce NAS ne "
            "le lit pas encore.",
            en="Not applicable: Hyper Backup Vault is not installed, or this NAS's program does "
            "not read it yet.",
        ),
    )


# Une sauvegarde plus longue que la précédente n'a rien d'anormal ; trois fois plus longue, si, ou
# plus longue de `vault_receiving_max_days` : sans cette borne, une copie qui a duré cinq jours
# ferait taire la suivante pendant deux semaines (vu le 2026-12-22).
_LONGER_THAN_LAST = 3


def _dragging(t, now, r: Reads) -> str | None:
    """Une réception anormalement longue, dite avec sa durée ; `None` quand elle est normale ou
    que Vault ne dit pas son début. Bloquée ou seulement lente, le hub ne le sait pas."""
    hours = hours_between(now, datetime.fromisoformat(t.started_at) if t.started_at else None)
    if hours is None:
        return None
    if not t.last_backup_at or not t.last_backup_duration_s:
        if hours <= r.limits.vault_first_copy_max_days * 24:
            return None
        return r.say(
            fr=f"première sauvegarde en cours depuis {ago(hours, 'fr')}",
            en=f"first backup running for {ago(hours, 'en')}",
        )
    last_minutes = t.last_backup_duration_s / 60
    margin = r.limits.vault_receiving_max_days * 24
    last = last_minutes / 60
    if hours <= max(margin, min(last * _LONGER_THAN_LAST, last + margin)):
        return None
    return r.say(
        fr=f"en cours depuis {ago(hours, 'fr')}, la précédente avait duré "
        f"{minutes_text(last_minutes, 'fr')}",
        en=f"running for {ago(hours, 'en')}, the last one took {minutes_text(last_minutes, 'en')}",
    )


def _vault_received(v, r: Reads) -> Verdict:
    """Hyper Backup Vault (2026-12-21) : chaque copie reçue l'a été récemment. Le NAS qui reçoit
    voit qu'une source ne dépose plus, même quand cette source s'est tue. Une réception en cours
    ne se juge que sur sa durée : si elle se bloque, elle ne deviendrait sinon jamais
    « ancienne »."""
    if not v.targets:
        return Verdict(
            "ok",
            r.say(
                fr="Sans objet : ce NAS ne reçoit aucune sauvegarde.",
                en="Not applicable: this NAS receives no backup.",
            ),
        )
    now, limit = r.read_at("backup.vault"), r.limits.vault_max_age_days
    stale, slow = [], []
    for t in v.targets:
        name = t.name or "?"
        if t.running:
            if dragging := _dragging(t, now, r):
                slow.append(pair(r, name, dragging))
            continue
        last = datetime.fromisoformat(t.last_backup_at) if t.last_backup_at else None
        hours = hours_between(now, last)
        if last is None:
            stale.append(
                r.say(fr=f"{name} : aucune sauvegarde terminée", en=f"{name}: no backup finished")
            )
        elif hours is not None and hours > limit * 24:
            stale.append(
                r.say(
                    fr=f"{name} : dernière sauvegarde reçue il y a {ago(hours, 'fr')}",
                    en=f"{name}: last backup received {ago(hours, 'en')} ago",
                )
            )
    n = len(v.targets)
    said = []
    if stale:
        k = len(stale)
        said.append(
            r.say(
                fr=f"{plural(k, 'copie reçue', 'copies reçues')} sans nouvelle sauvegarde depuis "
                f"plus de {limit} jours.",
                en=f"{plural(k, 'copy received', 'copies received')} with no new backup for over "
                f"{limit} days.",
            )
        )
    if slow:
        k = len(slow)
        many = "s" if k > 1 else ""
        said.append(
            r.say(
                fr=f"{k} réception{many} anormalement longue{many}.",
                en=f"{plural(k, 'backup', 'backups')} taking unusually long to arrive.",
            )
        )
    if said:
        return Verdict("warning", " ".join(said), (*slow, *stale))
    busy = sum(t.running for t in v.targets)
    return Verdict(
        "ok",
        r.say(
            fr=f"{plural(n, 'copie reçue', 'copies reçues')}, à jour"
            + (f", dont {busy} en cours." if busy else "."),
            en=f"{plural(n, 'copy received', 'copies received')}, up to date"
            + (f", {busy} in progress." if busy else "."),
        ),
    )


SPECS = (
    Spec(
        "backup.offsite",
        Text(fr="Une copie hors du NAS", en="A copy off the NAS"),
        "high",
        ("backup.hyperbackup.tasks",),
        lambda _t, lang: say(
            lang,
            fr="Au moins une tâche sauvegarde hors du NAS (autre NAS, Synology C2, nuage).",
            en="At least one task backs up off the NAS (another NAS, Synology C2, cloud).",
        ),
        Text(
            fr="Ajouter une tâche Hyper Backup vers un autre NAS, Synology C2 ou un stockage en "
            "ligne : la règle 3-2-1 veut une copie ailleurs.",
            en="Add a Hyper Backup task to another NAS, Synology C2 or cloud storage: the 3-2-1 "
            "rule wants one copy elsewhere.",
        ),
        _offsite,
        when_unsupported=no_hyper_backup,
    ),
    Spec(
        "backup.coverage",
        Text(fr="Dossiers sauvegardés", en="Backed-up folders"),
        "medium",
        ("backup.hyperbackup.tasks", "shares.list"),
        lambda _t, lang: say(
            lang,
            fr="Chaque dossier partagé est dans une tâche Hyper Backup.",
            en="Every shared folder is in a Hyper Backup task.",
        ),
        Text(
            fr="Ajouter ces dossiers à une tâche Hyper Backup, ou les sauvegarder autrement.",
            en="Add these folders to a Hyper Backup task, or back them up another way.",
        ),
        _coverage,
        when_unsupported=no_hyper_backup,
    ),
    Spec(
        "backup.encryption",
        Text(fr="Copies chiffrées", en="Encrypted copies"),
        "medium",
        ("backup.hyperbackup.tasks",),
        lambda _t, lang: say(
            lang,
            fr="Chaque copie hors du NAS est chiffrée côté client.",
            en="Every copy off the NAS is encrypted client-side.",
        ),
        Text(
            fr="Recréer la tâche avec le chiffrement côté client : ailleurs, seul ce chiffrement "
            "protège les données de qui détient le stockage.",
            en="Recreate the task with client-side encryption: elsewhere, only this encryption "
            "protects the data from whoever holds the storage.",
        ),
        _encryption,
        when_unsupported=_no_copy,
    ),
    Spec(
        "backup.vault_received",
        Text(fr="Copies reçues (Hyper Backup Vault)", en="Copies received (Hyper Backup Vault)"),
        "medium",
        ("backup.vault",),
        lambda t, lang: say(
            lang,
            fr=f"Chaque copie que ce NAS reçoit a reçu une sauvegarde depuis moins de "
            f"{t.vault_max_age_days} jours, et aucune réception ne s'éternise.",
            en=f"Every copy this NAS receives got a backup less than {t.vault_max_age_days} "
            "days ago, and none is being received for too long.",
        ),
        Text(
            fr="1. Sur le NAS qui envoie cette copie, ouvrir Hyper Backup : la tâche est-elle "
            "en échec, en pause, supprimée ? 2. Si la sauvegarde est en cours depuis des jours et "
            "n'avance plus, l'annuler dans Hyper Backup, puis la relancer. 3. Si ce NAS n'existe "
            "plus, supprimer la copie dans Hyper Backup Vault, une fois sûr de ne plus en avoir "
            "besoin.",
            en="1. On the NAS that sends this copy, open Hyper Backup: is the task failing, "
            "paused, deleted? 2. If the backup has been running for days and no longer moves, "
            "cancel it in Hyper Backup, then run it again. 3. If that NAS no longer exists, delete "
            "the copy in Hyper Backup Vault, once sure it is no longer needed.",
        ),
        _vault_received,
        when_unsupported=_no_vault,
    ),
)
