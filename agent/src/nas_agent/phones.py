"""Les téléphones du hub entier : un QR code, tous les NAS.

La console ouvre un code au nom d'un des NAS ; quand un téléphone le lit, ce NAS l'accepte et les
autres l'adoptent (`relay/service.py`). Un NAS ajouté plus tard l'adopte aussi. Un téléphone retiré
l'est partout : des NAS qui tournent, de ceux à l'arrêt quand ils reviennent, et du compte où un
code l'avait fait entrer. Ce module ne chiffre rien : sans le module du relais, il répond que les
téléphones ne sont pas là.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from collections.abc import Callable
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

from fastapi import FastAPI, Request

from nas_agent import relay as relay_module
from nas_agent.config import ConfigError
from nas_agent.engine import OpError
from nas_agent.licence import LicenceError
from nas_agent.setup import write_private

if TYPE_CHECKING:
    from nas_agent.fleet import Fleet
    from nas_agent.licence import Licence
    from nas_agent.relay.service import RelayService
    from nas_agent.relay.store import Device
    from nas_agent.tokens import Principal

log = logging.getLogger(__name__)

_DEVICE = re.compile(r"^[0-9a-f]{32}$")

PHONES_FILE = "phones.json"
REMOVED_KEPT = 100
SETTLE_S = 60
TICKET_GRACE_S = 60
# Le retrait est déjà fait sur les NAS : la console n'attend pas davantage le relais.
RELAY_WAIT_S = 5


def relays(fleet: Fleet) -> dict[str, RelayService]:
    """Le service des téléphones de chaque NAS du hub qui tourne, par identifiant."""
    return {i: rt.relay for i, rt in fleet.runtimes().items() if rt.relay is not None}


def ringing(fleet: Fleet) -> dict[str, bool | None]:
    """Chaque téléphone du hub : sonne-t-il pour un NAS au moins ? None : le relais ne l'a pas
    encore dit (hub qui démarre, relais d'avant)."""
    said: dict[str, list[bool | None]] = {}
    for service in relays(fleet).values():
        for device in service.devices():
            said.setdefault(device.id, []).append(service.rings(device.id))
    return {i: True if True in s else None if None in s else False for i, s in said.items()}


class HubPhones:
    """Ce que le hub garde de ses téléphones, sur le disque : ceux qu'il a retirés et quand
    (`removed`), pour un NAS à l'arrêt qui les aurait encore ; ceux qu'il a (`known`), pour ne pas
    oublier ceux d'un NAS à l'arrêt. Et il tient le relais au courant : un téléphone entré dans le
    compte par un code du hub, et que le hub n'a pas ou plus, en sort."""

    def __init__(self, fleet: Fleet):
        self.fleet = fleet
        self.path = fleet.root / PHONES_FILE
        self.clock: Callable[[], float] = time.monotonic
        self.removed: dict[str, str] = {}
        self.known: set[str] = set()
        self._read()
        self._said: tuple[str, int, frozenset[str], frozenset[str]] | None = None
        # Un billet donné avant un redémarrage vaut peut-être encore : le premier tour le ferme.
        self._ticket = True
        self._closed_at: float | None = None
        # Un billet ne se demande pas pendant que le relais en ferme un : il partirait avec.
        self._relay_lock = asyncio.Lock()

    def _read(self) -> None:
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
            self.removed = {
                str(i): datetime.fromisoformat(at).isoformat() for i, at in raw["removed"].items()
            }
            self.known = {str(i) for i in raw["known"]}
        except FileNotFoundError:
            pass
        except (OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
            log.warning("Phones: %s is unreadable (%s).", self.path.name, exc)

    def _write(self) -> None:
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        said = {"removed": self.removed, "known": sorted(self.known)}
        write_private(self.path, json.dumps(said) + "\n")

    def note_removed(self, device_id: str) -> None:
        self.removed.pop(device_id, None)
        self.removed[device_id] = datetime.now(UTC).isoformat()
        while len(self.removed) > REMOVED_KEPT:
            self.removed.pop(next(iter(self.removed)))
        self._write()

    def _outdated(self, device: Device) -> bool:
        """Appairé avant son retrait du hub, donc plus le bienvenu."""
        at = self.removed.get(device.id)
        return at is not None and device.paired_at <= datetime.fromisoformat(at)

    def starting(self, service: RelayService) -> None:
        """Un NAS démarre : les téléphones retirés pendant son arrêt n'y lisent plus rien."""
        self._forget_returned()
        for device in service.devices():
            if self._outdated(device):
                service.revoke(device.id, channel="internal")

    def _forget_returned(self) -> None:
        """Revenu par un code du hub entier, un téléphone est de nouveau chez lui partout ; par
        celui d'un seul NAS, chez ce NAS seulement."""
        back = {
            device.id
            for service in relays(self.fleet).values()
            for device in service.hub_phones()
            if device.id in self.removed and not self._outdated(device)
        }
        if back:
            self.removed = {i: at for i, at in self.removed.items() if i not in back}
            self._write()

    def _phones(self) -> set[str]:
        services = relays(self.fleet)
        phones = {device.id for service in services.values() for device in service.devices()}
        if len(services) < len(self.fleet.members):
            phones |= self.known - set(self.removed)
        if phones != self.known:
            self.known = set(phones)
            self._write()
        return phones

    async def ticket(self, licence: Licence) -> str:
        async with self._relay_lock:
            self._ticket, self._closed_at = True, None
            return await licence.phone_ticket()

    def _ticket_over(self) -> bool:
        """Le code qui portait le billet est refermé depuis une minute. Avant : le téléphone
        présente peut-être son billet pendant que le NAS l'accepte."""
        if not self._ticket:
            return False
        if any(s.hub_pairing() is not None for s in relays(self.fleet).values()):
            self._closed_at = None
            return False
        if self._closed_at is None:
            self._closed_at = self.clock()
        return self.clock() - self._closed_at >= TICKET_GRACE_S

    async def settle(self) -> None:
        """Dit au relais ce qui a changé, et tout une fois par jour ou sous une licence neuve. Une
        panne se rattrape au tour suivant."""
        if self.fleet.licence is None or not relay_module.available():
            return
        async with self._relay_lock:
            await self._tell(self.fleet.licence)

    async def _tell(self, licence: Licence) -> None:
        serial = licence.serial()
        if serial is None:
            return
        self._forget_returned()
        phones, removed = frozenset(self._phones()), frozenset(self.removed)
        closed = self._ticket_over()
        said = (serial, int(self.clock() // 86400), phones, removed)
        if said == self._said and not closed:
            return
        try:
            again = await licence.tell_phones(sorted(phones), sorted(removed), closed=closed)
        except LicenceError as err:
            log.warning("Phones: the relay could not be told yet (%s).", err.code)
            return
        self._said = None if again else said
        if closed:
            self._ticket = False

    async def run(self) -> None:
        while True:
            await asyncio.sleep(SETTLE_S)
            try:
                await self.settle()
            except Exception:
                log.exception("Phones: settling failed")


async def _ticket(fleet: Fleet, carrier: RelayService) -> str | None:
    """Le billet du compte, ou rien : sans licence, avec un autre relais que le sien, ou si le
    relais n'en donne pas, le téléphone se connectera par courriel."""
    licence, url = fleet.licence, carrier.settings.relay.url
    if licence is None or url is None or url.rstrip("/") != licence.url or not carrier.joined():
        return None
    if not licence.status()["active"]:
        return None
    try:
        return await fleet.phones.ticket(licence)
    except LicenceError as err:
        log.warning("Phones: no sign-in ticket for this code (%s).", err.code)
        return None


async def open_code(fleet: Fleet) -> dict[str, Any]:
    if not relay_module.available():
        raise OpError("unsupported", 501, "This engine has no relay module.")
    services = list(relays(fleet).values())
    if not services:
        raise OpError("no_nas", 409, "Link a NAS to this hub first.")
    # Un NAS déjà inscrit au relais répond de partout ; à défaut, le premier, en direct.
    carrier = next((s for s in services if s.joined()), services[0])
    ticket = await _ticket(fleet, carrier)
    try:
        offer = carrier.open_pairing(hub=True, ticket=ticket)
    except ConfigError as exc:
        raise OpError("not_configured", 409, str(exc)) from None
    # Un seul code du hub à la fois, quel que soit le NAS qui portait le précédent.
    for other in services:
        if other is not carrier:
            other.close_hub_pairing()
    return {
        "uri": offer.uri,
        "modules": offer.modules,
        "expires_at": offer.expires_at.isoformat(timespec="seconds"),
        "nas": len(services),
        "account": ticket is not None,
    }


def listing(fleet: Fleet) -> dict[str, Any]:
    """Les téléphones de tous les NAS, chacun une fois, avec les NAS qu'il lit."""
    if not relay_module.available():
        return {"available": False, "nas": 0, "pairing": None, "phones": []}
    services = relays(fleet)
    phones: dict[str, dict[str, Any]] = {}
    rings = ringing(fleet)
    for member_id, service in services.items():
        for device in service.devices():
            seen = phones.setdefault(
                device.id,
                {
                    "id": device.id,
                    "name": device.name,
                    "paired_at": device.paired_at,
                    "last_read_at": None,
                    "rings": rings.get(device.id),
                    "nas": [],
                },
            )
            seen["nas"].append(member_id)
            seen["paired_at"] = min(seen["paired_at"], device.paired_at)
            if device.last_read_at is not None:
                last = seen["last_read_at"]
                seen["last_read_at"] = max(last or device.last_read_at, device.last_read_at)
    expires = [e for s in services.values() if (e := s.hub_pairing()) is not None]
    return {
        "available": True,
        "nas": len(services),
        "pairing": max(expires).isoformat(timespec="seconds") if expires else None,
        "phones": sorted(phones.values(), key=lambda p: (p["paired_at"], p["id"])),
    }


async def remove(fleet: Fleet, device_id: str) -> int:
    if not _DEVICE.match(device_id):
        raise OpError("not_found", 404, "No such phone.")
    # Tous, sans s'arrêter au premier : `any` laisserait les autres NAS chiffrer pour lui. Le
    # dernier le note (`HubPhones.note_removed`), pour les NAS à l'arrêt et pour le compte.
    removed = sum([s.revoke(device_id, channel="rest") for s in relays(fleet).values()])
    if not removed:
        raise OpError("not_found", 404, "No such phone.")
    try:
        await asyncio.wait_for(fleet.phones.settle(), RELAY_WAIT_S)
    except TimeoutError:
        log.warning("Phones: the relay is slow; it will be told within a minute.")
    return removed


def add_phone_routes(
    app: FastAPI, fleet: Fleet, console: Callable[[Request, str], tuple[Principal, str]]
) -> None:
    """L'API des téléphones du hub : la console seule."""

    def record(op: str, principal: Principal, ip: str, params: dict[str, Any]) -> None:
        fleet.audit.record(
            channel="rest",
            op=op,
            token_id=principal.token_id,
            client_ip=ip,
            outcome="ok",
            params=params,
        )

    @app.get("/v1/fleet/phones", include_in_schema=False)
    async def list_phones(request: Request) -> dict[str, Any]:
        console(request, "agent.fleet.phones")
        return listing(fleet)

    @app.post("/v1/fleet/phones/pair", include_in_schema=False)
    async def pair_phone(request: Request) -> dict[str, Any]:
        principal, ip = console(request, "agent.fleet.phones_pair")
        offer = await open_code(fleet)
        params = {"nas": offer["nas"], "account": offer["account"]}
        record("agent.fleet.phones_pair", principal, ip, params)
        return offer

    @app.delete("/v1/fleet/phones/{device_id}", include_in_schema=False)
    async def remove_phone(request: Request, device_id: str) -> dict[str, Any]:
        principal, ip = console(request, "agent.fleet.phones_remove")
        removed = await remove(fleet, device_id)
        params = {"device": device_id[:8], "nas": removed}
        record("agent.fleet.phones_remove", principal, ip, params)
        return {"removed": removed}
