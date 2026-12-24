"""La relève des boîtes du relais, côté moteur (conception 2026-12-13-depot-par-le-relais).

Toutes les trente secondes, quand des NAS du hub déposent par le relais : les enveloppes de ses
boîtes, ouvertes avec sa clé de chiffrement, passent par la même porte que les dépôts directs
(`DepositGate`) ; chaque enveloppe est accusée, lue ou non ; la réponse (ordres, mise à jour,
refus) repart scellée pour le NAS et signée par la clé `M`. Le relais ne lit rien.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from nas_agent.deposit.server import DepositGate
from nas_agent.deposit.store import DepositStore
from nas_agent.licence import Licence, LicenceError
from nas_agent.relaydrop import Unreadable, drop_key_record, open_deposit, seal_answer

log = logging.getLogger("nas_agent.relaydrop")

_SECRET = re.compile(r"^[0-9a-f]{64}$")
_TOKEN = re.compile(r"^[A-Za-z0-9_-]{32,64}$")
_BOX = re.compile(r"^[0-9a-f]{32}$")
_KEY = re.compile(r"^[A-Za-z0-9_-]{43}$")
_KEY_Q = re.compile(r"^[A-Za-z0-9_-]{22}$")
KINDS = ("survey", "vitals")
# Un NAS dépose toutes les deux minutes au plus : relever plus souvent ne montre rien plus tôt, et
# chaque relève, même vide, compte dans le forfait du relais (15 secondes jusqu'au 2026-12-24).
# Pas plus rare non plus : un dépôt perdu en route ferait dire le NAS muet (cinq minutes).
PULL_EVERY_S = 30.0


@dataclass(frozen=True)
class Opened:
    """Une enveloppe ouverte : sa boîte, le NAS reconnu (ou None et le refus), et son âge."""

    box: str
    kind: str
    nas: str
    secret: str
    q: str
    body: bytes
    member: str | None
    status: int
    age: float


class RelayDrop:
    def __init__(
        self,
        data_dir: Path,
        licence: Licence,
        store: DepositStore,
        gate: DepositGate,
        *,
        interval: float = PULL_EVERY_S,
    ):
        self.data_dir = data_dir
        self.licence = licence
        self.store = store
        self.gate = gate
        self.interval = interval
        self.published = False

    async def publish_key(self) -> None:
        """La clé de chiffrement du moteur, signée par sa clé `M`, déposée au relais ; avec les
        programmes que le hub sert (le libre et celui des actions en vigueur), que le chargeur
        d'un NAS relié par le relais y prend et vérifie par leur empreinte."""
        from nas_agent.releveur.text import program, program_fingerprint

        await self.licence.drop_publish(drop_key_record(self.data_dir))
        await self.licence.drop_program(program_fingerprint(), program())
        current = self.licence.current_program()
        body = self.licence.program(current["r"]) if current is not None else None
        if current is not None and body is not None:
            await self.licence.drop_program(current["r"], body)
        self.published = True

    def _open(self, e: dict[str, Any]) -> Opened | None:
        """Une enveloppe ouverte et son NAS reconnu, ou refusé ; None : illisible, sans suite."""
        box, kind, envelope = e.get("box"), e.get("k"), e.get("e")
        if not isinstance(box, str) or not _BOX.match(box) or kind not in KINDS:
            return None
        if not isinstance(envelope, str):
            return None
        try:
            head, body = open_deposit(self.data_dir, box, envelope)
        except Unreadable:
            log.warning("Relay envelope does not open: refused")
            return None
        secret, token, nas = head.get("a"), head.get("e") or None, head.get("n")
        # Le numéro du dépôt, rendu dans la réponse : le NAS n'en accepte qu'une par dépôt récent.
        q = head.get("q")
        if not isinstance(q, str) or not _KEY_Q.match(q):
            return None
        if head.get("k") != kind or not isinstance(secret, str) or not _SECRET.match(secret):
            return None
        if token is not None and (not isinstance(token, str) or not _TOKEN.match(token)):
            return None
        if not isinstance(nas, str) or not _KEY.match(nas):
            return None
        member, status = self.store.authenticate(secret, token)
        if member is not None and self.store.box_of(member) != box:
            # Le secret d'un NAS déposé dans la boîte d'un autre : refusé, sans réponse.
            log.warning("Relay envelope in another NAS's box: member=%s refused", member)
            return None
        return Opened(box, kind, nas, secret, q, body, member, status, float(e.get("age") or 0))

    def _handle(self, o: Opened, last: bool) -> tuple[bool, dict[str, str] | None]:
        """Un dépôt ouvert : gardé ou non, et la réponse scellée à laisser dans sa boîte. `last` :
        aucun autre dépôt de ce NAS ne le suit dans cette relève."""
        answer: dict[str, Any] | None = None
        # Reconnu à l'ouverture, revérifié ici : entre les deux, le hub a pu retirer ce NAS du
        # parc, ou la même relève lui donner un secret neuf (NAS réinstallé), et ses anciens
        # dépôts ne valent plus (revue de sécurité automatique du 2026-12-24).
        member, status = (
            self.store.authenticate(o.secret, None) if o.member is not None else (None, o.status)
        )
        if member is not None and (member != o.member or self.store.box_of(member) != o.box):
            return False, None
        if member is not None:
            # Un dépôt qui a attendu garde l'heure de sa réception : après une absence du hub, la
            # file se lit dans l'ordre et finit sur l'état du moment (essai du 2026-12-24).
            received = self.gate.clock() - o.age if o.age else None
            busy = (member, o.kind) in self.gate.busy
            if busy or self.store.ready(member, o.kind, received) != 204:
                status = 429
            else:
                status, answer = self.gate.process(
                    member, o.kind, o.body, received=received, last=last
                )
        if answer is None and status // 100 != 2 and last:
            answer = {"c": status}
        if answer is None:
            return status // 100 == 2, None
        body = json.dumps({**answer, "q": o.q}).encode()
        return status // 100 == 2, seal_answer(self.data_dir, o.box, o.nas, body)

    async def pull_once(self) -> int:
        """Une relève : le nombre de dépôts reçus. Chaque enveloppe est accusée."""
        if not self.published:
            await self.publish_key()
        envelopes = await self.licence.drop_list()
        ids: list[int] = []
        opened: list[Opened] = []
        received = 0
        try:
            for e in envelopes[:100]:
                # Chaque enveloppe à part, et accusée quoi qu'il arrive : une enveloppe piégée
                # (fabriquée par qui connaît une boîte et la clé publique du moteur) ne bloque
                # pas la relève (revue de sécurité automatique du 2026-12-13).
                if isinstance(e.get("id"), int):
                    ids.append(e["id"])
                try:
                    got = self._open(e)
                except Exception:
                    log.warning("Relay envelope refused: it could not be handled")
                    continue
                if got is not None:
                    opened.append(got)
            # Le dernier dépôt de chaque NAS reconnu porte la réponse : une enveloppe fabriquée
            # n'est d'aucun NAS, elle ne la prend à personne.
            last = {o.member: i for i, o in enumerate(opened) if o.member is not None}
            for i, o in enumerate(opened):
                try:
                    done, sealed = self._handle(o, o.member is None or last[o.member] == i)
                except Exception:
                    log.warning("Relay envelope refused: it could not be handled")
                    continue
                received += done
                if sealed is not None:
                    try:
                        await self.licence.drop_answer(o.box, sealed)
                    except LicenceError:
                        log.warning("Relay answer not delivered: box closed or relay unavailable")
                # Un long arriéré ne retient pas le reste du hub.
                await asyncio.sleep(0)
        finally:
            if ids:
                await self.licence.drop_ack(ids)
        return received

    async def run(self) -> None:
        while True:
            try:
                if self.store.has_boxes():
                    await self.pull_once()
            except LicenceError as err:
                log.warning("Relay pull failed: %s", err)
                self.published = False
            except Exception:
                log.exception("Relay pull failed")
                self.published = False
            await asyncio.sleep(self.interval)
