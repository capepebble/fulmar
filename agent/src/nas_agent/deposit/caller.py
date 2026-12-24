"""Le moteur lit le dernier dépôt au lieu d'appeler DSM : catalogue, contrôles, historique,
console et MCP ne changent pas (conception 2026-12-03, section 0, point 3)."""

from __future__ import annotations

import time
from collections.abc import Callable, Mapping
from datetime import UTC, datetime
from typing import Any

from nas_agent.deposit.model import Read, Survey
from nas_agent.dsm.gateway import (
    DsmError,
    DsmFirstReading,
    DsmNeverLinked,
    DsmNoAnswer,
    DsmNotKept,
    DsmUnreachable,
    DsmUnsupported,
)
from nas_agent.releveur.reads import call_key

# Le releveur dépose un relevé toutes les 10 minutes : deux relevés manqués, et le NAS est tenu
# pour injoignable. Sans cela, un NAS éteint garderait ses derniers verdicts (revue du
# 2026-12-07, A2).
MAX_AGE_S = 25 * 60
# Disques au repos (conception du 2026-12-09) : le releveur remet son relevé jusqu'à 6 heures ;
# le dernier reste servi jusque-là, et 25 minutes de plus.
REST_MAX_AGE_S = 6 * 3600 + 25 * 60
# Code d'erreur d'une lecture que le releveur a écartée parce que trop grosse pour un dépôt.
TOO_LARGE = -2


class Answer(dict[str, Any]):
    """Une réponse de DSM tirée d'un relevé, avec l'heure à laquelle le hub l'a reçu : c'est
    l'heure de la lecture pour le moteur (âges, décalage de l'horloge du NAS), pas l'instant où
    le hub relit son dépôt."""

    read_at: datetime


class DepositCaller:
    """Un `DsmCaller` qui répond avec le dernier relevé déposé par le releveur d'un NAS.

    `latest` rend (heure de réception, relevé), ou None. Une lecture absente du relevé
    (opération à paramètres, API absente du NAS) est « non prise en charge », jamais « bonne » ;
    aucun relevé, ou un relevé trop ancien : NAS injoignable.
    """

    # Lu dans la mémoire du hub, jamais à DSM : la limite d'appels du moteur ne protège plus
    # DSM ; elle devient un garde-fou contre l'abus (engine, 2026-12-21).
    reads_from_memory = True

    # Le moteur passe les fenêtres de temps telles que le catalogue les déclare (`since`) : la
    # date qu'a calculée le NAS n'est pas celle que calcule le hub.
    relative_windows = True

    def __init__(
        self,
        latest: Callable[[], tuple[float, Survey] | None],
        *,
        clock: Callable[[], float] = time.time,
        max_age_s: float = MAX_AGE_S,
        seen: Callable[[], float | None] | None = None,
        mute_s: float | None = None,
        text: Callable[[], str | None] | None = None,
        resting: Callable[[], float | None] | None = None,
        transient: frozenset[str] = frozenset(),
        refused: Callable[[], tuple[str, int, float] | None] | None = None,
        known: Callable[[str], bool] | None = None,
        ssh: Callable[[], tuple[bool | None, float | None]] | None = None,
    ):
        self._latest = latest
        # Le hub reconnaît-il ce texte pour sa version (libre, à actions, ou épinglant un programme
        # qu'il sert encore) : la règle du parc, pour le contrôle « Tâche Fulmar » (2026-12-21).
        self.known = known
        # SSH ouvert pour un temps par un ordre signé (`Fleet.ssh_order`).
        self.ssh = ssh
        # Les appels que le hub ne garde qu'en mémoire (`DepositStore.transient`) : absents d'un
        # relevé relu sur le disque après un redémarrage, ils ne sont pas « non pris en charge ».
        self._transient = transient
        # Depuis quand les disques du NAS sont au repos, d'après ses constantes (ou None).
        self._resting = resting
        # L'empreinte du texte qui tourne sur le NAS, jointe à chaque dépôt (contrôle « Tâche
        # Fulmar »).
        self.text = text
        self._clock = clock
        self._max_age_s = max_age_s
        # « NAS muet » : aucun dépôt, relevé ou constantes, depuis `mute_s` (plan 2026-12-08,
        # décision 4 ; les constantes arrivent toutes les 30 secondes).
        self._seen = seen
        self._mute_s = mute_s
        # Le dernier dépôt refusé (sorte, code, heure), tant qu'aucun de cette sorte n'est passé.
        self._refused = refused
        self._indexed: tuple[Survey, dict[str, list[Read]]] | None = None

    def generation(self) -> tuple[str, int, bool] | None:
        """Le relevé servi en ce moment : le cache du moteur ne garde rien d'un relevé précédent.
        Le repos des disques en fait partie : son début ou sa fin rend caduc un échec retenu (un
        relevé trop ancien hors repos est servi au repos, et inversement). Avant le premier
        relevé, ses premières constantes aussi : l'échec « rien reçu » ne vaut plus quand le
        premier relevé est en route."""
        got = self._latest()
        if got is None:
            return ("first", 0, False) if self._first_reading() else None
        resting = self._resting is not None and self._resting() is not None
        return (got[1].boot, got[1].seq, resting)

    def _first_reading(self) -> bool:
        """Aucun relevé encore, mais des constantes récentes : le releveur lance son premier relevé
        dès qu'il démarre, et il arrive une minute environ après les premières constantes. Un
        relevé refusé n'arrivera pas ; un NAS muet non plus."""
        if self._seen is None or self._mute_s is None:
            return False
        last = self._seen()
        if last is None or self._clock() - last > self._mute_s:
            return False
        refused = self._refused() if self._refused is not None else None
        return refused is None or refused[0] != "survey"

    def _index(self, survey: Survey) -> dict[str, list[Read]]:
        if self._indexed is None or self._indexed[0] is not survey:
            index: dict[str, list[Read]] = {}
            for r in survey.reads:
                index.setdefault(call_key(r.api, r.method, r.params, r.since), []).append(r)
            self._indexed = (survey, index)
        return self._indexed[1]

    async def call(
        self,
        api: str,
        method: str,
        *,
        max_version: int,
        min_version: int = 1,
        params: Mapping[str, Any] | None = None,
        since: Mapping[str, int] | None = None,
    ) -> dict[str, Any]:
        got = self._latest()
        if got is None:
            if self._first_reading():
                raise DsmFirstReading("The first full reading of this NAS is on its way")
            if self._seen is not None and self._seen() is None:
                raise DsmNeverLinked("This NAS was added, its text has never run")
            raise DsmUnreachable("No deposit from this NAS yet")
        received_at, survey = got
        age = self._clock() - received_at
        limit = self._max_age_s
        if self._resting is not None and self._resting() is not None:
            limit = max(limit, REST_MAX_AGE_S)
        if age > limit:
            raise DsmUnreachable(f"No deposit from this NAS for {int(age // 60)} minutes")
        if self._seen is not None and self._mute_s is not None:
            last = self._seen()
            if last is None or self._clock() - last > self._mute_s:
                raise DsmUnreachable(
                    "This NAS's releveur is silent",
                    since=None if last is None else datetime.fromtimestamp(last, UTC),
                )
        for read in self._index(survey).get(call_key(api, method, params, since), ()):
            if read.version == 0:
                raise DsmUnsupported(api)
            if not min_version <= read.version <= max_version:
                continue
            if read.ok:
                # Le catalogue lit des objets : une liste nue (les prises réseau) s'y range.
                data = {"items": read.data} if isinstance(read.data, list) else read.data
                answer = Answer(data if isinstance(data, dict) else {})
                answer.read_at = datetime.fromtimestamp(received_at, UTC)
                return answer
            if read.data == -1:
                raise DsmNoAnswer(f"No answer from DSM on the NAS ({api})")
            raise DsmError(int(read.data), api)
        if f"{api}.{method}" in self._transient:
            raise DsmNotKept(api)
        raise DsmUnsupported(api)


class HubHasNoDsm:
    """Le DSM de la racine d'un hub : il n'y en a pas (plan 2026-12-08-bloc-1). Chaque NAS,
    celui qui porte le hub compris, se lit par son releveur, sous /nas/<id>/."""

    async def call(
        self,
        api: str,
        method: str,
        *,
        max_version: int,
        min_version: int = 1,
        params: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]:
        raise DsmUnreachable("This hub reads no DSM: each NAS is linked by its releveur")
