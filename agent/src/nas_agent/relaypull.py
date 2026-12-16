"""La relève des boîtes du relais, côté moteur (conception 2026-12-13-depot-par-le-relais).

Toutes les quinze secondes, quand des NAS du hub déposent par le relais : les enveloppes de ses
boîtes, ouvertes avec sa clé de chiffrement, passent par la même porte que les dépôts directs
(`DepositGate`) ; chaque enveloppe est accusée, lue ou non ; la réponse (ordres, mise à jour,
refus) repart scellée pour le NAS et signée par la clé `M`. Le relais ne lit rien.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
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


class RelayDrop:
    def __init__(
        self,
        data_dir: Path,
        licence: Licence,
        store: DepositStore,
        gate: DepositGate,
        *,
        interval: float = 15.0,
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

    def _open(self, e: dict[str, Any]) -> tuple[bool, str | None, dict[str, str] | None]:
        """Une enveloppe : déposée ou non, et la réponse scellée à laisser dans sa boîte."""
        box, kind, envelope = e.get("box"), e.get("k"), e.get("e")
        if not isinstance(box, str) or not _BOX.match(box) or kind not in KINDS:
            return False, None, None
        if not isinstance(envelope, str):
            return False, None, None
        try:
            head, body = open_deposit(self.data_dir, box, envelope)
        except Unreadable:
            log.warning("Relay envelope does not open: refused")
            return False, None, None
        secret, token, nas = head.get("a"), head.get("e") or None, head.get("n")
        # Le numéro du dépôt, rendu dans la réponse : le NAS n'en accepte qu'une par dépôt récent.
        q = head.get("q")
        if not isinstance(q, str) or not _KEY_Q.match(q):
            return False, None, None
        if head.get("k") != kind or not isinstance(secret, str) or not _SECRET.match(secret):
            return False, None, None
        if token is not None and (not isinstance(token, str) or not _TOKEN.match(token)):
            return False, None, None
        if not isinstance(nas, str) or not _KEY.match(nas):
            return False, None, None
        member, status = self.store.authenticate(secret, token)
        if member is None:
            answer: dict[str, Any] | None = {"c": status, "q": q}
        elif self.store.box_of(member) != box:
            # Le secret d'un NAS déposé dans la boîte d'un autre : refusé, sans réponse.
            log.warning("Relay envelope in another NAS's box: member=%s refused", member)
            return False, None, None
        elif self.store.ready(member, kind) != 204 or (member, kind) in self.gate.busy:
            answer = {"c": 429, "q": q}
        else:
            status, answer = self.gate.process(member, kind, body)
            if answer is None and status // 100 != 2:
                answer = {"c": status}
            if answer is not None:
                answer = {**answer, "q": q}
            if status // 100 == 2:
                sealed = (
                    seal_answer(self.data_dir, box, nas, json.dumps(answer).encode())
                    if answer is not None
                    else None
                )
                return True, box, sealed
        return False, box, seal_answer(self.data_dir, box, nas, json.dumps(answer).encode())

    async def pull_once(self) -> int:
        """Une relève : le nombre de dépôts reçus. Chaque enveloppe est accusée."""
        if not self.published:
            await self.publish_key()
        envelopes = await self.licence.drop_list()
        ids: list[int] = []
        received = 0
        try:
            for e in envelopes[:100]:
                # Chaque enveloppe à part, et accusée quoi qu'il arrive : une enveloppe piégée
                # (fabriquée par qui connaît une boîte et la clé publique du moteur) ne bloque
                # pas la relève (revue de sécurité automatique du 2026-12-13).
                if isinstance(e.get("id"), int):
                    ids.append(e["id"])
                try:
                    done, box, sealed = self._open(e)
                except Exception:
                    log.warning("Relay envelope refused: it could not be handled")
                    continue
                received += done
                if box is not None and sealed is not None:
                    try:
                        await self.licence.drop_answer(box, sealed)
                    except LicenceError:
                        log.warning("Relay answer not delivered: box closed or relay unavailable")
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
