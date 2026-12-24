"""Contrôles des constantes et de la disponibilité : processeur, mémoire, températures, DSM
joignable, conteneurs (conception 2026-11-26-meilleur-produit, sections 3.1 et 3.2).

Les seuils deviennent des contrôles : ils sonnent, reviennent à la normale et se coupent dans
la console comme les autres. Processeur et mémoire se lisent en moyenne sur 15 minutes dans
l'historique de l'agent ; sans historique, la valeur du moment.
"""

from __future__ import annotations

from collections.abc import Iterable
from datetime import datetime, timedelta

from nas_agent.catalog.ops.checks_base import (
    Reads,
    Spec,
    Verdict,
    hours_between,
    minutes_text,
    pair,
    plural,
)
from nas_agent.i18n import Lang, Text, say

WINDOW = timedelta(minutes=15)
# Moins d'échantillons que cela sur 15 minutes : l'historique ne suffit pas, valeur du moment.
_MIN_SAMPLES = 5
# Codes du relevé qui disent que DSM ne répond plus, ou ne doit plus être écouté.
_SILENT = {"dsm_unreachable", "dsm_certificate"}
# Ajouté au hub, jamais relié : ni joignable, ni en panne (revue du 2026-12-24).
NEVER_LINKED = "never_linked"
_CORE_READS = ("system.utilization", "system.info", "storage.overview")
# Codes de sortie d'un arrêt voulu : 0 (propre), 137 (SIGKILL de docker stop), 143 (SIGTERM).
_CLEAN_EXITS = {0, 137, 143}


def _mean(r: Reads, metric: str) -> float | None:
    if r.history is None or r.now is None:
        return None
    points = r.history.read("1m", r.now - WINDOW).get((metric, ""), [])
    samples = sum(p.n for p in points)
    if samples < _MIN_SAMPLES:
        return None
    return sum(p.avg * p.n for p in points) / samples


def _load_check(metric: str, limit_name: str, what: Text):
    def evaluate(u, r: Reads) -> Verdict:
        limit = getattr(r.limits, limit_name)
        mean = _mean(r, metric)
        now_value = u.cpu.total_pct if metric == "cpu_pct" else u.memory.real_usage_pct
        value = mean if mean is not None else now_value
        if value is None:
            return Verdict("unknown", r.say(fr="Valeur illisible.", en="Value unreadable."))
        label = what(r.lang)
        how = (
            r.say(fr="en moyenne sur 15 min", en="on average over 15 min")
            if mean is not None
            else r.say(fr="en ce moment", en="right now")
        )
        observed = r.say(
            fr=f"{label} à {round(value)} % {how}.", en=f"{label} at {round(value)}% {how}."
        )
        return Verdict("warning" if value >= limit else "ok", observed)

    return evaluate


def _hot_headline(r: Reads, n: int, disks: int, peak: float) -> str:
    """Ce qui chauffe, et jusqu'où : le NAS lui-même, un disque, plusieurs."""
    if n == 1 and not disks:
        return r.say(fr=f"Le NAS est trop chaud, {peak} °C.", en=f"The NAS is too hot, {peak} °C.")
    if n == 1:
        return r.say(
            fr=f"Un disque est trop chaud, {peak} °C.", en=f"A disk is too hot, {peak} °C."
        )
    if disks == n:
        return r.say(
            fr=f"{n} disques trop chauds, jusqu'à {peak} °C.",
            en=f"{n} disks too hot, up to {peak} °C.",
        )
    return r.say(
        fr=f"Le NAS et ses disques sont trop chauds, jusqu'à {peak} °C.",
        en=f"The NAS and its disks are too hot, up to {peak} °C.",
    )


def _temperature(info, r: Reads) -> Verdict:
    limits = r.limits
    storage = r.get("storage.overview")
    hot: list[str] = []
    readings: list[float] = []
    status = "ok"
    for disk in getattr(storage, "disks", None) or []:
        temp = disk.temperature_c
        if not temp or temp <= 0:
            continue
        # Un SSD travaille plus chaud qu'un disque dur : ses fabricants l'admettent jusqu'à 70 °C.
        warn_at, fail_at = (
            (limits.ssd_temperature_warning_c, limits.ssd_temperature_failure_c)
            if disk.ssd
            else (limits.disk_temperature_warning_c, limits.disk_temperature_failure_c)
        )
        if temp >= fail_at:
            status = "failed"
        elif temp >= warn_at:
            status = "warning" if status != "failed" else status
        else:
            continue
        hot.append(pair(r, disk.name or disk.id or "?", f"{temp} °C"))
        readings.append(temp)
    disks = len(readings)
    system = info.temperature_c if info is not None else None
    if system and system >= limits.system_temperature_warning_c:
        hot.insert(0, pair(r, r.say(fr="Système", en="System"), f"{system} °C"))
        readings.append(system)
        if status == "ok":
            status = "warning"
    if hot:
        return Verdict(status, _hot_headline(r, len(hot), disks, max(readings)), tuple(hot))
    temps = [d.temperature_c or 0 for d in getattr(storage, "disks", None) or []]
    hottest = max((t for t in temps if t > 0), default=None)
    parts = []
    if system:
        parts.append(r.say(fr=f"système à {system} °C", en=f"system at {system} °C"))
    if hottest:
        parts.append(
            r.say(fr=f"disque le plus chaud à {hottest} °C", en=f"hottest disk at {hottest} °C")
        )
    if not parts:
        return Verdict("unknown", r.say(fr="Aucune température lue.", en="No temperature read."))
    text = ", ".join(parts)
    return Verdict("ok", r.say(fr=f"Températures normales : {text}.", en=f"Normal: {text}."))


def silence(
    failing: Iterable[tuple[str, str, datetime]], now: datetime, minutes: int, lang: Lang
) -> Verdict:
    """NAS joignable, d'après le relevé : (lecture, code, depuis) des lectures en échec.

    Sert au rapport d'audit et à l'état des alertes quand le NAS ne dépose plus rien. Depuis le
    bloc 1 (2026-12-08), le hub ne lit plus DSM lui-même : `dsm_unreachable` dit qu'aucun relevé
    n'arrive de la tâche « Fulmar » du NAS (lecteur des dépôts).
    """
    failing = list(failing)
    if any(op in _CORE_READS and code == NEVER_LINKED for op, code, _ in failing):
        return Verdict(
            "unknown",
            say(
                lang,
                fr="Pas encore relié : son texte n'a pas encore été exécuté dans DSM.",
                en="Not linked yet: its text has not run in DSM.",
            ),
            advice=say(
                lang,
                fr="Coller son texte dans le Planificateur de tâches de DSM, puis exécuter la "
                "tâche.",
                en="Paste its text in DSM’s Task Scheduler, then run the task.",
            ),
        )
    silent = [(code, since) for op, code, since in failing if op in _CORE_READS and code in _SILENT]
    if not silent:
        return Verdict(
            "ok", say(lang, fr="Le NAS envoie ses relevés.", en="The NAS sends its readings.")
        )
    since = min(s for _, s in silent)
    elapsed = (now - since).total_seconds() / 60
    if elapsed < minutes:
        # Trop tôt pour sonner : une seconde lecture le dira.
        return Verdict(
            "ok", say(lang, fr="Le NAS envoie ses relevés.", en="The NAS sends its readings.")
        )
    duration = minutes_text(elapsed, lang)
    if any(code == "dsm_certificate" for code, _ in silent):
        return Verdict(
            "failed",
            say(
                lang,
                fr=f"Le certificat de DSM a changé il y a {duration} : l'agent refuse de lui "
                "parler.",
                en=f"DSM’s certificate changed {duration} ago: the agent refuses to talk to it.",
            ),
            advice=say(
                lang,
                fr="Si le certificat de DSM vient d'être changé, confirmer la nouvelle empreinte "
                "en reliant de nouveau l'agent ; sinon, chercher ce qui s'est glissé entre "
                "l'agent et le NAS.",
                en="If DSM’s certificate was just changed, confirm the new fingerprint by "
                "linking the agent again; otherwise, look for what got between the agent and "
                "the NAS.",
            ),
        )
    return Verdict(
        "failed",
        say(
            lang,
            fr=f"Rien reçu de ce NAS depuis {duration}.",
            en=f"Nothing received from this NAS for {duration}.",
        ),
    )


def _reachable(_info, r: Reads) -> Verdict:
    if r.history is None or r.now is None:
        return Verdict(
            "ok", r.say(fr="Le NAS envoie ses relevés.", en="The NAS sends its readings.")
        )
    # Un rapport qui se lit vient d'un relevé : « jamais relié » date alors de la lecture d'avant.
    failing = (
        (op, f.code, f.since)
        for op, f in r.history.status.failing.items()
        if f.code != NEVER_LINKED
    )
    return silence(failing, r.now, r.limits.unreachable_minutes, r.lang)


def _long_gone(x, r: Reads) -> bool:
    """Arrêté depuis plus d'un mois : un conteneur que personne n'a relancé ne manque à personne,
    et certains sortent avec un code quand on les arrête (portainer, 2 ; vu sur un vrai NAS)."""
    at = datetime.fromisoformat(x.finished_at) if x.finished_at else None
    hours = hours_between(r.now, at)
    return hours is not None and hours / 24 > r.limits.container_stopped_days


def _containers(c, r: Reads) -> Verdict:
    if not c.containers:
        return Verdict("ok", r.say(fr="Aucun conteneur.", en="No container."))
    failed: list[str] = []
    warned: list[str] = []
    old = 0
    for x in c.containers:
        if x.state == "restarting":
            failed.append(pair(r, x.name, r.say(fr="redémarre en boucle", en="restart loop")))
        elif x.health == "unhealthy":
            failed.append(pair(r, x.name, r.say(fr="en mauvaise santé", en="unhealthy")))
        elif x.oom_killed:
            warned.append(
                pair(r, x.name, r.say(fr="tué, mémoire épuisée", en="killed, out of memory"))
            )
        elif x.state in ("exited", "dead") and x.exit_code not in _CLEAN_EXITS:
            if _long_gone(x, r):
                old += 1
                continue
            code = x.exit_code if x.exit_code is not None else "?"
            warned.append(
                pair(r, x.name, r.say(fr=f"arrêté seul (code {code})", en=f"stopped (code {code})"))
            )
    if failed or warned:
        n = len(failed) + len(warned)
        return Verdict(
            "failed" if failed else "warning",
            r.say(
                fr=f"{plural(n, 'conteneur', 'conteneurs')} en difficulté.",
                en=f"{plural(n, 'container', 'containers')} in trouble.",
            ),
            tuple(failed + warned),
            levels=("failed",) * len(failed) + ("warning",) * len(warned),
        )
    total, running, days = c.summary.total, c.summary.running, r.limits.container_stopped_days
    return Verdict(
        "ok",
        r.say(
            fr=f"{plural(total, 'conteneur', 'conteneurs')}, {running} en marche, aucun en "
            "difficulté." + (f" {old} à l'arrêt depuis plus de {days} jours." if old else ""),
            en=f"{plural(total, 'container', 'containers')}, {running} running, none in trouble."
            + (f" {old} stopped for over {days} days." if old else ""),
        ),
    )


def _no_container_manager(lang: Lang) -> Verdict:
    return Verdict(
        "ok",
        say(
            lang, fr="Container Manager n'est pas installé.", en="Container Manager not installed."
        ),
    )


SPECS = (
    Spec(
        "system.reachable",
        Text(fr="NAS joignable", en="NAS reachable"),
        "high",
        ("system.info",),
        lambda t, lang: say(
            lang,
            fr=f"Le NAS envoie ses relevés au moteur ; une alerte au bout de "
            f"{t.unreachable_minutes} min de silence.",
            en=f"The NAS sends its readings to the engine; an alert after "
            f"{t.unreachable_minutes} min of silence.",
        ),
        # Les mêmes vérifications que « Rien n'arrive ? » de la console (DS1821+, 2026-12-11).
        Text(
            fr="Vérifier que le NAS est allumé et sur le réseau (câble, box, coupure de courant) ; "
            "dans DSM, que la tâche « Fulmar » existe, activée, avec l'utilisateur root, et a été "
            "exécutée (Panneau de configuration, Planificateur de tâches) ; que le NAS joint "
            "l'adresse de dépôt du moteur (pare-feu, port publié). Si le NAS est dans un autre "
            "tailnet que le moteur, partager aussi la machine du moteur avec le compte du NAS et "
            "autoriser autogroup:shared vers elle sur le seul port de dépôt.",
            en="Check that the NAS is on and connected (cable, router, power cut); in DSM, that "
            "the “Fulmar” task exists, is enabled, runs as root and has been run (Control Panel, "
            "Task Scheduler); that the NAS reaches the engine's deposit address (firewall, "
            "published port). If the NAS is in another tailnet than the engine, also share the "
            "engine's machine with the NAS's account and allow autogroup:shared to it on the "
            "deposit port only.",
        ),
        _reachable,
        always=True,
    ),
    Spec(
        "system.cpu",
        Text(fr="Processeur", en="Processor"),
        "medium",
        ("system.utilization",),
        lambda t, lang: say(
            lang,
            fr=f"Processeur sous {t.cpu_warning_pct} % en moyenne sur 15 min.",
            en=f"Processor below {t.cpu_warning_pct}% on average over 15 min.",
        ),
        Text(
            fr="Ouvrir le Moniteur de ressources (menu principal de DSM) pour voir ce qui occupe "
            "le processeur : un conteneur, l'indexation des photos ou des médias, une sauvegarde. "
            "L'arrêter, ou le replanifier la nuit.",
            en="Open Resource Monitor (DSM main menu) to see what keeps the processor busy: a "
            "container, photo or media indexing, a backup. Stop it, or reschedule it at night.",
        ),
        _load_check("cpu_pct", "cpu_warning_pct", Text(fr="Processeur", en="Processor")),
    ),
    Spec(
        "system.memory",
        Text(fr="Mémoire", en="Memory"),
        "medium",
        ("system.utilization",),
        lambda t, lang: say(
            lang,
            fr=f"Mémoire sous {t.memory_warning_pct} % en moyenne sur 15 min.",
            en=f"Memory below {t.memory_warning_pct}% on average over 15 min.",
        ),
        Text(
            fr="Arrêter ce qui ne sert pas (paquets, conteneurs) ou ajouter de la mémoire : un "
            "NAS à court de mémoire écrit sur ses disques et ralentit.",
            en="Stop what is not needed (packages, containers) or add memory: a NAS short of "
            "memory swaps to its disks and slows down.",
        ),
        _load_check("memory_pct", "memory_warning_pct", Text(fr="Mémoire", en="Memory")),
    ),
    Spec(
        "system.temperature",
        Text(fr="Températures", en="Temperatures"),
        "high",
        ("system.info", "storage.overview"),
        lambda t, lang: say(
            lang,
            fr=f"Disques durs sous {t.disk_temperature_warning_c} °C (échec à "
            f"{t.disk_temperature_failure_c} °C), SSD sous {t.ssd_temperature_warning_c} °C (échec "
            f"à {t.ssd_temperature_failure_c} °C), système sous "
            f"{t.system_temperature_warning_c} °C.",
            en=f"Hard disks below {t.disk_temperature_warning_c} °C (failure at "
            f"{t.disk_temperature_failure_c} °C), SSDs below {t.ssd_temperature_warning_c} °C "
            f"(failure at {t.ssd_temperature_failure_c} °C), system below "
            f"{t.system_temperature_warning_c} °C.",
        ),
        Text(
            fr="Dégager les aérations, dépoussiérer, vérifier les ventilateurs et la pièce : "
            "la chaleur use les disques.",
            en="Clear the vents, dust the NAS, check the fans and the room: heat wears disks out.",
        ),
        _temperature,
    ),
    Spec(
        "containers.state",
        Text(fr="Conteneurs", en="Containers"),
        "medium",
        ("containers.list",),
        lambda t, lang: say(
            lang,
            fr="Aucun conteneur en boucle, en mauvaise santé, ni arrêté seul depuis moins de "
            f"{t.container_stopped_days} jours.",
            en="No container looping, unhealthy, or stopped on its own in the last "
            f"{t.container_stopped_days} days.",
        ),
        Text(
            fr="Ouvrir le journal du conteneur dans Container Manager et corriger la cause "
            "(configuration, mémoire, image).",
            en="Open the container’s log in Container Manager and fix the cause "
            "(configuration, memory, image).",
        ),
        _containers,
        when_unsupported=_no_container_manager,
    ),
)
