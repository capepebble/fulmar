"""La console a une fiche pour chaque contrôle de l'agent, dans le même ordre.

La console n'affiche que les contrôles dont elle a la fiche (`AGENT_ORDER` dans
`console/src/lib/fleet/specs-more.ts`) : un contrôle ajouté à l'agent sans sa fiche
disparaît de la console sans bruit (constat du 2026-11-28 pour `access.closing`).
"""

import re
from pathlib import Path

import pytest

from nas_agent.catalog.ops import checks

SPECS_MORE = Path(__file__).resolve().parents[2] / "console/src/lib/fleet/specs-more.ts"


def _console_order() -> list[str]:
    text = SPECS_MORE.read_text(encoding="utf-8")
    block = re.search(r"export const AGENT_ORDER = \[(.*?)\];", text, re.S)
    assert block, "AGENT_ORDER introuvable dans specs-more.ts"
    return re.findall(r'"([a-z_]+\.[a-z_0-9]+)"', block.group(1))


@pytest.mark.skipif(not SPECS_MORE.exists(), reason="console absente de cet arbre")
def test_console_knows_every_agent_check_in_agent_order():
    assert _console_order() == [s.id for s in checks._SPECS]
