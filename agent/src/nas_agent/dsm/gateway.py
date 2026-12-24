"""Ce que le moteur attend d'un lecteur de DSM, et les erreurs d'une lecture.

Depuis le bloc 1 du 2026-12-08, le moteur ne se connecte plus à aucun DSM : il n'a ni compte,
ni mot de passe, ni session. Un NAS se lit par le dernier relevé que son releveur a déposé
(`nas_agent.deposit.caller`), ou, en développement et dans les essais, par des réponses
enregistrées. Le nom du module est resté ; la passerelle qui se connectait à DSM est retirée
(conception 2026-12-03-sans-mot-de-passe, section 0).
"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime
from typing import Any, Protocol


class DsmGatewayError(Exception):
    """Base des erreurs d'une lecture ; le message ne porte jamais de secret."""


class DsmError(DsmGatewayError):
    def __init__(self, code: int, api: str | None = None, details: Any = None):
        super().__init__(f"DSM answered with error {code}" + (f" ({api})" if api else ""))
        self.code = code
        self.api = api
        # Le détail que DSM joint à certaines erreurs (« errors ») : les raisons d'un refus.
        self.details = details


class DsmUnreachable(DsmGatewayError):
    """`since` : le dernier signe du NAS, quand on le connaît."""

    def __init__(self, *args: object, since: datetime | None = None):
        super().__init__(*args)
        self.since = since


class DsmFirstReading(DsmUnreachable):
    """Un NAS relié par le releveur qui dépose déjà ses constantes, son premier relevé complet
    encore en route (une minute environ) : il n'est pas hors ligne (vu le 2026-12-17)."""


class DsmNeverLinked(DsmUnreachable):
    """Un NAS ajouté au hub, dont le texte n'a encore jamais tourné : il n'est pas en panne, il
    reste à relier (revue du 2026-12-24)."""


class DsmNoAnswer(DsmUnreachable):
    """Une lecture restée sans réponse sur le NAS : un paquet qui s'éveille, pas forcément DSM
    muet."""


class DsmNotKept(DsmGatewayError):
    """Une lecture que le hub ne garde qu'en mémoire (données personnelles, revue C1 du
    2026-12-07), pas encore revenue depuis son redémarrage : elle revient au relevé suivant."""

    def __init__(self, api: str):
        super().__init__(f"API {api} kept in memory only, not read since the hub restarted")
        self.api = api


class DsmUnsupported(DsmGatewayError):
    def __init__(self, api: str):
        super().__init__(f"API {api} missing on this NAS")
        self.api = api


class DsmCaller(Protocol):
    async def call(
        self,
        api: str,
        method: str,
        *,
        max_version: int,
        min_version: int = 1,
        params: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]: ...
