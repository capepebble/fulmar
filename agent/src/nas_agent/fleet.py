"""Les NAS du hub (conception 2026-11-26-parc-du-moteur, puis bloc 1 du 2026-12-08).

Chaque NAS se relie par le releveur : une tâche de démarrage collée dans son DSM, qui dépose ses
relevés au hub ; le hub ne se connecte à aucun DSM et ne garde aucun mot de passe. Chaque NAS est
un agent complet dans le même processus : son dossier `data/nas/<id>/` (jetons et journal,
historique, clés du relais), son relevé, ses alertes, son serveur MCP ; il est servi sous
`/nas/<id>/`, et lit le dernier relevé déposé. La racine du hub ne sert que le parc.

La console lit la liste des NAS ajoutés (`fleet.json`) et leurs jetons (`nas/<id>`) dans le
volume qu'elle partage avec l'agent, sans l'appeler.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import secrets
import shutil
from collections.abc import Callable
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING, Any

from fastapi import FastAPI, Request
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field, field_validator
from starlette.routing import BaseRoute, Match, Mount, NoMatchFound, get_route_path
from starlette.types import Receive, Scope, Send

from nas_agent.audit import AuditLog
from nas_agent.auth import Authenticator, client_ip
from nas_agent.config import NotifySettings, Settings
from nas_agent.deposit.caller import DepositCaller
from nas_agent.deposit.store import DepositStore
from nas_agent.engine import OpError
from nas_agent.history import HistoryStore
from nas_agent.setup import MEMBER_SCOPES, ensure_console_token, write_private
from nas_agent.tokens import Principal

if TYPE_CHECKING:
    from nas_agent.app_factory import Runtime

log = logging.getLogger("nas_agent.fleet")

FLEET_DIR = "nas"
MANIFEST = "fleet.json"
_ID = re.compile(r"^[0-9a-f]{8}$")
_PREFIX = re.compile(rf"^/{FLEET_DIR}/([0-9a-f]{{8}})(?:/|$)")


@dataclass(frozen=True)
class Member:
    """Un NAS du hub, relié par le texte collé dans DSM, sous le nom et le lieu donnés à l'ajout."""

    id: str
    added_at: str
    name: str
    place: str = ""

    def public(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "kind": "releveur",
            "name": self.name,
            "place": self.place,
            "added_at": self.added_at,
        }


_NAME = re.compile(r"^[^\x00-\x1f\x7f]*$")


class ReleveurBody(BaseModel):
    """« Ajouter un NAS » : son nom et son lieu pour la console, et l'adresse de dépôt telle que
    le NAS doit la joindre (`hôte:port`, celle de la console et le port du dépôt)."""

    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=64)
    place: str = Field(default="", max_length=64)
    deposit: str = Field(min_length=3, max_length=260)

    @field_validator("name", "place")
    @classmethod
    def _plain(cls, value: str) -> str:
        value = value.strip()
        if not _NAME.match(value):
            raise ValueError("no control characters")
        return value

    @field_validator("deposit")
    @classmethod
    def _address(cls, value: str) -> str:
        from nas_agent.releveur.text import valid_deposit_address

        if not valid_deposit_address(value):
            raise ValueError("host:port, as the NAS reaches it")
        return value


def current_text_fingerprint() -> str:
    from nas_agent.releveur.text import current_text_fingerprint as fingerprint

    return fingerprint()


def _hub_notify(hub: Settings) -> NotifySettings:
    """Les alertes du hub, secrets ancrés dans le dossier du hub : un chemin relatif
    (« secrets/ntfy-token ») se lit depuis `data_dir`, qui change pour un NAS ajouté."""

    def anchor(path: Path | None) -> Path | None:
        return path if path is None or path.is_absolute() else hub.data_dir / path

    n = hub.notify
    ntfy, email, hook = n.ntfy, n.email, n.webhook
    return NotifySettings(
        ntfy=replace(ntfy, token_file=anchor(ntfy.token_file)) if ntfy else None,
        email=replace(email, password_file=anchor(email.password_file)) if email else None,
        webhook=replace(hook, secret_file=anchor(hook.secret_file)) if hook else None,
    )


def member_settings(hub: Settings, directory: Path, member_id: str) -> Settings:
    """Les réglages du hub, sauf le dossier ; pas de jeton de projet, pas de parc, et pas de
    hub : ceux-là restent à la racine. Les alertes sont celles du hub, avec ses secrets."""
    return replace(
        hub,
        hub=False,
        data_dir=directory,
        console_token_file=None,
        notify=_hub_notify(hub),
        relay=replace(
            hub.relay,
            direct_urls=[f"{u.rstrip('/')}/{FLEET_DIR}/{member_id}" for u in hub.direct_urls],
        ),
    )


# Les réglages d'un NAS ajouté, et le DSM qu'il lit quand ce n'est pas le sien (releveur).
BuildRuntime = Callable[..., "Runtime"]


class Fleet:
    """Les NAS ajoutés au hub : lus au démarrage, ajoutés et retirés sans redémarrer l'agent."""

    def __init__(
        self,
        hub: Settings,
        audit: AuditLog,
        build: BuildRuntime,
        deposits: DepositStore | None = None,
    ):
        if hub.console_token_file is None:
            raise ValueError("The fleet lives in the engine's project only.")
        self.hub = hub
        self.audit = audit
        self.build = build
        # Les relevés des NAS reliés par le releveur (hub sans mot de passe).
        self.deposits = deposits
        self.root = hub.data_dir / FLEET_DIR
        self.shared = hub.console_token_file.parent
        self.members: dict[str, Member] = {}
        self._runtimes: dict[str, Runtime] = {}
        self._mounts: dict[str, Mount] = {}
        self._tasks: dict[str, tuple[asyncio.Task[None], asyncio.Event]] = {}
        self._lock = asyncio.Lock()

    # Le disque

    def _dir(self, member_id: str) -> Path:
        return self.root / member_id

    def token_path(self, member_id: str) -> Path:
        return self.shared / FLEET_DIR / member_id

    def load(self) -> None:
        """Les NAS du hub, lus sur le disque. Un dossier incomplet, ou celui d'un NAS ajouté par
        mot de passe avant le bloc 1, est écarté et noté, jamais effacé (son historique reste) ;
        le mot de passe qu'il gardait, lui, a déjà été effacé (`forget_dsm_passwords`)."""
        if not self.root.is_dir():
            return
        for directory in sorted(self.root.iterdir()):
            if not directory.is_dir() or not _ID.match(directory.name):
                continue
            try:
                raw = json.loads((directory / "nas.json").read_text())
                if raw.get("kind") != "releveur":
                    raise ValueError("linked by a password: add it again with the releveur")
                member = Member(
                    id=directory.name,
                    added_at=str(raw["added_at"]),
                    name=str(raw["name"]),
                    place=str(raw.get("place", "")),
                )
            except (OSError, ValueError, KeyError, TypeError) as exc:
                log.warning("Fleet: %s skipped (%s).", directory.name, exc)
                continue
            self.members[member.id] = member

    def write_manifest(self) -> None:
        """`fleet.json` pour la console, et plus aucun jeton d'un NAS retiré. Un hub sans DSM le
        dit (`hub`) : sa racine n'est pas un NAS, la console ne la liste pas."""
        listed = sorted(self.members.values(), key=lambda m: (m.added_at, m.id))
        manifest = {"hub": True} if self.hub.hub else {}
        manifest["nas"] = [m.public() for m in listed]
        text = json.dumps(manifest, indent=2) + "\n"
        write_private(self.shared / MANIFEST, text)
        tokens = self.shared / FLEET_DIR
        if tokens.is_dir():
            for path in tokens.iterdir():
                if path.name not in self.members:
                    path.unlink(missing_ok=True)

    # La marche

    async def start(self) -> None:
        """Au démarrage du hub : chaque NAS ajouté démarre ; un NAS qui échoue reste dans la
        liste (la console le dit injoignable) sans empêcher les autres."""
        for member in list(self.members.values()):
            try:
                await self._start(member)
            except Exception as exc:
                log.error("Fleet: %s did not start (%s).", member.id, type(exc).__name__)
        self.write_manifest()

    async def stop(self) -> None:
        for member_id in list(self._tasks):
            await self._stop(member_id)

    def running(self, member_id: str) -> bool:
        return member_id in self._runtimes

    def _caller(self, member_id: str) -> DepositCaller | None:
        """Le DSM d'un NAS relié par le releveur : son dernier relevé déposé."""
        store = self.deposits
        if store is None:
            return None
        return DepositCaller(
            lambda: store.latest_survey(member_id),
            seen=lambda: store.seen(member_id),
            mute_s=self.hub.audit.unreachable_minutes * 60,
            text=lambda: store.text_of(member_id),
            resting=lambda: store.rest_since(member_id),
        )

    def history_for(self, member_id: str) -> HistoryStore | None:
        """L'historique d'un NAS, où vont les constantes que dépose son releveur."""
        runtime = self._runtimes.get(member_id)
        return runtime.history if runtime is not None else None

    async def _start(self, member: Member) -> None:
        settings = member_settings(self.hub, self._dir(member.id), member.id)
        caller = self._caller(member.id)
        if caller is None:
            raise RuntimeError("This engine has no deposit address")
        runtime = self.build(settings, caller)
        try:
            ensure_console_token(
                runtime.tokens,
                self.token_path(member.id),
                self.hub.console_cidrs,
                MEMBER_SCOPES,
            )
        except BaseException:
            runtime.close()
            raise
        # Chaque NAS vit dans sa propre tâche : son serveur MCP tient des portées d'annulation
        # (anyio) qui doivent s'ouvrir et se fermer dans la même tâche, alors qu'un ajout naît
        # dans la tâche d'une requête et l'arrêt dans celle du hub.
        ready: asyncio.Future[None] = asyncio.get_running_loop().create_future()
        stop = asyncio.Event()
        task = asyncio.create_task(_serve(runtime, ready, stop), name=f"fleet-{member.id}")
        await ready
        self._runtimes[member.id] = runtime
        self._tasks[member.id] = (task, stop)
        self._mounts[member.id] = Mount(f"/{FLEET_DIR}/{member.id}", app=runtime.app)

    async def _stop(self, member_id: str) -> None:
        self._mounts.pop(member_id, None)
        self._runtimes.pop(member_id, None)
        entry = self._tasks.pop(member_id, None)
        if entry is None:
            return
        task, stop = entry
        stop.set()
        try:
            await task
        except Exception as exc:
            log.error("Fleet: %s did not stop cleanly (%s).", member_id, type(exc).__name__)

    def mount_for(self, member_id: str) -> Mount | None:
        return self._mounts.get(member_id)

    def runtimes(self) -> dict[str, Runtime]:
        """Les NAS du hub qui tournent, par identifiant."""
        return dict(self._runtimes)

    # Ajouter, retirer

    def _new_id(self) -> str:
        while True:
            member_id = secrets.token_hex(4)
            if member_id not in self.members and not self._dir(member_id).exists():
                return member_id

    async def add_releveur(
        self, body: ReleveurBody, principal: Principal, ip: str
    ) -> tuple[Member, str, datetime]:
        """Un NAS de plus, relié par le releveur : son jeton à usage unique, le texte à coller dans
        DSM, et l'heure où ce jeton cesse de valoir. Le NAS est servi aussitôt, injoignable
        jusqu'à son premier dépôt."""
        from nas_agent.deposit.cert import pin_of
        from nas_agent.deposit.store import TOKEN_TTL_S
        from nas_agent.releveur.text import build_text

        store = self.deposits
        cert = self.hub.deposit_cert
        if store is None or cert is None or not cert.is_file():
            raise OpError(
                "deposit_certificate_missing",
                503,
                "The deposit address has no certificate yet: is the console running?",
            )
        async with self._lock:
            if len(self.members) >= self.hub.fleet_max:
                raise OpError("fleet_full", 409, "This hub follows as many NAS as it may.")
            member = Member(
                id=self._new_id(),
                added_at=datetime.now(UTC).isoformat(timespec="seconds"),
                name=body.name,
                place=body.place,
            )
            directory = self._dir(member.id)
            directory.mkdir(parents=True, mode=0o700)
            write_private(
                directory / "nas.json",
                json.dumps(member.public(), indent=2) + "\n",
            )
            token = store.issue(member.id)
            text = build_text(body.deposit, [pin_of(cert)], token)
            try:
                await self._start(member)
            except BaseException:
                store.revoke(member.id)
                shutil.rmtree(directory, ignore_errors=True)
                raise
            self.members[member.id] = member
            self.write_manifest()
        self.audit.record(
            channel="rest",
            op="agent.fleet.add",
            token_id=principal.token_id,
            client_ip=ip,
            outcome="ok",
            params={"id": member.id, "kind": "releveur"},
        )
        expires = datetime.now(UTC) + timedelta(seconds=TOKEN_TTL_S)
        return member, text, expires

    def deposit_state(self, member: Member) -> dict[str, Any] | None:
        """Où en est un NAS relié par le releveur : dernier dépôt, dernier refus, empreinte du
        texte qui tourne sur lui, et si c'est celle de la version de ce moteur."""
        store = self.deposits
        if store is None:
            return None
        seen = store.seen(member.id)
        refused = store.last_refusal(member.id)
        text = store.text_of(member.id)
        rest = store.rest_since(member.id)
        return {
            "last_at": datetime.fromtimestamp(seen, UTC).isoformat() if seen else None,
            "refused": {
                "kind": refused[0],
                "code": refused[1],
                "at": datetime.fromtimestamp(refused[2], UTC).isoformat(),
            }
            if refused
            else None,
            "text": text,
            "text_current": text == current_text_fingerprint() if text else None,
            # Disques au repos, relevé complet en attente de leur réveil (conception du
            # 2026-12-09) : depuis quand, ou None.
            "rest_since": datetime.fromtimestamp(rest, UTC).isoformat() if rest else None,
        }

    async def remove(self, member_id: str, principal: Principal, ip: str) -> None:
        """Arrête le NAS, puis efface tout ce que le hub en gardait. Un NAS relié par le
        releveur est révoqué : refusé, son releveur se tait ; la tâche se supprime dans DSM."""
        async with self._lock:
            member = self.members.get(member_id) if _ID.match(member_id) else None
            if member is None:
                raise OpError("not_found", 404, "This hub does not follow this NAS.")
            if self.deposits is not None:
                self.deposits.revoke(member_id)
            await self._stop(member_id)
            del self.members[member_id]
            shutil.rmtree(self._dir(member_id), ignore_errors=True)
            self.token_path(member_id).unlink(missing_ok=True)
            self.write_manifest()
        self.audit.record(
            channel="rest",
            op="agent.fleet.remove",
            token_id=principal.token_id,
            client_ip=ip,
            outcome="ok",
            params={"id": member_id, "kind": "releveur"},
        )


async def _serve(runtime: Runtime, ready: asyncio.Future[None], stop: asyncio.Event) -> None:
    """La vie d'un NAS ajouté : son application démarre, sert jusqu'à l'arrêt, puis ses bases
    se ferment. Un démarrage raté passe par `ready`."""
    try:
        async with runtime.app.router.lifespan_context(runtime.app):
            ready.set_result(None)
            await stop.wait()
    except asyncio.CancelledError:
        if not ready.done():
            ready.cancel()
        raise
    except Exception as exc:
        if ready.done():
            raise
        ready.set_exception(exc)
    finally:
        runtime.close()


class MemberRoute(BaseRoute):
    """`/nas/<id>/…` vers l'application du NAS ajouté ; le reste au NAS du hub."""

    def __init__(self, fleet: Fleet):
        self.fleet = fleet

    def matches(self, scope: Scope) -> tuple[Match, Scope]:
        if scope["type"] not in ("http", "websocket"):
            return Match.NONE, {}
        found = _PREFIX.match(get_route_path(scope))
        mount = self.fleet.mount_for(found.group(1)) if found else None
        if mount is None:
            return Match.NONE, {}
        return mount.matches(scope)

    async def handle(self, scope: Scope, receive: Receive, send: Send) -> None:
        await scope["endpoint"](scope, receive, send)

    def url_path_for(self, name: str, /, **path_params: Any) -> Any:
        raise NoMatchFound(name, path_params)


def add_fleet_routes(
    app: FastAPI, fleet: Fleet, authenticator: Authenticator, trusted: list[str]
) -> None:
    """L'API du parc, avec le droit `fleet:manage` (jeton de la console du projet)."""

    def manager(request: Request, op: str) -> tuple[Principal, str]:
        peer = request.client.host if request.client else None
        ip = client_ip(peer, request.headers, trusted)
        principal = authenticator.authenticate(request.headers.get("authorization"), ip, "rest", op)
        if "fleet:manage" not in principal.scopes:
            raise OpError("forbidden", 403, "This token may not manage the hub's fleet.")
        return principal, ip

    @app.get("/v1/fleet", include_in_schema=False)
    async def list_fleet(request: Request) -> dict[str, Any]:
        manager(request, "agent.fleet")
        members = sorted(fleet.members.values(), key=lambda m: (m.added_at, m.id))
        return {
            "nas": [
                {
                    **m.public(),
                    "running": fleet.running(m.id),
                    **({"deposit": d} if (d := fleet.deposit_state(m)) is not None else {}),
                }
                for m in members
            ],
            "max": fleet.hub.fleet_max,
        }

    @app.post("/v1/fleet/releveur", status_code=201, include_in_schema=False)
    async def add_releveur(request: Request, body: ReleveurBody) -> dict[str, Any]:
        principal, ip = manager(request, "agent.fleet.add")
        member, text, expires = await fleet.add_releveur(body, principal, ip)
        from nas_agent.releveur.text import text_fingerprint

        return {
            "nas": member.public(),
            "text": text,
            "fingerprint": text_fingerprint(text),
            "characters": len(text),
            "expires_at": expires.isoformat(timespec="seconds"),
        }

    @app.delete("/v1/fleet/{member_id}", status_code=204, include_in_schema=False)
    async def remove(request: Request, member_id: str) -> Response:
        principal, ip = manager(request, "agent.fleet.remove")
        await fleet.remove(member_id, principal, ip)
        return Response(status_code=204)
