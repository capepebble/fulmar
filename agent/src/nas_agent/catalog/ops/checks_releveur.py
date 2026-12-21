"""Le contrôle « Tâche Fulmar » (bloc 1 du 2026-12-08) : le texte collé dans la tâche de
démarrage du NAS fait-il tourner le programme de cette version du moteur ?

Une nouvelle version du moteur change parfois le programme de la tâche : le NAS continue de
déposer, mais avec l'ancien. Le contrôle le dit, et l'alerte part comme pour les autres.
"""

from __future__ import annotations

from nas_agent.catalog.ops.checks_base import Reads, Spec, Verdict
from nas_agent.i18n import Text, say


def _task(st, r: Reads) -> Verdict:
    if st is None or st.link != "releveur":
        return Verdict(
            "ok",
            r.say(
                fr="Sans objet : ce NAS ne se lit pas par une tâche.",
                en="Not applicable: this NAS is not read through a task.",
            ),
        )
    if st.text is None or st.current is None:
        return Verdict(
            "unknown",
            r.say(fr="Aucun dépôt de la tâche encore.", en="No deposit from the task yet."),
        )
    if st.current:
        return Verdict(
            "ok",
            r.say(
                fr="La tâche fait tourner le programme de cette version.",
                en="The task runs this version's program.",
            ),
        )
    return Verdict(
        "warning",
        r.say(
            fr="Le texte de la tâche vient d'une version précédente de Fulmar.",
            en="The task's text comes from an earlier version of Fulmar.",
        ),
    )


SPECS = (
    Spec(
        "system.releveur",
        Text(fr="Tâche Fulmar", en="Fulmar task"),
        "medium",
        ("agent.releveur",),
        lambda _t, lang: say(
            lang,
            fr="La tâche « Fulmar » du NAS fait tourner le programme de cette version.",
            en="The NAS's “Fulmar” task runs this version's program.",
        ),
        Text(
            fr="Remplacer le texte de la tâche, une seule fois : dans les Réglages de ce NAS, "
            "« Remplacer le texte… » ; puis dans DSM (Panneau de configuration, Planificateur de "
            "tâches), le coller à la place de l'ancien dans la tâche « Fulmar », OK, et exécuter "
            "la tâche. L'ancien texte vaut jusque-là ; le NAS reste dans le parc.",
            en="Replace the task's text, once: in this NAS's Settings, “Replace the text…”; then "
            "in DSM (Control Panel, Task Scheduler), paste it in place of the old one in the "
            "“Fulmar” task, OK, and Run the task. The old text keeps working until then; the NAS "
            "stays in the fleet.",
        ),
        _task,
    ),
)
