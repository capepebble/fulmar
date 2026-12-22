"""La console connaît chaque contrôle de l'agent, dans le même ordre et avec ses mots.

`console/src/lib/fleet/hub-checks.json` est écrit d'après l'agent : la console n'affiche que les
contrôles qu'il liste (constat du 2026-11-28 : un contrôle ajouté sans sa fiche disparaissait sans
bruit), et son parc de démonstration en prend les conseils. Avant le 2026-12-22, ces textes se
recopiaient à la main et prenaient du retard. Pour le refaire :
`FULMAR_WRITE_SPECS=1 uv run pytest tests/test_console_specs.py`.
"""

import json
import os
from pathlib import Path

import pytest

from nas_agent.catalog.ops import checks
from nas_agent.catalog.ops.checks_help import CAUTION, WHY
from nas_agent.config import AuditThresholds

HUB_CHECKS = Path(__file__).resolve().parents[2] / "console/src/lib/fleet/hub-checks.json"


def _both(text) -> dict[str, str]:
    return {"en": text("en"), "fr": text("fr")}


def _cards() -> list[dict]:
    limits = AuditThresholds()
    return [
        {
            "id": spec.id,
            "severity": spec.severity,
            "sources": list(spec.sources),
            "title": _both(spec.title),
            "expected": _both(lambda lang, spec=spec: spec.expected(limits, lang)),
            "advice": _both(spec.advice),
            "why": _both(WHY[spec.id]) if spec.id in WHY else None,
            "caution": _both(CAUTION[spec.id]) if spec.id in CAUTION else None,
        }
        for spec in checks._SPECS
    ]


@pytest.mark.skipif(not HUB_CHECKS.parent.exists(), reason="console absente de cet arbre")
def test_console_knows_every_agent_check_in_agent_words():
    text = json.dumps(_cards(), ensure_ascii=False, indent=2) + "\n"
    if os.environ.get("FULMAR_WRITE_SPECS"):
        HUB_CHECKS.write_text(text, encoding="utf-8")
    assert json.loads(HUB_CHECKS.read_text(encoding="utf-8")) == json.loads(text), (
        "fiches de la console en retard : FULMAR_WRITE_SPECS=1 uv run pytest tests/test_console_specs.py"
    )
