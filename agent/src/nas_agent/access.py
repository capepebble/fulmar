"""Ce que lit agent.access (conception 2026-11-26-carte-sur-table) : les jetons, le parc, et
comment ce NAS se lit. Le détachement (agent.detach), qui effaçait le compte DSM de l'agent, est
retiré avec le compte (bloc 1 du 2026-12-08).
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING, Literal

if TYPE_CHECKING:
    from nas_agent.tokens import TokenStore


@dataclass(frozen=True)
class AccessSources:
    tokens: TokenStore
    # Les NAS du hub ; None hors du projet du moteur.
    fleet_size: Callable[[], int | None]
    # Comment ce NAS se lit : son releveur, des réponses enregistrées, ou rien (racine d'un hub).
    link: Literal["releveur", "fixtures", "none"] = "none"
    # L'empreinte du texte qui tourne sur le NAS (releveur) ; None : pas encore de dépôt.
    releveur_text: Callable[[], str | None] | None = None
    # Le hub reconnaît-il ce texte pour cette version (texte libre, à actions, ou épinglant un
    # programme qu'il sert encore) ? La même règle que le parc (2026-12-21).
    releveur_known: Callable[[str], bool] | None = None
    # SSH d'après le dernier ordre signé : (ouvert, ou None quand le relevé en dit plus ; heure à
    # laquelle le NAS le referme). Conception 2026-12-22-ouvrir-ssh.
    ssh_order: Callable[[], tuple[bool | None, float | None]] | None = None
