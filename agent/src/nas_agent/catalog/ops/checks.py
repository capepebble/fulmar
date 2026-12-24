"""Contrôles d'audit : verdicts calculés sur les lectures du catalogue, sans appel DSM propre."""

from __future__ import annotations

import re
from collections.abc import Callable, Mapping
from dataclasses import asdict, replace
from datetime import UTC, datetime
from typing import Any

from nas_agent.aside import Fact, ItemRule
from nas_agent.catalog.model import OpContext, Operation, SubResult
from nas_agent.catalog.ops import (
    checks_abb,
    checks_access,
    checks_backup,
    checks_disks,
    checks_releveur,
    checks_synology,
    checks_vitals,
)
from nas_agent.catalog.ops.checks_base import (
    AuditReport,
    AuditSummary,
    Check,
    ItemAside,
    SetAside,
    UnavailableRead,
    pool_name,
)
from nas_agent.catalog.ops.checks_base import Reads as _Reads
from nas_agent.catalog.ops.checks_base import Spec as _Spec
from nas_agent.catalog.ops.checks_base import Verdict as _Verdict
from nas_agent.catalog.ops.checks_base import ago as _ago
from nas_agent.catalog.ops.checks_base import agree as _agree
from nas_agent.catalog.ops.checks_base import hours_between as _hours
from nas_agent.catalog.ops.checks_base import minutes_text as _minutes_text
from nas_agent.catalog.ops.checks_base import pair as _pair
from nas_agent.catalog.ops.checks_base import plural as _n
from nas_agent.catalog.ops.checks_base import size_text as _size
from nas_agent.catalog.ops.checks_base import worst as _worst
from nas_agent.catalog.ops.checks_help import CAUTION, WHY
from nas_agent.i18n import Lang, Text, say

COMPOSES = (
    "agent.releveur",
    "system.info",
    "system.utilization",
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
    # Ajouts du 2026-11-26 (conception 2026-11-26-meilleur-produit).
    "containers.list",
    "storage.smart",
    "services.list",
    "security.logins",
    "files.activity",
    # Active Backup for Business (section 3.8).
    "backup.activebackup",
    "backup.activebackup_cloud",
    # Hyper Backup Vault, côté destination (2026-12-21).
    "backup.vault",
    # Failles et fin de vie (conception 2026-11-26-failles-fin-de-vie).
    "updates.synology",
)


# Mises à jour -------------------------------------------------------------------------------


def _dsm_update(u, r: _Reads) -> _Verdict:
    v = u.major_upgrade_version
    major = (
        r.say(
            fr=f" Nouvelle version majeure disponible : {v}.",
            en=f" New major version available: {v}.",
        )
        if u.major_upgrade_available
        else ""
    )
    if u.update_available is None:
        return _Verdict(
            "unknown",
            r.say(
                fr="DSM n'a pas pu interroger Synology sur ses mises à jour.",
                en="DSM could not ask Synology about its updates.",
            ),
        )
    cur, new = u.current_version, u.update_version
    if u.update_available:
        observed = r.say(
            fr=f"Mise à jour disponible : {new}. Version installée : {cur}.{major}",
            en=f"Update available: {new}. Installed version: {cur}.{major}",
        )
        return _Verdict("warning", observed, (new or "?",))
    return _Verdict("ok", r.say(fr=f"{cur}, à jour.{major}", en=f"{cur}, up to date.{major}"))


def _packages(p, r: _Reads) -> _Verdict:
    if not p.catalog_available:
        return _Verdict(
            "unknown",
            r.say(
                fr="Catalogue de Synology illisible : mises à jour inconnues.",
                en="Synology's package catalog is unreadable: updates unknown.",
            ),
        )
    pending = [x for x in p.packages if x.update_available]
    items = tuple(f"{x.name or x.id} {x.version} -> {x.available_version}" for x in pending)
    security = sum(bool(x.security_update) for x in pending)
    if security:
        observed = r.say(
            fr=f"{_n(security, 'mise à jour', 'mises à jour')} de sécurité en attente.",
            en=f"{_n(security, 'security update', 'security updates')} pending.",
        )
        return _Verdict("failed", observed, items)
    if pending:
        n = len(pending)
        return _Verdict(
            "warning",
            r.say(
                fr=f"{_n(n, 'paquet', 'paquets')} à mettre à jour.",
                en=f"{_n(n, 'package', 'packages')} to update.",
            ),
            items,
        )
    total = p.summary.total
    return _Verdict(
        "ok",
        r.say(
            fr=f"{_n(total, 'paquet', 'paquets')}, à jour.",
            en=f"{_n(total, 'package', 'packages')}, up to date.",
        ),
    )


# Comptes ------------------------------------------------------------------------------------

_ENFORCED = {
    "none": Text(fr="Elle n'est imposée à personne.", en="It is required for nobody."),
    "admin": Text(
        fr="Elle est imposée aux administrateurs.", en="It is required for administrators."
    ),
    "user": Text(fr="Elle est imposée à tous.", en="It is required for everyone."),
    "custom": Text(
        fr="Elle est imposée à des comptes choisis.", en="It is required for chosen accounts."
    ),
}
_ENFORCED_UNKNOWN = Text(
    fr="À qui elle est imposée ne se lit pas.", en="Who it is required for cannot be read."
)


def _admin_two_factor(a, r: _Reads) -> _Verdict:
    active_admins = [x for x in a.accounts if x.admin and x.disabled is False]
    # Un NAS a toujours un administrateur actif : n'en lire aucun, c'est n'avoir rien lu.
    if not active_admins:
        return _Verdict(
            "unknown",
            r.say(
                fr="Aucun administrateur actif lu dans la réponse de DSM.",
                en="No active administrator read in DSM's answer.",
            ),
        )
    missing = [x for x in active_admins if x.two_factor is not True]
    settings = r.get("security.settings")
    enforced = settings.two_factor_enforced if settings else None
    to = _ENFORCED.get(enforced or "", _ENFORCED_UNKNOWN)(r.lang)
    if not missing:
        return _Verdict(
            "ok",
            r.say(
                fr=f"Chaque administrateur actif a la double authentification. {to}",
                en=f"Every active administrator has two-factor authentication. {to}",
            ),
        )
    n = len(missing)
    observed = r.say(
        fr=f"{_n(n, 'administrateur', 'administrateurs')} sans double authentification. {to}",
        en=f"{_n(n, 'administrator', 'administrators')} without two-factor authentication. {to}",
    )
    items = tuple(x.name for x in missing) if r.personal else ()
    return _Verdict("warning" if enforced in ("admin", "user") else "failed", observed, items)


def _builtin(name: str) -> Callable[[Any, _Reads], _Verdict]:
    def evaluate(a, r: _Reads) -> _Verdict:
        account = next((x for x in a.accounts if x.name == name), None)
        if account is None:
            return _Verdict(
                "ok", r.say(fr=f"Compte « {name} » absent.", en=f"No “{name}” account.")
            )
        if account.disabled is None:
            return _Verdict(
                "unknown",
                r.say(
                    fr=f"État du compte « {name} » illisible.",
                    en=f"State of the “{name}” account unreadable.",
                ),
            )
        if account.disabled:
            return _Verdict(
                "ok", r.say(fr=f"Compte « {name} » désactivé.", en=f"“{name}” account disabled.")
            )
        return _Verdict(
            "failed", r.say(fr=f"Compte « {name} » actif.", en=f"“{name}” account active."), (name,)
        )

    return evaluate


# Accès --------------------------------------------------------------------------------------


def _on_off(r: _Reads, value: bool | None, on: _Verdict, off: _Verdict, what: Text) -> _Verdict:
    if value is None:
        return _Verdict(
            "unknown", r.say(fr=f"État {what.fr} illisible.", en=f"{what.en} state unreadable.")
        )
    return on if value else off


# Au-delà de l'heure, le temps que le NAS referme et que son relevé arrive.
SSH_GRACE_MIN = 10


def _ssh(s, r: _Reads) -> _Verdict:
    port = s.ssh.port
    if s.ssh.enabled and s.ssh.closes_at is not None and r.now is not None:
        # Ouvert pour un temps par un ordre signé, et refermé par le NAS (2026-12-22).
        left = (s.ssh.closes_at - r.now).total_seconds() / 60
        if left < -SSH_GRACE_MIN:
            late = _minutes_text(-left, r.lang)
            return _Verdict(
                "warning",
                r.say(
                    fr=f"SSH ouvert, port {port} : le NAS aurait dû le refermer il y a {late}.",
                    en=f"SSH open, port {port}: the NAS should have closed it {late} ago.",
                ),
            )
        when = _minutes_text(left, r.lang)
        return _Verdict(
            "ok",
            r.say(
                fr=f"SSH ouvert par un ordre signé, port {port} : le NAS le referme "
                + (f"dans {when}." if left > 0 else "à l'instant."),
                en=f"SSH open on a signed order, port {port}: the NAS "
                + (f"closes it in {when}." if left > 0 else "is closing it now."),
            ),
        )
    return _on_off(
        r,
        s.ssh.enabled,
        _Verdict("warning", r.say(fr=f"SSH ouvert, port {port}.", en=f"SSH open, port {port}.")),
        _Verdict("ok", r.say(fr="SSH coupé.", en="SSH off.")),
        Text(fr="de SSH", en="SSH"),
    )


def _telnet(s, r: _Reads) -> _Verdict:
    return _on_off(
        r,
        s.telnet_enabled,
        _Verdict("failed", r.say(fr="Telnet ouvert.", en="Telnet open.")),
        _Verdict("ok", r.say(fr="Telnet coupé.", en="Telnet off.")),
        Text(fr="de Telnet", en="Telnet"),
    )


def _firewall(s, r: _Reads) -> _Verdict:
    profile = s.firewall.profile
    return _on_off(
        r,
        s.firewall.enabled,
        _Verdict(
            "ok",
            r.say(
                fr=f"Pare-feu actif, profil « {profile} ».", en=f"Firewall on, profile “{profile}”."
            ),
        ),
        # DSM le livre coupé, et derrière une box il ne filtre que le réseau local ; Synology ne
        # le reproche que sur une interface à IP publique, au niveau « info » (`firewallDenyCheck`).
        _Verdict("warning", r.say(fr="Pare-feu coupé.", en="Firewall off.")),
        Text(fr="du pare-feu", en="Firewall"),
    )


def _auto_block(s, r: _Reads) -> _Verdict:
    b = s.auto_block
    return _on_off(
        r,
        b.enabled,
        _Verdict(
            "ok",
            r.say(
                fr=f"Blocage automatique actif : {b.attempts} échecs en {b.within_minutes} min.",
                en=f"Auto block on: {b.attempts} failures within {b.within_minutes} min.",
            ),
        ),
        _Verdict("failed", r.say(fr="Blocage automatique coupé.", en="Auto block off.")),
        Text(fr="du blocage automatique", en="Auto block"),
    )


def _quickconnect(s, r: _Reads) -> _Verdict:
    return _on_off(
        r,
        s.quickconnect.enabled,
        _Verdict(
            "warning",
            r.say(
                fr="QuickConnect actif. DSM est joignable par les relais de Synology.",
                en="QuickConnect on. DSM is reachable through Synology’s relays.",
            ),
        ),
        _Verdict("ok", r.say(fr="QuickConnect coupé.", en="QuickConnect off.")),
        Text(fr="de QuickConnect", en="QuickConnect"),
    )


# Certificats --------------------------------------------------------------------------------


def _certificate_headline(r: _Reads, expired: list[int | None], soon: list[int]) -> str:
    """Le plus pressé, avec son échéance. Sans nom de domaine : la phrase part dans les alertes."""
    if len(expired) == 1:
        days = -(expired[0] or 0)
        return r.say(
            fr="Un certificat est expiré"
            + (f" depuis {_n(days, 'jour', 'jours')}." if days else "."),
            en="A certificate expired" + (f" {_n(days, 'day', 'days')} ago." if days else "."),
        )
    if expired:
        return r.say(
            fr=f"{len(expired)} certificats sont expirés.",
            en=f"{len(expired)} certificates have expired.",
        )
    first = min(soon)
    when = r.say(
        fr=f"dans {_n(first, 'jour', 'jours')}" if first else "aujourd'hui",
        en=f"in {_n(first, 'day', 'days')}" if first else "today",
    )
    if len(soon) == 1:
        return r.say(fr=f"Un certificat expire {when}.", en=f"A certificate expires {when}.")
    return r.say(
        fr=f"{len(soon)} certificats expirent bientôt, le premier {when}.",
        en=f"{len(soon)} certificates expire soon, the first {when}.",
    )


def _certificates(c, r: _Reads) -> _Verdict:
    limit = r.limits.certificate_min_days
    in_use = [x for x in c.certificates if x.is_default or x.services]
    items, statuses = [], []
    expired: list[int | None] = []
    soon: list[int] = []
    stuck = unread = 0
    for cert in in_use:
        name = cert.common_name or cert.description or cert.id or "?"
        days = cert.expires_in_days
        if cert.expired:
            statuses.append("failed")
            expired.append(days)
            items.append(
                r.say(
                    fr=f"{name} : expiré" + (f" depuis {-days} jours" if days else ""),
                    en=f"{name}: expired" + (f" {-days} days ago" if days else ""),
                )
            )
        elif days is None:
            unread += 1
        elif days < (r.limits.certificate_renewed_min_days if cert.renewable else limit):
            stuck += bool(cert.renewable)
            statuses.append("warning")
            soon.append(days)
            items.append(
                r.say(fr=f"{name} : expire dans {days} jours", en=f"{name}: expires in {days} days")
            )
    if not items and (unread or not in_use):
        return _Verdict(
            "unknown",
            r.say(
                fr="Date d'expiration d'un certificat illisible.",
                en="Expiry date of a certificate unreadable.",
            )
            if unread
            else r.say(fr="Aucun certificat en service lu.", en="No certificate in use read."),
        )
    if not items:
        count = len(in_use)
        observed = r.say(
            fr=f"{_n(count, 'certificat utilisé', 'certificats utilisés')}, "
            f"{_agree(count, 'valide')}.",
            en=f"{_n(count, 'certificate in use', 'certificates in use')}, valid.",
        )
        return _Verdict("ok", observed)
    headline = _certificate_headline(r, expired, soon)
    advice = None
    if stuck and stuck == len(items):
        advice = r.say(
            fr="DSM aurait déjà dû le renouveler seul. Vérifier que le port 80 de la box arrive au "
            "NAS (inutile pour un nom en synology.me) et que le nom de domaine pointe encore vers "
            "elle, puis le renouveler à la main (Panneau de configuration, Sécurité, Certificat).",
            en="DSM should have renewed it on its own by now. Check that port 80 on the router "
            "reaches the NAS (not needed for a synology.me name) and that the domain name still "
            "points to it, then renew it by hand (Control Panel, Security, Certificate).",
        )
    return _Verdict(_worst(statuses), headline, tuple(items), advice, levels=tuple(statuses))


# Hyper Backup -------------------------------------------------------------------------------

_OFFSET_UNKNOWN = Text(
    fr="âge inconnu, heure du NAS illisible", en="age unknown, NAS clock unreadable"
)


def _tasks(b, r: _Reads) -> _Verdict:
    """Hyper Backup sauvegarde quelque chose. L'absence de sauvegarde est une seule cause, donc un
    seul point (elle en comptait trois par NAS), et elle a son contrôle à elle : portée par un
    autre, elle se tairait quand celui-là est ignoré ou déjà en jaune (2026-12-22)."""
    n = len(b.tasks)
    if not n:
        return _no_backup(r.lang)
    return _Verdict(
        "ok",
        r.say(
            fr=f"{_n(n, 'tâche', 'tâches')} Hyper Backup.",
            en=f"{_n(n, 'Hyper Backup task', 'Hyper Backup tasks')}.",
        ),
    )


def _no_backup(lang: Lang, *, installed: bool = True) -> _Verdict:
    return _Verdict(
        "warning",
        say(
            lang,
            fr="Hyper Backup ne sauvegarde rien. "
            + ("Ce NAS n'a aucune tâche." if installed else "Le paquet est absent ou arrêté."),
            en="Hyper Backup backs up nothing. "
            + ("This NAS has no task." if installed else "The package is missing or stopped."),
        ),
    )


def _no_task(lang: Lang) -> _Verdict:
    # Sans tâche, rien n'est en erreur ni à vérifier : sans objet, pas inconnu (2026-12-21).
    # L'absence de sauvegarde est dite une fois, par `backup.tasks`.
    return _Verdict(
        "ok",
        say(
            lang,
            fr="Sans objet : aucune tâche Hyper Backup.",
            en="Not applicable: no Hyper Backup task.",
        ),
    )


def _task_name(task, lang: Lang = "fr") -> str:
    return task.name or say(lang, fr=f"tâche {task.id}", en=f"task {task.id}")


def _late_headline(r: _Reads, late: list[float], never: int, unscheduled: int, total: int) -> str:
    """Ce qui est le plus grave d'abord : rien ne réussit, une partie en retard, sans planning."""
    failed = len(late) + never
    if failed == total and not late:
        return r.say(
            fr="Aucune sauvegarde Hyper Backup n'a encore réussi.",
            en="No Hyper Backup backup has succeeded yet.",
        )
    if failed == total:
        ago = _ago(min(late), r.lang)
        return r.say(
            fr=f"Aucune sauvegarde Hyper Backup réussie depuis {ago}.",
            en=f"No successful Hyper Backup backup for {ago}.",
        )
    if failed:
        return r.say(
            fr=f"{_n(failed, 'sauvegarde', 'sauvegardes')} sur {total} en retard.",
            en=f"{_n(failed, 'backup', 'backups')} out of {total} overdue.",
        )
    if unscheduled:
        return r.say(
            fr=f"{_n(unscheduled, 'sauvegarde', 'sauvegardes')} sans planning.",
            en=f"{_n(unscheduled, 'backup', 'backups')} without a schedule.",
        )
    return r.say(
        fr="Âge des sauvegardes inconnu, heure du NAS illisible.",
        en="Age of the backups unknown, NAS clock unreadable.",
    )


def _recent_success(b, r: _Reads) -> _Verdict:
    if not b.tasks:
        return _no_task(r.lang)
    now = r.read_at("backup.hyperbackup.tasks")
    items, statuses = [], []
    late: list[float] = []
    never = unscheduled = 0
    for task in b.tasks:
        name = _task_name(task, r.lang)
        age = _hours(now, r.utc(task.last_success_at))
        schedule = task.schedule
        if task.last_success_at is None:
            status = "failed"
            never += 1
            text = r.say(fr=f"{name} : jamais réussie", en=f"{name}: never succeeded")
        elif schedule is None or schedule.enabled is not True:
            ago = _ago(age, r.lang) if age is not None else None
            status = "warning"
            unscheduled += 1
            text = r.say(
                fr=f"{name} : sans planning" + (f", dernière réussite il y a {ago}" if ago else ""),
                en=f"{name}: not scheduled" + (f", last success {ago} ago" if ago else ""),
            )
        elif age is None:
            status = "unknown"
            text = r.say(fr=f"{name} : {_OFFSET_UNKNOWN.fr}", en=f"{name}: {_OFFSET_UNKNOWN.en}")
        else:
            allowed = max(r.limits.backup_max_age_hours, (schedule.max_gap_hours or 0) + 2)
            status = "failed" if age > allowed else "ok"
            if status == "failed":
                late.append(age)
            ago = _ago(age, r.lang)
            text = r.say(
                fr=f"{name} : dernière réussite il y a {ago}, au plus {allowed} h attendues",
                en=f"{name}: last success {ago} ago, at most {allowed} h expected",
            )
        statuses.append(status)
        if status != "ok":
            items.append(text)
    total = len(b.tasks)
    if not items:
        return _Verdict(
            "ok",
            r.say(
                fr=f"{_n(total, 'tâche', 'tâches')}, {_agree(total, 'réussie')} dans les délais.",
                en=f"{_n(total, 'task', 'tasks')}, succeeded on time.",
            ),
        )
    headline = _late_headline(r, late, never, unscheduled, total)
    levels = tuple(s for s in statuses if s != "ok")
    return _Verdict(_worst(statuses), headline, tuple(items), levels=levels)


def _last_result(b, r: _Reads) -> _Verdict:
    if not b.tasks:
        return _no_task(r.lang)
    # « partial » : des fichiers ont manqué, le reste est sauvegardé ; ce n'est pas un échec.
    failed = [t for t in b.tasks if t.failed and t.last_result != "partial"]
    partial = [t for t in b.tasks if t.failed and t.last_result == "partial"]
    items = tuple(
        r.say(fr=f"{name} : {t.last_result}", en=f"{name}: {t.last_result}")
        for t in failed + partial
        for name in (_task_name(t, r.lang),)
    )
    levels = ("failed",) * len(failed) + ("warning",) * len(partial)
    total = len(b.tasks)
    if partial and not failed:
        n = len(partial)
        observed = (
            r.say(fr="La dernière sauvegarde est incomplète.", en="The last backup is incomplete.")
            if total == 1
            else r.say(
                fr=f"{_n(n, 'sauvegarde', 'sauvegardes')} sur {total} {_agree(n, 'incomplète')}.",
                en=f"{_n(n, 'backup', 'backups')} out of {total} incomplete.",
            )
        )
        return _Verdict("warning", observed, items, levels=levels)
    if failed:
        n = len(failed)
        observed = (
            r.say(fr="La dernière sauvegarde a échoué.", en="The last backup failed.")
            if total == 1
            else r.say(
                fr=f"{_n(n, 'sauvegarde', 'sauvegardes')} sur {total} en échec.",
                en=f"{_n(n, 'backup', 'backups')} out of {total} failed.",
            )
        )
        return _Verdict("failed", observed, items, levels=levels)
    return _Verdict(
        "ok",
        r.say(fr=f"Aucune tâche en erreur sur {total}.", en=f"No task in error out of {total}."),
    )


def _integrity(b, r: _Reads) -> _Verdict:
    if not b.tasks:
        return _no_task(r.lang)
    limit = r.limits.integrity_max_age_days
    now = r.read_at("backup.hyperbackup.tasks")
    # Seules les sauvegardes multiversion (« image ») ont un contrôle d'intégrité.
    tasks = [t for t in b.tasks if (t.kind or "").startswith("image")]
    items, statuses = [], []
    for task in tasks:
        check, name = task.integrity_check, _task_name(task, r.lang)
        age = _hours(now, r.utc(check.last_at))
        if check.never_checked:
            status = "warning"
            text = r.say(fr=f"{name} : jamais contrôlée", en=f"{name}: never checked")
        elif check.never_checked is None:
            status = "unknown"
            text = r.say(fr=f"{name} : destination illisible", en=f"{name}: destination unreadable")
        elif age is None:
            status = "unknown"
            text = r.say(fr=f"{name} : {_OFFSET_UNKNOWN.fr}", en=f"{name}: {_OFFSET_UNKNOWN.en}")
        else:
            days = round(age / 24)
            status = "warning" if age / 24 > limit else "ok"
            text = r.say(
                fr=f"{name} : dernier contrôle il y a {days} jours, au plus {limit} attendus",
                en=f"{name}: last check {days} days ago, at most {limit} expected",
            )
        statuses.append(status)
        if status != "ok":
            items.append(text)
    if not tasks:
        return _Verdict(
            "ok",
            r.say(
                fr="Aucune tâche multiversion à contrôler.", en="No multi-version task to check."
            ),
        )
    if not items:
        n = len(tasks)
        return _Verdict(
            "ok",
            r.say(
                fr=f"{_n(n, 'tâche contrôlée', 'tâches contrôlées')} à temps.",
                en=f"{_n(n, 'task', 'tasks')} checked on time.",
            ),
        )
    n = statuses.count("warning")
    observed = (
        r.say(
            fr=f"{_n(n, 'sauvegarde', 'sauvegardes')} sans contrôle d'intégrité récent.",
            en=f"{_n(n, 'backup', 'backups')} without a recent integrity check.",
        )
        if n
        else r.say(
            fr="Contrôle d'intégrité des sauvegardes illisible.",
            en="Integrity check of the backups unreadable.",
        )
    )
    return _Verdict(_worst(statuses), observed, tuple(items))


# Stockage -----------------------------------------------------------------------------------


_GB = 1024**3


def _volume_level(volume, lim) -> str | None:
    """« failed », « warning » ou rien. Par défaut, le remplissage ET la place libre : un grand
    volume rempli à 87 % garde des To devant lui. Un volume qui a ses propres seuils (page
    Stockage) ne regarde que sa place libre."""
    used, total, taken = volume.used_pct, volume.size_total_bytes, volume.size_used_bytes
    free = None if total is None or taken is None else max(0, total - taken)
    own = lim.volume_limits.get(volume.path or "")
    if own is not None and free is not None:
        if own.failure_free_gb is not None and free < own.failure_free_gb * _GB:
            return "failed"
        if own.warning_free_gb is not None and free < own.warning_free_gb * _GB:
            return "warning"
        return None
    if used is None:
        return None
    short = (lambda gb: True) if free is None else (lambda gb: free < gb * _GB)
    if used >= lim.volume_failure_pct and short(lim.volume_failure_free_gb):
        return "failed"
    if used >= lim.volume_warning_pct and short(lim.volume_warning_free_gb):
        return "warning"
    return None


def _volume_headline(volume, r: _Reads) -> str:
    """« Volume 1 rempli à 84 %, 1,6 To libres. » : assez pour décider sans ouvrir la ligne."""
    number = re.fullmatch(r"/volume(\d+)", volume.path or "")
    name = f"Volume {number[1]}" if number else r.say(fr="Un volume", en="A volume")
    pct = "?" if volume.used_pct is None else f"{round(volume.used_pct)}"
    fr, en = f"{name} rempli à {pct} %", f"{name} is {pct}% full"
    if volume.size_total_bytes is not None and volume.size_used_bytes is not None:
        free = _size(max(0, volume.size_total_bytes - volume.size_used_bytes), r.lang)
        fr, en = f"{fr}, {free} libres", f"{en}, {free} free"
    return r.say(fr=f"{fr}.", en=f"{en}.")


def _volume_usage(s, r: _Reads) -> _Verdict:
    if not any(v.used_pct is not None for v in s.volumes):
        return _Verdict("unknown", r.say(fr="Aucun volume lu.", en="No volume read."))
    items, statuses, short = [], [], []
    for volume in s.volumes:
        level = _volume_level(volume, r.limits)
        if level is None:
            continue
        statuses.append(level)
        short.append(volume)
        pct = f"{volume.used_pct:g}" if volume.used_pct is not None else "?"
        text = (pct.replace(".", ",") if r.lang == "fr" else pct) + " %"
        if volume.size_total_bytes is not None and volume.size_used_bytes is not None:
            free = _size(max(0, volume.size_total_bytes - volume.size_used_bytes), r.lang)
            text += r.say(fr=f", {free} libres", en=f", {free} free")
        items.append(_pair(r, volume.path or volume.id, text))
    if not items:
        n = len(s.volumes)
        return _Verdict(
            "ok",
            r.say(
                fr=f"{_n(n, 'volume', 'volumes')}, assez de place libre.",
                en=f"{_n(n, 'volume', 'volumes')}, enough free space.",
            ),
        )
    n = len(short)
    observed = (
        _volume_headline(short[0], r)
        if n == 1
        else r.say(fr=f"{n} volumes à court de place.", en=f"{n} volumes running short of space.")
    )
    return _Verdict(_worst(statuses), observed, tuple(items), levels=tuple(statuses))


def _disks(s, r: _Reads) -> _Verdict:
    if not s.disks:
        return _Verdict("unknown", r.say(fr="Aucun disque lu.", en="No disk read."))
    bad = [d for d in s.disks if not d.healthy]
    items = tuple(_pair(r, d.name or d.id, f"{d.status}, SMART {d.smart_status}") for d in bad)
    if bad:
        n = len(bad)
        return _Verdict(
            "failed",
            r.say(
                fr=f"{_n(n, 'disque', 'disques')} en mauvais état.",
                en=f"{_n(n, 'disk', 'disks')} in bad health.",
            ),
            items,
        )
    count = len(s.disks)
    idle = [d for d in s.disks if d.unused]
    fr = f"{_n(count, 'disque', 'disques')}, {'sain' if count <= 1 else 'sains'}."
    en = f"{_n(count, 'disk', 'disks')}, healthy."
    if idle:
        n = len(idle)
        fr += f" {_n(n, 'disque inutilisé', 'disques inutilisés')}."
        en += f" {_n(n, 'unused disk', 'unused disks')}."
    out = r.say(fr="dans aucun groupe de stockage", en="in no storage pool")
    return _Verdict("ok", r.say(fr=fr, en=en), tuple(_pair(r, d.name or d.id, out) for d in idle))


# Les états sains d'un groupe ou d'un volume : normal, ou un nettoyage des données en cours
# (opération planifiée, vue le 2026-12-21 sur un DS1821+, classée à tort en échec). Une
# réparation, une dégradation ou une panne restent hors de cette liste.
_HEALTHY = frozenset({"normal", "background_scrubbing"})
_BROKEN = re.compile(r"degrad|crash|error|missing|read_only|fail")
_REPAIR = re.compile(r"repair|rebuild|resync")


_STATES = {
    "degrade": Text(fr="dégradé", en="degraded"),
    "crash": Text(fr="en panne", en="crashed"),
    "attention": Text(fr="à vérifier", en="needs attention"),
    "repair": Text(fr="en réparation", en="being repaired"),
    "rebuild": Text(fr="en réparation", en="being repaired"),
    "read_only": Text(fr="en lecture seule", en="read-only"),
    "missing": Text(fr="disques manquants", en="missing disks"),
}


def _state(r: _Reads, x) -> str:
    """L'état d'un groupe ou d'un volume en mots ; un code inconnu reste tel que DSM l'écrit."""
    found = next((t for k, t in _STATES.items() if k in (x.status or "")), None)
    return found(r.lang) if found else x.status or "?"


def _pools_headline(r: _Reads, pools: list[str], volumes: list[str]) -> str:
    """Le groupe de stockage plutôt que son volume, qui le suit ; et ce que DSM en dit."""
    states = pools or volumes
    n = len(states)
    fr = _n(n, "groupe de stockage", "groupes de stockage") if pools else _n(n, "volume", "volumes")
    en = _n(n, "storage pool", "storage pools") if pools else _n(n, "volume", "volumes")
    if all("degrade" in x for x in states):
        return r.say(fr=f"{fr} {_agree(n, 'dégradé')}.", en=f"{en} degraded.")
    if all("crash" in x for x in states):
        return r.say(fr=f"{fr} en panne.", en=f"{en} crashed.")
    return r.say(fr=f"{fr} à vérifier.", en=f"{en} to check.")


def _pools(s, r: _Reads) -> _Verdict:
    # Un « attention » de DSM qui ne tient qu'au remplissage d'un volume n'est pas une
    # dégradation : `storage.volume_usage` le signale déjà, avec ses propres seuils (vu le
    # 2026-12-11 sur un DS1821+ plein à 87,5 %, classé à tort en échec grave ici).
    if not s.pools and not s.volumes:
        return _Verdict(
            "unknown", r.say(fr="Aucun groupe de stockage lu.", en="No storage pool read.")
        )
    odd = [
        x for x in (*s.pools, *s.volumes) if x.status not in _HEALTHY and not x.status_from_space
    ]
    # Un agrandissement ou une conversion se fait exprès (`is_actioning` de DSM) : ce n'est pas une
    # panne. Une réparation non plus, mais d'ici sa fin le groupe a une marge de moins.
    busy = [x for x in odd if x.busy and not _BROKEN.search(x.status or "")]
    repairs = [x for x in busy if _REPAIR.search(x.status or "")]
    pools = [p for p in s.pools if p in odd and p not in busy]
    volumes = [v for v in s.volumes if v in odd and v not in busy]
    if repairs and not pools and not volumes:
        n = sum(p in repairs for p in s.pools) or 1
        return _Verdict(
            "warning",
            r.say(
                fr=f"{_n(n, 'groupe de stockage', 'groupes de stockage')} en réparation. D'ici la "
                "fin, il supporte un disque en panne de moins.",
                en=f"{_n(n, 'storage pool', 'storage pools')} being repaired. Until it is done, it "
                "withstands one fewer failed disk.",
            ),
            tuple(_pair(r, pool_name(r, p), _state(r, p)) for p in s.pools if p in repairs),
            r.say(
                fr="Laisser la réparation finir, sans éteindre le NAS ni retirer de disque ; "
                "Gestionnaire de stockage en donne l'avancée.",
                en="Let the repair finish, without turning the NAS off or pulling a disk; Storage "
                "Manager shows its progress.",
            ),
        )
    if pools or volumes:
        return _Verdict(
            "failed",
            _pools_headline(r, [str(p.status) for p in pools], [str(v.status) for v in volumes]),
            tuple(_pair(r, pool_name(r, p), _state(r, p)) for p in pools)
            + tuple(_pair(r, v.path or v.id, _state(r, v)) for v in volumes),
        )
    p, v = len(s.pools), len(s.volumes)
    full = sum(v.status_from_space for v in s.volumes)
    if full or any(p.status_from_space for p in s.pools):
        return _Verdict(
            "ok",
            r.say(
                fr=f"{_n(p, 'groupe de stockage', 'groupes de stockage')} et "
                f"{_n(v, 'volume', 'volumes')} sans dégradation ; DSM signale "
                f"{_n(max(full, 1), 'volume presque plein', 'volumes presque pleins')} "
                "(voir « Remplissage des volumes »).",
                en=f"{_n(p, 'storage pool', 'storage pools')} and {_n(v, 'volume', 'volumes')}, "
                f"none degraded; DSM flags "
                f"{_n(max(full, 1), 'almost full volume', 'almost full volumes')} "
                "(see “Volume usage”).",
            ),
        )
    return _Verdict(
        "ok",
        r.say(
            fr=f"{_n(p, 'groupe de stockage', 'groupes de stockage')} et "
            f"{_n(v, 'volume', 'volumes')} en état normal"
            + (", une opération en cours." if busy else "."),
            en=f"{_n(p, 'storage pool', 'storage pools')} and {_n(v, 'volume', 'volumes')} "
            "in normal state" + (", work in progress." if busy else "."),
        ),
    )


# Onduleur -----------------------------------------------------------------------------------


def _ups(u, r: _Reads) -> _Verdict:
    if u.enabled is None:
        return _Verdict(
            "unknown", r.say(fr="Réglage de l'onduleur illisible.", en="UPS setting unreadable.")
        )
    if not u.enabled:
        return _Verdict("warning", r.say(fr="Aucun onduleur configuré.", en="No UPS configured."))
    if u.on_battery:
        c = u.charge_percent
        return _Verdict(
            "warning",
            r.say(
                fr="Onduleur sur batterie" + (f", charge {c} %" if c is not None else "") + ".",
                en="UPS on battery" + (f", {c}% charge" if c is not None else "") + ".",
            ),
        )
    if u.status == "online":
        return _Verdict(
            "ok",
            r.say(fr=f"Onduleur ({u.mode}) sur secteur.", en=f"UPS ({u.mode}) on mains power."),
        )
    if u.status in (None, "unknown"):
        return _Verdict(
            "warning",
            r.say(
                fr="DSM ne connaît pas l'état de l'onduleur.",
                en="DSM does not know the state of the UPS.",
            ),
        )
    return _Verdict(
        "warning",
        r.say(
            fr=f"Onduleur ({u.mode}) : état « {u.status} ».",
            en=f"UPS ({u.mode}): state “{u.status}”.",
        ),
    )


# Security Advisor ---------------------------------------------------------------------------

_CRITICAL = ("danger", "risk")  # en rouge dans Security Advisor
_WARNING = ("warning", "out_of_date")  # en orange
# Les mises à jour ont leurs contrôles (`updates.dsm`, `updates.packages`), lus du jour : le
# Conseiller les redit d'après sa dernière analyse, parfois vieille d'une semaine.
_SAID_ELSEWHERE = frozenset(
    {"ruleDB.Update.DSM.check_latest_dsm", "ruleDB.Update.Package.check_latest_pkg"}
)


def _advisor(a, r: _Reads) -> _Verdict:
    if a.last_scan_at is None:
        return _Verdict(
            "unknown",
            r.say(fr="Aucune analyse de Security Advisor.", en="No Security Advisor scan."),
            advice=r.say(
                fr="Lancer une analyse dans Security Advisor et la planifier.",
                en="Run a scan in Security Advisor and schedule it.",
            ),
        )
    hours = _hours(r.read_at("security.advisor"), a.last_scan_at) or 0.0
    days = round(hours / 24)
    critical = [x for x in a.failed_rules if x.severity in _CRITICAL]
    warnings = [x for x in a.failed_rules if x.severity in _WARNING and x.id not in _SAID_ELSEWHERE]
    c, w = len(critical), len(warnings)
    stale = hours / 24 > r.limits.advisor_max_age_days
    if critical:
        headline = r.say(
            fr=f"{_n(c, 'point critique', 'points critiques')} dans Security Advisor.",
            en=f"{_n(c, 'critical issue', 'critical issues')} in Security Advisor.",
        )
        if warnings:
            headline += r.say(
                fr=f" {_n(w, 'avertissement', 'avertissements')} aussi.",
                en=f" {_n(w, 'warning', 'warnings')} too.",
            )
    elif warnings:
        headline = r.say(
            fr=f"{_n(w, 'avertissement', 'avertissements')} dans Security Advisor.",
            en=f"{_n(w, 'warning', 'warnings')} in Security Advisor.",
        )
    elif stale:
        headline = r.say(
            fr=f"Security Advisor n'a rien analysé depuis {days} jours.",
            en=f"Security Advisor has not scanned for {days} days.",
        )
    else:
        headline = r.say(
            fr="Rien à signaler dans Security Advisor.", en="Nothing to report in Security Advisor."
        )
    since_fr = f"il y a {_n(days, 'jour', 'jours')}" if days >= 1 else "il y a moins d'un jour"
    since_en = f"{_n(days, 'day', 'days')} ago" if days >= 1 else "less than a day ago"
    observed = headline + r.say(
        fr=f" Dernière analyse {since_fr}, groupe de règles « {a.group} ».",
        en=f" Last scan {since_en}, rule set “{a.group}”.",
    )
    items = tuple(f"{x.id} ({x.severity})" for x in critical + warnings)
    if critical:
        return _Verdict("failed", observed, items)
    if warnings or stale:
        return _Verdict("warning", observed, items)
    return _Verdict("ok", observed)


# Partages -----------------------------------------------------------------------------------


def _encrypted_mounted(s, r: _Reads) -> _Verdict:
    encrypted = [x for x in s.shares if x.encrypted]
    if not encrypted:
        return _Verdict(
            "ok",
            r.say(
                fr="Sans objet : aucun dossier partagé chiffré.",
                en="Not applicable: no encrypted shared folder.",
            ),
        )
    closed = [x for x in encrypted if x.mounted is False]
    if not closed:
        n = len(encrypted)
        return _Verdict(
            "ok",
            r.say(
                fr=f"Dossiers partagés chiffrés montés ({n}).",
                en=f"Encrypted shared folders mounted ({n}).",
            ),
        )
    # Un dossier qui devait se monter seul et ne l'a pas fait : la clé n'était pas là.
    items = tuple(
        (x.name or "?")
        + (
            r.say(
                fr=" : montage automatique prévu, mais le dossier n'est pas monté",
                en=": set to mount automatically, but the folder is not mounted",
            )
            if x.auto_mount
            else ""
        )
        for x in closed
    )
    n = len(closed)
    one, many = "dossier partagé chiffré non monté", "dossiers partagés chiffrés non montés"
    observed = r.say(
        fr=f"{_n(n, one, many)}.",
        en=f"{_n(n, 'encrypted shared folder', 'encrypted shared folders')} not mounted.",
    )
    return _Verdict("failed", observed, items)


def _recycle_bin(s, r: _Reads) -> _Verdict:
    # Une corbeille ne sert à rien sur un dossier qui reçoit des sauvegardes (destination de
    # Hyper Backup, dossier d'Active Backup) : le paquet y gère lui-même ses versions.
    skip = checks_backup.receiving(r)
    shares = [x for x in s.shares if not x.usb and x.name not in skip]
    without = tuple(x.name or "?" for x in shares if x.recycle_bin is False)
    if without:
        n = len(without)
        observed = r.say(
            fr=f"{_n(n, 'dossier partagé', 'dossiers partagés')} sans corbeille.",
            en=f"{_n(n, 'shared folder', 'shared folders')} without a recycle bin.",
        )
        return _Verdict("warning", observed, without)
    return _Verdict(
        "ok",
        r.say(
            fr="Corbeille active sur les dossiers partagés.",
            en="Recycle bin on for shared folders.",
        ),
    )


def _snapshots(s, r: _Reads) -> _Verdict:
    shares = [x for x in s.shares if not x.usb and x.snapshots and x.snapshots.supported]
    without = tuple(x.name or "?" for x in shares if not x.snapshots.scheduled)
    if not shares:
        return _Verdict(
            "ok",
            r.say(
                fr="Aucun dossier partagé sur un volume à instantanés.",
                en="No shared folder on a snapshot-capable volume.",
            ),
        )
    if without:
        n = len(without)
        observed = r.say(
            fr=f"{_n(n, 'dossier partagé', 'dossiers partagés')} sans instantanés planifiés.",
            en=f"{_n(n, 'shared folder', 'shared folders')} without scheduled snapshots.",
        )
        return _Verdict("warning", observed, without)
    return _Verdict(
        "ok",
        r.say(
            fr="Instantanés planifiés sur les dossiers partagés.",
            en="Snapshots scheduled for shared folders.",
        ),
    )


# Jeu de contrôles ---------------------------------------------------------------------------

_BASE_SPECS = (
    _Spec(
        "updates.dsm",
        Text(fr="DSM à jour", en="DSM up to date"),
        "high",
        ("dsm.update",),
        lambda _t, lang: say(
            lang,
            fr="DSM à jour dans sa version majeure.",
            en="DSM up to date within its major version.",
        ),
        Text(
            fr="Installer la mise à jour de DSM après une sauvegarde (Panneau de configuration, "
            "Mise à jour et restauration).",
            en="Install the DSM update after a backup (Control Panel, Update & Restore).",
        ),
        _dsm_update,
    ),
    _Spec(
        "updates.packages",
        Text(fr="Paquets à jour", en="Packages up to date"),
        "medium",
        ("packages.list",),
        lambda _t, lang: say(lang, fr="Paquets à jour.", en="Packages up to date."),
        Text(
            fr="Mettre à jour les paquets dans le Centre de paquets, ou activer leur mise à jour "
            "automatique.",
            en="Update the packages in Package Center, or turn on their automatic updates.",
        ),
        _packages,
    ),
    _Spec(
        "accounts.admin_two_factor",
        Text(
            fr="Double authentification des administrateurs",
            en="Two-factor authentication for administrators",
        ),
        "high",
        ("users.list", "security.settings"),
        lambda _t, lang: say(
            lang,
            fr="Tous les administrateurs actifs ont la double authentification.",
            en="Every active administrator has two-factor authentication.",
        ),
        Text(
            fr="Activer la double authentification sur chaque compte administrateur, puis "
            "l'imposer aux administrateurs (Panneau de configuration, Sécurité, Compte). Fulmar "
            "n'a pas de compte : rien de son côté ne s'en trouve bloqué.",
            en="Turn on two-factor authentication for each administrator account, then enforce "
            "it for administrators (Control Panel, Security, Account). Fulmar has no account: "
            "nothing on its side gets locked out.",
        ),
        _admin_two_factor,
    ),
    _Spec(
        "accounts.builtin_admin",
        Text(fr="Compte « admin » d'origine", en="Built-in “admin” account"),
        "high",
        ("users.list",),
        lambda _t, lang: say(
            lang,
            fr="Compte « admin » d'origine désactivé.",
            en="Built-in “admin” account disabled.",
        ),
        Text(
            fr="Désactiver le compte « admin » d'origine, après avoir vérifié qu'un autre "
            "administrateur existe (Panneau de configuration, Utilisateur et groupe).",
            en="Disable the built-in “admin” account, after checking that another administrator "
            "exists (Control Panel, User & Group).",
        ),
        _builtin("admin"),
    ),
    _Spec(
        "accounts.guest",
        Text(fr="Compte « guest »", en="“guest” account"),
        "medium",
        ("users.list",),
        lambda _t, lang: say(
            lang, fr="Compte « guest » désactivé.", en="“guest” account disabled."
        ),
        Text(
            fr="Désactiver le compte « guest » (Panneau de configuration, Utilisateur et groupe).",
            en="Disable the “guest” account (Control Panel, User & Group).",
        ),
        _builtin("guest"),
    ),
    _Spec(
        "access.ssh",
        Text(fr="SSH", en="SSH"),
        "medium",
        ("security.settings",),
        lambda _t, lang: say(
            lang, fr="SSH coupé quand il ne sert pas.", en="SSH off when not in use."
        ),
        Text(
            fr="Couper SSH s'il ne sert pas (Panneau de configuration, Terminal et SNMP) ; sinon "
            "le réserver aux clés, changer le port 22 et le filtrer par le pare-feu.",
            en="Turn SSH off if you don’t use it (Control Panel, Terminal & SNMP); otherwise "
            "allow keys only, change port 22 and filter it with the firewall.",
        ),
        _ssh,
    ),
    _Spec(
        "access.telnet",
        Text(fr="Telnet", en="Telnet"),
        "high",
        ("security.settings",),
        lambda _t, lang: say(lang, fr="Telnet coupé.", en="Telnet off."),
        Text(
            fr="Couper Telnet, qui transmet les mots de passe en clair (Panneau de configuration, "
            "Terminal et SNMP).",
            en="Turn Telnet off: it sends passwords in clear text (Control Panel, Terminal & "
            "SNMP).",
        ),
        _telnet,
    ),
    _Spec(
        "access.firewall",
        Text(fr="Pare-feu", en="Firewall"),
        "medium",
        ("security.settings",),
        lambda _t, lang: say(lang, fr="Pare-feu actif.", en="Firewall on."),
        Text(
            fr="1. Panneau de configuration, Sécurité, Pare-feu : modifier les règles du profil. "
            "2. Autoriser d'abord votre réseau local et les ports utilisés (DSM 5000 et 5001, "
            "partages SMB, adresse de dépôt du hub s'il est ailleurs), puis refuser le reste. "
            "3. Cocher « Activer le pare-feu », appliquer, et vérifier depuis un autre appareil.",
            en="1. Control Panel, Security, Firewall: edit the profile's rules. 2. First allow "
            "your local network and the ports in use (DSM 5000 and 5001, SMB shares, the hub's "
            "deposit address if it lives elsewhere), then deny the rest. 3. Tick “Enable "
            "firewall”, apply, and check from another device.",
        ),
        _firewall,
    ),
    _Spec(
        "access.auto_block",
        Text(fr="Blocage automatique", en="Auto block"),
        "medium",
        ("security.settings",),
        lambda _t, lang: say(
            lang,
            fr="Blocage automatique des adresses actif.",
            en="Automatic blocking of addresses on.",
        ),
        Text(
            fr="Activer le blocage automatique (Panneau de configuration, Sécurité, Protection).",
            en="Turn on auto block (Control Panel, Security, Protection).",
        ),
        _auto_block,
    ),
    _Spec(
        "access.quickconnect",
        Text(fr="QuickConnect", en="QuickConnect"),
        "info",
        ("security.settings",),
        lambda _t, lang: say(
            lang,
            fr="QuickConnect coupé s'il ne sert pas.",
            en="QuickConnect off when not in use.",
        ),
        Text(
            fr="S'il ne sert pas : Panneau de configuration, Accès externe, QuickConnect, décocher "
            "« Activer QuickConnect ». S'il sert : dans les paramètres avancés, ne laisser que les "
            "services utilisés.",
            en="If unused: Control Panel, External Access, QuickConnect, untick “Enable "
            "QuickConnect”. If used: in the advanced settings, keep only the services you use.",
        ),
        _quickconnect,
    ),
    _Spec(
        "certificates.validity",
        Text(fr="Certificats", en="Certificates"),
        "high",
        ("certificates.list",),
        lambda t, lang: say(
            lang,
            fr=f"Certificats utilisés valides plus de {t.certificate_min_days} jours "
            f"({t.certificate_renewed_min_days} pour ceux que DSM renouvelle seul).",
            en=f"Certificates in use valid for more than {t.certificate_min_days} days "
            f"({t.certificate_renewed_min_days} for those DSM renews on its own).",
        ),
        Text(
            fr="Renouveler le certificat, ou laisser DSM le renouveler (Let's Encrypt), et "
            "vérifier les services qui l'emploient (Panneau de configuration, Sécurité, "
            "Certificat).",
            en="Renew the certificate, or let DSM renew it (Let’s Encrypt), and check the "
            "services that use it (Control Panel, Security, Certificate).",
        ),
        _certificates,
    ),
    _Spec(
        "backup.tasks",
        Text(fr="Hyper Backup : au moins une tâche", en="Hyper Backup: at least one task"),
        "high",
        ("backup.hyperbackup.tasks",),
        lambda _t, lang: say(
            lang,
            fr="Au moins une tâche Hyper Backup sauvegarde ce NAS.",
            en="At least one Hyper Backup task backs up this NAS.",
        ),
        Text(
            fr="Créer une tâche Hyper Backup vers un autre NAS, Synology C2 ou un stockage en "
            "ligne. Si ce NAS est sauvegardé autrement, ignorer ce contrôle.",
            en="Create a Hyper Backup task to another NAS, Synology C2 or cloud storage. If this "
            "NAS is backed up another way, ignore this check.",
        ),
        _tasks,
        when_unsupported=lambda lang: _no_backup(lang, installed=False),
    ),
    _Spec(
        "backup.recent_success",
        Text(fr="Hyper Backup : dernière réussite", en="Hyper Backup: last success"),
        "high",
        ("backup.hyperbackup.tasks", "system.time"),
        lambda t, lang: say(
            lang,
            fr=f"Chaque tâche planifiée a réussi depuis moins de {t.backup_max_age_hours} h, "
            "ou selon son planning.",
            en=f"Each scheduled task succeeded less than {t.backup_max_age_hours} h ago, or as "
            "its schedule requires.",
        ),
        Text(
            fr="Ouvrir Hyper Backup : lire le journal de la tâche en cause, vérifier que sa "
            "destination est joignable et a de la place, puis la relancer. Une tâche lancée à la "
            "main se planifie dans ses paramètres.",
            en="Open Hyper Backup: read the task's log, check that its destination is reachable "
            "and has space, then run it again. A task run by hand gets a schedule in its "
            "settings.",
        ),
        _recent_success,
        when_unsupported=checks_backup.no_hyper_backup,
    ),
    _Spec(
        "backup.last_result",
        Text(fr="Hyper Backup : tâches en erreur", en="Hyper Backup: tasks in error"),
        "high",
        ("backup.hyperbackup.tasks",),
        lambda _t, lang: say(lang, fr="Aucune tâche en erreur.", en="No task in error."),
        Text(
            fr="Ouvrir le journal de la tâche dans Hyper Backup, corriger la cause (destination "
            "pleine, déconnectée ou protégée en écriture), puis relancer la sauvegarde.",
            en="Open the task’s log in Hyper Backup, fix the cause (destination full, "
            "disconnected or write-protected), then run the backup again.",
        ),
        _last_result,
        when_unsupported=checks_backup.no_hyper_backup,
    ),
    _Spec(
        "backup.integrity",
        Text(fr="Hyper Backup : contrôle d'intégrité", en="Hyper Backup: integrity check"),
        "medium",
        ("backup.hyperbackup.tasks", "system.time"),
        lambda t, lang: say(
            lang,
            fr=f"Un contrôle d'intégrité de moins de {t.integrity_max_age_days} jours sur "
            "chaque tâche multiversion.",
            en=f"An integrity check less than {t.integrity_max_age_days} days old on every "
            "multi-version task.",
        ),
        Text(
            fr="Planifier un contrôle d'intégrité régulier dans les réglages de la tâche (Hyper "
            "Backup), et en lancer un maintenant.",
            en="Schedule a regular integrity check in the task settings (Hyper Backup), and run "
            "one now.",
        ),
        _integrity,
        when_unsupported=checks_backup.no_hyper_backup,
    ),
    _Spec(
        "storage.volume_usage",
        Text(fr="Remplissage des volumes", en="Volume usage"),
        "high",
        ("storage.overview",),
        lambda t, lang: say(
            lang,
            fr=f"Volumes remplis à moins de {t.volume_warning_pct} %, ou avec plus de "
            f"{_size(t.volume_warning_free_gb * _GB, 'fr')} libres ; échec à "
            f"{t.volume_failure_pct} % avec moins de {_size(t.volume_failure_free_gb * _GB, 'fr')} "
            "libres. Un volume peut avoir ses propres seuils (page Stockage).",
            en=f"Volumes less than {t.volume_warning_pct}% full, or with more than "
            f"{_size(t.volume_warning_free_gb * _GB, 'en')} free; failure at "
            f"{t.volume_failure_pct}% with less than "
            f"{_size(t.volume_failure_free_gb * _GB, 'en')} free. A volume can have its own "
            "limits (Storage page).",
        ),
        Text(
            fr="Libérer de la place (corbeilles, instantanés, anciennes versions de Hyper Backup) "
            "ou agrandir le volume.",
            en="Free up space (recycle bins, snapshots, old Hyper Backup versions) or expand the "
            "volume.",
        ),
        _volume_usage,
    ),
    _Spec(
        "storage.disks",
        Text(fr="Santé des disques", en="Disk health"),
        "high",
        ("storage.overview",),
        lambda _t, lang: say(
            lang,
            fr="Disques sains (état et SMART normaux).",
            en="Healthy disks (normal state and SMART).",
        ),
        Text(
            fr="1. Sauvegarder sans attendre. 2. Gestionnaire de stockage, HDD/SSD : noter la baie "
            "du disque en cause. 3. Le remplacer par un disque de même taille ou plus grand, puis "
            "lancer la réparation du groupe de stockage.",
            en="1. Back up right away. 2. Storage Manager, HDD/SSD: note the faulty disk's bay. "
            "3. Replace it with a disk of the same size or larger, then repair the storage pool.",
        ),
        _disks,
    ),
    _Spec(
        "storage.pools",
        Text(fr="Groupes de stockage et volumes", en="Storage pools and volumes"),
        "high",
        ("storage.overview",),
        lambda _t, lang: say(
            lang,
            fr="Groupes de stockage et volumes sans dégradation (le remplissage a son contrôle "
            "à part).",
            en="Storage pools and volumes, none degraded (usage has its own check).",
        ),
        Text(
            fr="1. Sauvegarder d'abord. 2. Gestionnaire de stockage, Stockage : ouvrir le groupe "
            "ou le volume en cause et suivre « Réparer ». Un disque manquant ou en panne se "
            "remplace avant.",
            en="1. Back up first. 2. Storage Manager, Storage: open the pool or volume at fault "
            "and follow “Repair”. A missing or failed disk is replaced first.",
        ),
        _pools,
    ),
    _Spec(
        "ups.configured",
        Text(fr="Onduleur", en="UPS"),
        "medium",
        ("ups.status",),
        lambda _t, lang: say(
            lang,
            fr="Onduleur configuré, NAS sur secteur.",
            en="UPS configured, NAS on mains power.",
        ),
        Text(
            fr="Brancher un onduleur et activer sa prise en charge (Panneau de configuration, "
            "Matériel et alimentation, Onduleur), pour un arrêt propre en cas de coupure.",
            en="Connect a UPS and turn on its support (Control Panel, Hardware & Power, UPS), for "
            "a clean shutdown during a power cut.",
        ),
        _ups,
    ),
    _Spec(
        "security_advisor.critical",
        Text(fr="Security Advisor", en="Security Advisor"),
        "high",
        ("security.advisor",),
        lambda t, lang: say(
            lang,
            fr=f"Aucun point critique, analyse de moins de {t.advisor_max_age_days} jours.",
            en=f"No critical issue, scan less than {t.advisor_max_age_days} days old.",
        ),
        Text(
            fr="Ouvrir Security Advisor (menu principal de DSM), lire chaque point en rouge et "
            "appliquer son conseil, puis relancer l'analyse.",
            en="Open Security Advisor (DSM main menu), read each item in red and apply its "
            "advice, then run the scan again.",
        ),
        _advisor,
    ),
    _Spec(
        "shares.encrypted_mounted",
        Text(fr="Dossiers chiffrés montés", en="Encrypted folders mounted"),
        "medium",
        ("shares.list",),
        lambda _t, lang: say(
            lang,
            fr="Chaque dossier partagé chiffré est monté.",
            en="Every encrypted shared folder is mounted.",
        ),
        Text(
            fr="1. Panneau de configuration › Dossier partagé : choisir le dossier, puis "
            "Chiffrement › Monter, et saisir sa clé ou son mot de passe. 2. Pour qu'un "
            "redémarrage ne l'oublie plus : Chiffrement › Gestionnaire de clés, y ajouter la clé "
            "du dossier et activer son montage automatique au démarrage.",
            en="1. Control Panel › Shared Folder: select the folder, then Encryption › Mount, and "
            "enter its key or password. 2. So a restart no longer leaves it closed: Encryption › "
            "Key Manager, add the folder’s key there and turn on mounting at startup.",
        ),
        _encrypted_mounted,
    ),
    _Spec(
        "shares.recycle_bin",
        Text(fr="Corbeille des dossiers partagés", en="Recycle bin for shared folders"),
        "info",
        ("shares.list",),
        lambda _t, lang: say(
            lang,
            fr="Corbeille active sur les dossiers partagés.",
            en="Recycle bin on for shared folders.",
        ),
        Text(
            fr="Activer la corbeille des dossiers partagés et planifier son vidage (Panneau de "
            "configuration, Dossier partagé).",
            en="Turn on the recycle bin for shared folders and schedule its emptying (Control "
            "Panel, Shared Folder).",
        ),
        _recycle_bin,
    ),
    _Spec(
        "shares.snapshots",
        Text(fr="Instantanés des dossiers partagés", en="Snapshots of shared folders"),
        "info",
        ("shares.list",),
        lambda _t, lang: say(
            lang,
            fr="Instantanés planifiés sur les dossiers partagés.",
            en="Snapshots scheduled for shared folders.",
        ),
        Text(
            fr="Planifier des instantanés avec Snapshot Replication : ils protègent des "
            "suppressions et des rançongiciels.",
            en="Schedule snapshots with Snapshot Replication: they protect against deletions and "
            "ransomware.",
        ),
        _snapshots,
    ),
)


def _ordered() -> tuple[_Spec, ...]:
    """Les contrôles d'origine et ceux du 2026-11-26, rangés par catégorie."""

    def of(prefix: str) -> tuple[_Spec, ...]:
        return tuple(s for s in _BASE_SPECS if s.id.startswith(prefix + "."))

    vitals = {s.id: s for s in checks_vitals.SPECS}
    return (
        vitals["system.reachable"],
        *checks_releveur.SPECS,
        vitals["system.cpu"],
        vitals["system.memory"],
        vitals["system.temperature"],
        *checks_access.SPECS_SYSTEM,
        *of("updates"),
        *checks_access.SPECS_UPDATES,
        *checks_synology.SPECS,
        *of("accounts"),
        *checks_access.SPECS_ACCOUNTS,
        *of("access"),
        *checks_access.SPECS_ACCESS,
        *checks_access.SPECS_LOGINS,
        *of("certificates"),
        *of("backup"),
        *checks_backup.SPECS,
        *checks_abb.SPECS,
        *of("storage"),
        *checks_disks.SPECS,
        vitals["containers.state"],
        *of("ups"),
        *of("security_advisor"),
        *of("shares"),
        *checks_access.SPECS_FILES,
    )


_SPECS = _ordered()

_UNKNOWN_ADVICE = Text(
    fr="Relancer le contrôle ; si la lecture échoue encore, vérifier le paquet concerné et que "
    "la tâche « Fulmar » tourne dans le Planificateur de tâches de DSM.",
    en="Run the check again; if the read still fails, check the package concerned and that "
    "the “Fulmar” task runs in DSM's Task Scheduler.",
)


def _unreadable(op_id: str, sub: SubResult | None, lang: Lang) -> str:
    if sub is not None and sub.error == "unsupported":
        return say(
            lang,
            fr=f"Lecture impossible : {op_id} n'est pas pris en charge par ce NAS.",
            en=f"Could not read: {op_id} is not supported by this NAS.",
        )
    if sub is not None and sub.error == "not_kept":
        return say(
            lang,
            fr=f"Pas encore relu depuis le redémarrage du hub : {op_id} ne se garde qu'en "
            "mémoire, il revient au prochain relevé complet.",
            en=f"Not read since the hub restarted: {op_id} is kept in memory only and comes "
            "back with the next full reading.",
        )
    if sub is not None and sub.error == "dsm_error":
        return say(
            lang,
            fr=f"Lecture impossible : DSM a refusé {op_id} (code {sub.dsm_code}).",
            en=f"Could not read: DSM refused {op_id} (code {sub.dsm_code}).",
        )
    if sub is not None and sub.error == "no_answer":
        return say(
            lang,
            fr=f"Lecture impossible : {op_id} n'a pas répondu à temps.",
            en=f"Could not read: {op_id} did not answer in time.",
        )
    return say(
        lang,
        fr=f"Lecture impossible : réponse inattendue de DSM pour {op_id}.",
        en=f"Could not read: unexpected answer from DSM for {op_id}.",
    )


_SHOWN = ("failed", "warning")


def _check(spec: _Spec, reads: _Reads) -> Check:
    source = spec.sources[0]
    sub = reads.subs.get(source)
    lang = reads.lang
    reads.asked.clear()
    if sub is not None and sub.result is not None:
        verdict = spec.evaluate(sub.result, reads)
        if silent := reads.silent():
            verdict = _Verdict(
                "unknown",
                _unreadable(silent, reads.subs[silent], lang),
                advice=_UNKNOWN_ADVICE(lang),
            )
    elif spec.always:
        verdict = spec.evaluate(None, reads)
    elif spec.when_unsupported is not None and sub is not None and sub.error == "unsupported":
        verdict = spec.when_unsupported(lang)
    else:
        verdict = _Verdict("unknown", _unreadable(source, sub, lang), advice=_UNKNOWN_ADVICE(lang))
    check = Check(
        id=spec.id,
        category=spec.id.split(".")[0],
        title=spec.title(lang),
        severity=spec.severity,
        status=verdict.status,
        observed=verdict.observed,
        expected=spec.expected(reads.limits, lang),
        advice=None if verdict.status == "ok" else verdict.advice or spec.advice(lang),
        # Pourquoi et attention (2026-12-21) : pour un contrôle en échec ou à surveiller.
        why=WHY[spec.id](lang) if spec.id in WHY and verdict.status in _SHOWN else None,
        caution=CAUTION[spec.id](lang) if spec.id in CAUTION and verdict.status in _SHOWN else None,
        items=list(verdict.items),
        levels=list(verdict.levels),
        sources=list(spec.sources),
    )
    check._facts = verdict.facts
    return check


def _kept(spec: _Spec, reads: _Reads, ctx: OpContext) -> Check:
    """Le contrôle sans les éléments mis de côté un par un (un disque, depuis Stockage). Tous le
    sont : le verdict reste, le contrôle entier est de côté. L'un d'eux a empiré : il revient, et
    le constat le dit."""
    check = _check(spec, reads)
    rules = ctx.settings.aside.items.get(spec.id)
    if not rules or not check._facts:
        return check
    now = reads.now or datetime.now(UTC)
    held: dict[str, tuple[Fact, ItemRule]] = {}
    back: dict[str, tuple[Fact, ItemRule]] = {}
    for fact in check._facts:
        rule = rules.get(fact.key)
        if rule is not None and not rule.over(now):
            (back if rule.worse(fact) else held)[fact.key] = (fact, rule)
    if not held and not back:
        return check
    every = len(held) == len(check._facts)
    out = check
    if held and not every:
        out = _check(spec, replace(reads, skip=frozenset(held)))
        out._facts, out._whole = check._facts, check.status
        others = len(held)
        out.observed += " " + reads.say(
            fr=f"{_n(others, 'autre est mis de côté', 'autres sont mis de côté')}.",
            en=f"{_n(others, 'other is set aside', 'others are set aside')}.",
        )
    out.items_aside = [
        ItemAside(name=f.name, kind=r.kind, level=f.level, until=_utc_text(r.until), note=r.note)
        for f, r in held.values()
    ]
    for fact, rule in back.values():
        out.observed += " " + _worsened(reads, fact, rule)
    out._back = frozenset(f.name for f, _ in back.values())
    if every:
        rules_held = [r for _, r in held.values()]
        ends = [r.until for r in rules_held if r.until]
        out.aside = SetAside(
            kind="later" if ends else "ignored",
            scope="nas",
            until=_utc_text(min(ends, default=None)),
            note=rules_held[0].note if len(rules_held) == 1 else "",
        )
    return out


def _worsened(reads: _Reads, fact: Fact, rule: ItemRule) -> str:
    """« Drive 7 a empiré depuis que vous l'avez mis de côté : 287, puis 295 secteurs… »"""
    risen = rule.risen(fact)
    text = reads.say(
        fr=f"{fact.name} a empiré depuis que vous l'avez mis de côté",
        en=f"{fact.name} got worse since you set it aside",
    )
    if risen is None:
        return f"{text}."
    name, before, after = risen
    words = checks_disks.COUNT_WORDS[name](reads.lang)
    return text + reads.say(
        fr=f" : {before}, puis {after} {words}.", en=f": {before}, then {after} {words}."
    )


def _utc_text(at: datetime | None) -> str | None:
    return at.astimezone(UTC).isoformat(timespec="seconds") if at else None


def _set_aside(spec: _Spec, ctx: OpContext, reads: _Reads) -> Check:
    """La marque de ce que la console a mis de côté. La situation se compare toujours en anglais
    et avec les noms, quels que soient la langue et les droits de celui qui lit."""

    check = _kept(spec, reads, ctx)

    def key() -> str:
        return _kept(spec, replace(reads, lang="en", personal=True), ctx).situation()

    mark = ctx.settings.aside.of(check.id, check.status, key, reads.now or datetime.now(UTC))
    if mark is None:
        return check
    aside = SetAside(kind=mark.kind, scope=mark.scope, until=_utc_text(mark.until), note=mark.note)
    return check.model_copy(update={"aside": aside})


def _report(ctx: OpContext, subs: Mapping[str, SubResult]) -> AuditReport:
    reads = _Reads(
        subs,
        ctx.settings.audit,
        "personal:read" in ctx.principal.scopes,
        lang=ctx.lang,
        history=ctx.history,
        # L'heure du calcul, pas celle de la plus ancienne lecture en cache (vu le 2026-12-01).
        now=ctx.now or ctx.fetched_at,
    )
    checks = [_set_aside(spec, ctx, reads) for spec in _SPECS]
    counted = [c.status for c in checks if c.aside is None or c.status == "ok"]
    return AuditReport(
        summary=AuditSummary(
            status=_worst(c.status for c in checks if c.severity != "info" and c.aside is None),
            total=len(checks),
            ok=counted.count("ok"),
            warning=counted.count("warning"),
            failed=counted.count("failed"),
            unknown=counted.count("unknown"),
            aside=len(checks) - len(counted),
        ),
        thresholds=asdict(ctx.settings.audit),
        checks=checks,
        unavailable=[
            UnavailableRead(op=op_id, reason=sub.error or "unexpected", dsm_code=sub.dsm_code)
            for op_id, sub in subs.items()
            if sub.result is None
        ],
    )


OPERATIONS = [
    Operation(
        id="audit.checks",
        title="Audit checks",
        description='"ok", "warning", "failed" or "unknown" verdicts on updates, '
        "accounts, access, certificates, Hyper Backup, storage, the UPS, Security "
        "Advisor and shares, with the value read, the value expected and advice. "
        "Reads the other operations without requiring their scopes; returns only "
        "verdicts and counts, and account names only with personal:read.",
        kind="read",
        scope="audit:checks",
        path="/audit/checks",
        result_model=AuditReport,
        transform=_report,
        composes=COMPOSES,
    ),
]


def check_titles(lang) -> dict[str, str]:
    """Le titre de chaque contrôle dans la langue demandée (bilan du mois)."""
    return {spec.id: spec.title(lang) for spec in _SPECS}
