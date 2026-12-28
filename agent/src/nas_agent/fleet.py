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
import time
from collections.abc import Callable
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING, Any, Literal, get_args

from fastapi import FastAPI, Request
from fastapi.responses import Response
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator, model_validator
from starlette.routing import BaseRoute, Match, Mount, NoMatchFound, get_route_path
from starlette.types import Receive, Scope, Send

from nas_agent.aside import (
    ASIDE_FILE,
    LATER_MAX,
    Aside,
    ItemRule,
    Later,
    clean_note,
    dump,
    read_ignored,
    read_items,
    read_later,
)
from nas_agent.audit import AuditLog
from nas_agent.auth import Authenticator, client_ip
from nas_agent.config import Settings, VolumeLimit
from nas_agent.db import transaction
from nas_agent.deposit.caller import DepositCaller
from nas_agent.deposit.folders import Busy, FolderScans
from nas_agent.deposit.store import DepositStore
from nas_agent.dsm.gateway import DsmGatewayError
from nas_agent.engine import OpError
from nas_agent.history import HistoryStore
from nas_agent.licence import Licence, LicenceError
from nas_agent.notify.channels import NotifyError
from nas_agent.notify.console import (
    CHANNELS,
    ChannelName,
    ConsoleChannels,
    EmailBody,
    LanguageBody,
    NtfyBody,
    Refused,
    WebhookBody,
)
from nas_agent.notify.messages import trial_message
from nas_agent.notify.service import build_channels
from nas_agent.orders import PrepareBody, SubmitBody, prepare, recent, submit
from nas_agent.phones import HubPhones, add_phone_routes, relays, ringing
from nas_agent.releveur.protocol import FOLDERS
from nas_agent.setup import CONSOLE_LABEL, MEMBER_SCOPES, ensure_console_token, write_private
from nas_agent.tokens import Principal
from nas_agent.update import UpdateBody
from nas_agent.update import approve as approve_update
from nas_agent.update import prepare as prepare_update
from nas_agent.update import status as update_status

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


# Les actions du protocole (`nas_agent.releveur.protocol.ACTS`, un essai le vérifie).
WriteAct = Literal[
    "access.close",
    "access.open",
    "containers.restart",
    "packages.update",
    "dsm.update",
    "rights.change",
]


_VOLUME = re.compile(r"^/volume[A-Za-z0-9_]{1,32}$")
LIMITS_FILE = "limits.json"


class VolumeLimitBody(BaseModel):
    """Les seuils d'un volume, en Go libres (1 Go = 1024³ octets, comme DSM) ; vide : aucun."""

    model_config = ConfigDict(extra="forbid")
    warning_free_gb: int | None = Field(None, ge=1, le=100_000_000)
    failure_free_gb: int | None = Field(None, ge=1, le=100_000_000)

    @model_validator(mode="after")
    def _red_below_yellow(self) -> VolumeLimitBody:
        w, f = self.warning_free_gb, self.failure_free_gb
        if w is not None and f is not None and f > w:
            raise ValueError("The failure limit must be below the warning limit.")
        return self


class VolumeLimitsBody(BaseModel):
    """Tous les seuils propres aux volumes d'un NAS : ce qui n'y est pas suit la règle commune."""

    model_config = ConfigDict(extra="forbid")
    volumes: dict[str, VolumeLimitBody] = Field(max_length=64)

    @field_validator("volumes")
    @classmethod
    def _paths(cls, value: dict[str, VolumeLimitBody]) -> dict[str, VolumeLimitBody]:
        for path in value:
            if not _VOLUME.match(path):
                raise ValueError(f"Not a volume path: {path!r}")
        return value


def _in_time(until: datetime) -> None:
    now = datetime.now(UTC)
    if not now < until <= now + LATER_MAX:
        raise OpError("invalid_params", 422, "Choose a date after now, within a year.")


def read_volume_limits(directory: Path) -> dict[str, VolumeLimit]:
    """Les seuils propres aux volumes d'un NAS du hub ; un fichier illisible n'en donne aucun."""
    try:
        raw = json.loads((directory / LIMITS_FILE).read_text())
        body = VolumeLimitsBody.model_validate(raw)
    except (OSError, ValueError):
        return {}
    return {p: VolumeLimit(**v.model_dump()) for p, v in body.volumes.items()}


def read_aside(hub_dir: Path, directory: Path) -> Aside:
    """Ce qui est mis de côté sur un NAS : ses propres choix, et ceux de tout le parc."""
    return Aside(
        read_ignored(hub_dir), read_ignored(directory), read_later(directory), read_items(directory)
    )


class IgnoredBody(BaseModel):
    """« Ignorer » un contrôle, ou le suivre à nouveau ; « * » vaut pour tout le parc."""

    model_config = ConfigDict(extra="forbid")
    scope: str = Field(pattern=r"^(\*|[0-9a-f]{8})$")
    check_id: str = Field(max_length=81)
    ignored: bool


class LaterBody(BaseModel):
    """« Plus tard » : une pause d'un an au plus, avec sa note."""

    model_config = ConfigDict(extra="forbid")
    check_id: str = Field(max_length=81)
    until: AwareDatetime
    note: str = Field("", max_length=1000)


class ItemBody(BaseModel):
    """« Ignorer » ou « Plus tard » pour un seul élément d'un contrôle (un disque), ou le suivre de
    nouveau (« follow »)."""

    model_config = ConfigDict(extra="forbid")
    check_id: str = Field(max_length=81)
    name: str = Field(min_length=1, max_length=200)
    kind: Literal["ignored", "later", "follow"]
    until: AwareDatetime | None = None
    note: str = Field("", max_length=1000)


# Lit un contrôle avec les noms en cause, pour en garder l'empreinte seulement.
ASIDE_READER = Principal(
    token_id="aside",  # noqa: S106 - un nom, pas un secret
    label="situation set aside",
    scopes=frozenset({"audit:checks", "personal:read"}),
)

# Le jeton d'une IA ou d'un outil (2026-12-21) : la lecture d'un NAS, sans ses données
# personnelles (comptes, connexions, fichiers), ni la gestion du parc ; un an.
AI_SCOPES: frozenset[str] = frozenset(
    {"system:read", "storage:read", "backup:read", "security:read", "audit:checks"}
)
AI_TTL_DAYS = 365


class AiTokenBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    label: str = Field(min_length=1, max_length=64)

    @field_validator("label")
    @classmethod
    def _printable(cls, value: str) -> str:
        if not _NAME.match(value) or not value.strip():
            raise ValueError("A token's name is a line of text.")
        return value.strip()


class LicenceStartBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: str = Field(min_length=3, max_length=320)
    lang: Literal["fr", "en"] = "fr"


class LicenceClaimBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: str = Field(min_length=3, max_length=320)
    code: str = Field(pattern=r"^[0-9]{8}$")
    label: str = Field(default="Fulmar", max_length=60)


class FoldersBody(BaseModel):
    """Le dossier partagé dont on demande le poids, par son nom ; `files` : avec le nom de ses 50
    plus gros fichiers."""

    model_config = ConfigDict(extra="forbid")
    share: str = Field(min_length=1, max_length=64, pattern=r"^[^/\x00-\x1f\x7f]+$")
    files: bool = False


def _iso(at: float | None) -> str | None:
    return datetime.fromtimestamp(at, UTC).isoformat(timespec="seconds") if at else None


class TextBody(BaseModel):
    """Ce que porte un texte au-delà de son NAS : l'adresse de dépôt telle que le NAS doit la
    joindre (`hôte:port`, celle de la console et le port du dépôt), les actions permises sur
    ordre signé et les clés d'accès admises (lignes `A` et `K` ; rien : lecture seule)."""

    model_config = ConfigDict(extra="forbid")
    deposit: str | None = Field(default=None, min_length=3, max_length=260)
    allow: list[WriteAct] = Field(default_factory=list, max_length=len(get_args(WriteAct)))
    keys: list[str] = Field(default_factory=list, max_length=4)
    # Lire le poids des dossiers (ligne `S`, conception 2026-12-23-pour-la-0.7.0, section 8).
    folders: bool = False
    # Par le relais (conception 2026-12-13-depot-par-le-relais) : le NAS dépose chez Cape Pebble,
    # chiffré pour ce hub, sans rien ouvrir ; Perso ou Pro.
    relay: bool = False

    @field_validator("deposit")
    @classmethod
    def _address(cls, value: str | None) -> str | None:
        from nas_agent.releveur.text import valid_deposit_address

        if value is not None and not valid_deposit_address(value):
            raise ValueError("host:port, as the NAS reaches it")
        return value

    @field_validator("keys")
    @classmethod
    def _keys(cls, value: list[str]) -> list[str]:
        from nas_agent.releveur.text import _valid_key

        if len(set(value)) != len(value) or not all(map(_valid_key, value)):
            raise ValueError("passkeys: ES256 or Ed25519, on an HTTPS console, each once")
        return value

    @model_validator(mode="after")
    def _writer(self) -> TextBody:
        if len(set(self.allow)) != len(self.allow):
            raise ValueError("each allowed action once")
        if self.allow and not self.keys:
            raise ValueError("allowing an action needs at least one passkey")
        if "access.open" in self.allow and "access.close" not in self.allow:
            raise ValueError("opening SSH comes with closing it")
        if self.keys and not self.allow:
            raise ValueError("passkeys only come with allowed actions")
        if not self.relay and self.deposit is None:
            raise ValueError("a deposit address, or the relay")
        return self


class ReleveurBody(TextBody):
    """« Ajouter un NAS » : son nom et son lieu pour la console, et ce que porte son texte."""

    name: str = Field(min_length=1, max_length=64)
    place: str = Field(default="", max_length=64)

    @field_validator("name", "place")
    @classmethod
    def _plain(cls, value: str) -> str:
        value = value.strip()
        if not _NAME.match(value):
            raise ValueError("no control characters")
        return value


class RevokedKeyBody(BaseModel):
    """Une clé d'accès retirée de la console : sa clé brute, en base64url."""

    model_config = ConfigDict(extra="forbid")
    raw: str = Field(pattern=r"^(?:[A-Za-z0-9_-]{43}|[A-Za-z0-9_-]{86})$")


def current_text_fingerprint() -> str:
    from nas_agent.releveur.text import current_text_fingerprint as fingerprint

    return fingerprint()


def member_settings(hub: Settings, directory: Path, member_id: str) -> Settings:
    """Les réglages du hub, sauf le dossier ; pas de jeton de projet, pas de parc, et pas de
    hub : ceux-là restent à la racine. Les alertes sont celles du hub, avec ses secrets."""
    console = ConsoleChannels(hub)
    return replace(
        hub,
        hub=False,
        data_dir=directory,
        audit=replace(hub.audit, volume_limits=read_volume_limits(directory)),
        aside=read_aside(hub.data_dir, directory),
        console_token_file=None,
        notify=console.settings(),
        language=console.language(),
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
        licence: Licence | None = None,
    ):
        if hub.console_token_file is None:
            raise ValueError("The fleet lives in the engine's project only.")
        self.hub = hub
        # La licence des actions (conception 2026-12-12-actions-payantes) : sans elle, des textes
        # libres seulement.
        self.licence = licence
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
        # Les téléphones du hub entier, pour les NAS à l'arrêt et pour le relais.
        self.phones = HubPhones(self)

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
        # Au démarrage, un relevé complet demandé à chaque NAS (2026-12-21) : les lectures que le
        # hub ne garde qu'en mémoire (comptes, connexions, fichiers) reviennent dans la minute, au
        # lieu de manquer jusqu'au relevé suivant (dix minutes, ou plus disques au repos). Seuls les
        # programmes 0.4.3 et plus y répondent ; les autres l'ignorent.
        if self.deposits is not None:
            for member_id in self.members:
                self.deposits.ask_again(member_id)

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
            transient=store.transient,
            refused=lambda: store.last_refusal(member_id),
            known=lambda fp: fp in self.text_fingerprints(),
            ssh=lambda: self.ssh_order(member_id),
        )

    def ssh_order(self, member_id: str) -> tuple[bool | None, float | None]:
        """SSH d'après le dernier ordre signé de ce NAS (conception 2026-12-22-ouvrir-ssh) :
        ouvert ou fermé quand il l'a dit depuis son dernier relevé, sinon None (le relevé fait
        foi) ; et l'heure à laquelle il le referme, ou None."""
        hold = self.deposits.ssh_hold(member_id) if self.deposits is not None else None
        if hold is None or self.deposits is None:
            return None, None
        closes_at, said_at = hold
        survey = self.deposits.latest_survey(member_id)
        newer = said_at is not None and (
            survey is None or said_at > survey[0] - self.deposits.SSH_SAID_MARGIN_S
        )
        return (closes_at is not None) if newer else None, closes_at

    def history_for(self, member_id: str) -> HistoryStore | None:
        """L'historique d'un NAS, où vont les constantes que dépose son releveur."""
        runtime = self._runtimes.get(member_id)
        return runtime.history if runtime is not None else None

    async def _start(self, member: Member) -> None:
        settings = replace(
            member_settings(self.hub, self._dir(member.id), member.id), nas_name=member.name
        )
        caller = self._caller(member.id)
        if caller is None:
            raise RuntimeError("This engine has no deposit address")
        runtime = self.build(settings, caller)
        if (store := self.deposits) is not None:
            runtime.engine.orders_done = lambda start, end: store.orders_done(
                member.id, start.timestamp(), end.timestamp()
            )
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
        if runtime.relay is not None:
            runtime.relay.siblings = lambda: relays(self).values()
            runtime.relay.on_gone = self.phones.note_removed
            # Avant son premier dépôt : un téléphone retiré pendant son arrêt n'y lit plus rien.
            self.phones.starting(runtime.relay)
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
        from nas_agent.deposit.store import TOKEN_TTL_S

        self._deposit_ready()
        store = self.deposits
        async with self._lock:
            if len(self.members) >= self.hub.fleet_max:
                raise OpError("fleet_full", 409, "This hub follows as many NAS as it may.")
            member_id = self._new_id()
            program_sha = await self._actions_program(member_id, body.allow)
            box = await self._relay_box() if body.relay else None
            member = Member(
                id=member_id,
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
            _token, text = self._issue_text(member.id, body, program_sha, box)
            try:
                await self._start(member)
            except BaseException:
                store.revoke(member.id)
                shutil.rmtree(directory, ignore_errors=True)
                raise
            self.members[member.id] = member
            self.write_manifest()
            if (phones := relays(self).get(member.id)) is not None:
                phones.join_hub()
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

    async def refresh_licence(self, extra: list[str] | tuple[str, ...] = ()) -> None:
        """Le jeton du jour pour les NAS dont le texte permet une action, et `extra`."""
        if self.licence is None or self.deposits is None:
            return
        await self.licence.refresh([*self.deposits.actions_members(), *extra])

    async def _actions_program(self, member_id: str, allow: list[str]) -> str | None:
        """L'empreinte du programme des actions à épingler dans un texte qui permet `allow`, une
        fois la place de ce NAS prise ; None pour un texte libre (conception
        2026-12-12-actions-payantes, sections 3 et 7)."""
        if not allow:
            return None
        licence = self.licence
        if licence is None or not licence.status()["active"]:
            raise OpError(
                "licence_required",
                402,
                "Actions come with Personal or Pro: add your licence to this hub first.",
            )
        await self.refresh_licence((member_id,))
        current = licence.current_program()
        if current is None:
            raise OpError(
                "licence_unavailable",
                503,
                "The actions program is not available yet: try again in a moment.",
            )
        # Un hub plus récent que le programme servi : l'action cochée n'y serait pas.
        served = licence.program(current["r"]) or b""
        if any(f'"{act}"'.encode() not in served for act in allow):
            raise OpError(
                "program_too_old",
                409,
                "The current actions program does not know one of these actions yet.",
            )
        if member_id not in licence.granted():
            raise OpError(
                "licence_full",
                402,
                "Your plan has no free place for one more NAS with actions.",
            )
        return current["r"]

    def text_fingerprints(self) -> set[str]:
        """Les empreintes des textes de ce chargeur : le texte libre, celui qui épingle le
        programme des actions en vigueur, et ceux qui épinglent un programme plus ancien que le
        hub sert encore, signé par Cape Pebble ou gardé dans `published/`. Un NAS mis à jour par
        signature garde son texte collé, qui épingle l'ancien programme : ce n'est pas un texte à
        recoller (conception 2026-12-13-mise-a-jour-signee) ; seul un autre chargeur l'est. Chaque
        texte est reconnu avec ou sans son saut de ligne final, qu'un collage perd."""
        from importlib.resources import files

        from nas_agent.releveur.text import pasted_text_fingerprints as fingerprints
        from nas_agent.update import signed_free_programs

        programs: set[str | None] = {None}
        current = self.licence.current_program() if self.licence is not None else None
        if current is not None:
            programs.add(current["r"])
        programs.update(signed_free_programs())
        if self.licence is not None:
            programs.update(self.licence.signed_programs())
        shelf = files("nas_agent.releveur") / "published"
        programs.update(
            p.name[:-3]
            for p in shelf.iterdir()
            if p.name.endswith(".py") and re.fullmatch(r"[0-9a-f]{64}", p.name[:-3])
        )
        out: set[str] = set()
        for sha in programs:
            out |= fingerprints(sha)
        return out

    async def _relay_box(self) -> str:
        """Une boîte du relais pour un NAS qui dépose par lui (Perso ou Pro)."""
        from nas_agent.licence import LicenceError

        if self.licence is None:
            raise OpError("licence_required", 402, "The relay comes with Personal or Pro.")
        try:
            return await self.licence.drop_box()
        except LicenceError as err:
            raise OpError(err.code, err.status, str(err)) from err

    def _issue_text(
        self,
        member_id: str,
        body: TextBody,
        program_sha: str | None = None,
        box: str | None = None,
    ) -> tuple[str, str]:
        """Un jeton à usage unique et le texte qui le porte. Les actions et les clés attendent que
        ce jeton serve (le texte réellement collé fait foi) ; l'empreinte attendue des dépôts est
        celle des textes de cette version, la même pour tous les NAS : libre, ou qui épingle le
        programme des actions `program_sha`."""
        from nas_agent.deposit.cert import pin_of
        from nas_agent.releveur.text import WRITE_ACTS, build_text
        from nas_agent.releveur.text import current_text_fingerprint as fingerprint
        from nas_agent.update import hub_public_key

        store, cert = self.deposits, self.hub.deposit_cert
        if store is None or cert is None:
            raise OpError("deposit_certificate_missing", 503, "The deposit address is not ready.")
        allow = [a for a in WRITE_ACTS if a in body.allow]
        token = store.issue(
            member_id,
            ",".join(allow),
            ",".join(body.keys),
            fingerprint(program_sha),
            body.folders,
        )
        if box is not None:
            store.set_box(member_id, box)
        relay = box is not None and self.licence is not None
        return token, build_text(
            self.licence.relay_address() if relay else body.deposit,
            [] if relay else [pin_of(cert)],
            token,
            member_id,
            allow,
            body.keys,
            program_sha=program_sha,
            hub_key=hub_public_key(self.hub.data_dir),
            box=box or "",
            folders=body.folders,
        )

    def _deposit_ready(self) -> None:
        cert = self.hub.deposit_cert
        if self.deposits is None or cert is None or not cert.is_file():
            raise OpError(
                "deposit_certificate_missing",
                503,
                "The deposit address has no certificate yet: is the console running?",
            )

    def ask_again(self, member_id: str, principal: Principal, ip: str) -> None:
        """« Revérifier maintenant » (2026-12-21) : un relevé complet demandé à un NAS relié par
        le releveur, joint à la réponse à ses prochaines constantes (30 secondes au plus). Une
        lecture de plus, jamais une action sur le NAS ; une demande toutes les cinq minutes."""
        member = self.members.get(member_id) if _ID.match(member_id) else None
        if member is None or self.deposits is None:
            raise OpError("not_found", 404, "This hub does not follow this NAS.")
        wait = self.deposits.ask_again(member.id)
        if wait:
            raise OpError("too_soon", 429, f"A full reading was just asked; ask again in {wait} s.")
        self.audit.record(
            channel="rest",
            op="agent.fleet.again",
            token_id=principal.token_id,
            client_ip=ip,
            outcome="ok",
            params={"id": member.id},
        )

    def folder_scans(self, member_id: str) -> tuple[Member, FolderScans]:
        member = self._member(member_id)
        if self.deposits is None:
            raise OpError("not_found", 404, "This hub does not follow this NAS.")
        return member, self.deposits.folders

    def folders(self, member_id: str) -> dict[str, Any]:
        """Le poids des dossiers de ce NAS (conception 2026-12-23-pour-la-0.7.0, section 8) : s'il
        se laisse lire, le parcours en cours, et les résultats gardés."""
        member, scans = self.folder_scans(member_id)
        got = scans.state(member.id)
        scan = got["scan"]
        if scan is not None:
            scan = {**scan, "asked_at": _iso(scan["asked_at"]), "told_at": _iso(scan["told_at"])}
        return {
            "allowed": FOLDERS in self.deposits.rights(member.id)[0],
            "scan": scan,
            "results": [{**r, "at": _iso(r["at"])} for r in got["results"]],
        }

    def folder_result(self, member_id: str, share: str) -> dict[str, Any]:
        member, scans = self.folder_scans(member_id)
        got = scans.result(member.id, share)
        if got is None:
            raise OpError("not_found", 404, "No folder sizes are kept for this shared folder.")
        return {**got, "at": _iso(got["at"])}

    def scan_folders(
        self, member_id: str, body: FoldersBody, principal: Principal, ip: str
    ) -> None:
        member, scans = self.folder_scans(member_id)
        if FOLDERS not in self.deposits.rights(member.id)[0]:
            raise OpError("not_allowed", 403, "This NAS does not allow reading folder sizes.")
        try:
            scans.ask(member.id, body.share, body.files)
        except Busy:
            raise OpError(
                "busy", 409, "A shared folder of this NAS is already being read."
            ) from None
        self._folders_done("agent.fleet.folders_scan", member, principal, ip, share=body.share)

    def stop_folders(self, member_id: str, principal: Principal, ip: str) -> None:
        member, scans = self.folder_scans(member_id)
        if scans.stop(member.id):
            self._folders_done("agent.fleet.folders_stop", member, principal, ip)

    def erase_folders(self, member_id: str, share: str, principal: Principal, ip: str) -> None:
        member, scans = self.folder_scans(member_id)
        if not scans.erase(member.id, share):
            raise OpError("not_found", 404, "No folder sizes are kept for this shared folder.")
        self._folders_done("agent.fleet.folders_erase", member, principal, ip, share=share)

    def _folders_done(self, op: str, member: Member, principal: Principal, ip: str, **more) -> None:
        self.audit.record(
            channel="rest",
            op=op,
            token_id=principal.token_id,
            client_ip=ip,
            outcome="ok",
            params={"id": member.id, **more},
        )

    def _member(self, member_id: str) -> Member:
        member = self.members.get(member_id) if _ID.match(member_id) else None
        if member is None:
            raise OpError("not_found", 404, "This hub does not follow this NAS.")
        return member

    def _tokens_of(self, member_id: str):
        member = self._member(member_id)
        runtime = self._runtimes.get(member.id)
        if runtime is None:
            raise OpError("not_ready", 503, "This NAS is starting; try again in a moment.")
        return member, runtime

    def ai_tokens(self, member_id: str) -> list[dict[str, Any]]:
        """Les jetons d'un NAS pour une IA ou un outil ; jamais celui de la console."""
        _member, runtime = self._tokens_of(member_id)
        return [
            {
                "id": t.id,
                "label": t.label,
                "scopes": sorted(t.scopes),
                "created_at": t.created_at.isoformat(timespec="seconds"),
                "expires_at": t.expires_at.isoformat(timespec="seconds"),
                "last_used_at": t.last_used_at.isoformat(timespec="seconds")
                if t.last_used_at
                else None,
                "revoked": t.revoked_at is not None,
            }
            for t in runtime.tokens.list()
            if t.label != CONSOLE_LABEL
        ]

    def create_ai_token(
        self, member_id: str, body: AiTokenBody, principal: Principal, ip: str
    ) -> dict[str, Any]:
        """« Brancher une IA » (2026-12-21) : un jeton en lecture pour ce NAS, montré une fois ;
        le geste (clé d'accès) est demandé par la console avant l'appel."""
        member, runtime = self._tokens_of(member_id)
        with transaction(runtime.tokens.conn):
            info, raw = runtime.tokens.create(body.label, AI_SCOPES, AI_TTL_DAYS)
            runtime.audit.record(
                channel="rest",
                op="token.create",
                token_id=info.id,
                client_ip=ip,
                outcome="ok",
                params={"label": body.label, "scopes": ",".join(sorted(AI_SCOPES))},
            )
        self.audit.record(
            channel="rest",
            op="agent.fleet.token_create",
            token_id=principal.token_id,
            client_ip=ip,
            outcome="ok",
            params={"id": member.id, "token": info.id},
        )
        return {
            "id": info.id,
            "token": raw,
            "label": info.label,
            "scopes": sorted(info.scopes),
            "expires_at": info.expires_at.isoformat(timespec="seconds"),
        }

    def revoke_ai_token(self, member_id: str, token_id: str, principal: Principal, ip: str) -> None:
        member, runtime = self._tokens_of(member_id)
        known = {t["id"] for t in self.ai_tokens(member.id)}
        if token_id not in known:
            raise OpError("not_found", 404, "No such token on this NAS.")
        runtime.tokens.revoke(token_id)
        runtime.audit.record(
            channel="rest", op="token.revoke", token_id=token_id, client_ip=ip, outcome="ok"
        )
        self.audit.record(
            channel="rest",
            op="agent.fleet.token_revoke",
            token_id=principal.token_id,
            client_ip=ip,
            outcome="ok",
            params={"id": member.id, "token": token_id},
        )

    def volume_limits(self, member_id: str) -> dict[str, Any]:
        """Les seuils propres aux volumes d'un NAS, et la règle commune qui vaut pour les autres."""
        member = self._member(member_id)
        a = self.hub.audit
        return {
            "volumes": {
                p: {"warning_free_gb": v.warning_free_gb, "failure_free_gb": v.failure_free_gb}
                for p, v in read_volume_limits(self._dir(member.id)).items()
            },
            "defaults": {
                "warning_pct": a.volume_warning_pct,
                "failure_pct": a.volume_failure_pct,
                "warning_free_gb": a.volume_warning_free_gb,
                "failure_free_gb": a.volume_failure_free_gb,
            },
        }

    def set_volume_limits(
        self, member_id: str, body: VolumeLimitsBody, principal: Principal, ip: str
    ) -> dict[str, Any]:
        """Retour d'essai du 2026-12-21 : chacun dit, volume par volume, à partir de quelle place
        libre il veut être prévenu. Un réglage du hub, jamais une écriture sur le NAS ; appliqué
        tout de suite au NAS qui tourne."""
        member = self._member(member_id)
        directory = self._dir(member.id)
        write_private(directory / LIMITS_FILE, body.model_dump_json(indent=2) + "\n")
        runtime = self._runtimes.get(member.id)
        if runtime is not None:
            runtime.engine.set_audit(
                replace(runtime.engine.settings.audit, volume_limits=read_volume_limits(directory))
            )
        self.audit.record(
            channel="rest",
            op="agent.fleet.volume_limits",
            token_id=principal.token_id,
            client_ip=ip,
            outcome="ok",
            params={"id": member.id, "volumes": len(body.volumes)},
        )
        return self.volume_limits(member.id)

    # Les alertes (revue du 2026-12-24) : réglées une fois pour tout le parc.

    def alerts(self) -> dict[str, Any]:
        """Les canaux d'alerte, sans aucun secret ; `last_sent_at` et `failing` disent si les
        messages partent vraiment."""
        console = ConsoleChannels(self.hub)
        channels = console.view()
        health = [r.notify.health() for r in self._runtimes.values() if r.notify is not None]
        for name, channel in channels.items():
            seen = [h[name] for h in health if name in h]
            sent = [h["ok_at"] for h in seen if h.get("ok_at")]
            failing = [h for h in seen if h.get("error")]
            first = min(failing, key=lambda h: h["since"]) if failing else None
            channel["last_sent_at"] = max(sent) if sent else None
            channel["failing"] = (
                {"error": first["error"], "since": first["since"]} if first else None
            )
        # Un téléphone qui sonne reçoit déjà les alertes : la console ne réclame alors aucun canal.
        # `ringing` : combien sonnent, None tant que le relais ne l'a pas dit.
        phones = sum(
            len(r.relay.store.devices()) for r in self._runtimes.values() if r.relay is not None
        )
        rings = list(ringing(self).values())
        return {
            "language": console.language(),
            "channels": channels,
            "phones": phones,
            "ringing": None if None in rings and True not in rings else rings.count(True),
        }

    def _apply_alerts(self, changed: str | None = None) -> None:
        for member_id, runtime in self._runtimes.items():
            if runtime.notify is None:
                continue
            own = member_settings(self.hub, self._dir(member_id), member_id)
            runtime.engine.set_alerts(own.notify, own.language)
            runtime.notify.set_channels(build_channels(own), own.language)  # type: ignore[arg-type]
            if changed is not None:
                runtime.notify.forgive(changed)
            if runtime.relay is not None:
                runtime.relay.settings = replace(runtime.relay.settings, language=own.language)

    async def _trial(self, channel: Any, language: str) -> str | None:
        """Un message d'essai par ce canal : None s'il est parti, sinon le code de l'échec."""
        try:
            await channel.send(
                trial_message(None, datetime.now(UTC), language, hub=True)  # type: ignore[arg-type]
            )
        except NotifyError as exc:
            return exc.code
        except Exception as exc:
            log.warning("Alert trial failed (%s).", type(exc).__name__)
            return "unexpected"
        return None

    def _alerts_done(
        self, op: str, name: str, error: str | None, principal: Principal, ip: str
    ) -> dict[str, Any]:
        self.audit.record(
            channel="rest",
            op=op,
            token_id=principal.token_id,
            client_ip=ip,
            outcome="error" if error else "ok",
            params={"channel": name, **({"error": error} if error else {})},
        )
        return {**self.alerts(), "error": error}

    async def set_alert_channel(
        self, name: ChannelName, body: Any, principal: Principal, ip: str
    ) -> dict[str, Any]:
        """Un canal posé ou changé : essayé d'abord, enregistré seulement si le message part."""
        op = "agent.fleet.alerts"
        console = ConsoleChannels(self.hub)
        try:
            candidate = console.candidate(name, body)
        except Refused as exc:
            if exc.code == "secret_required":
                return self._alerts_done(op, name, exc.code, principal, ip)
            raise OpError(exc.code, exc.status, "This alert channel cannot be set.") from exc
        trial = replace(self.hub, notify=candidate.settings)
        channel = build_channels(trial, lambda _s, path: candidate.secret if path else None)[0]
        error = await self._trial(channel, console.language())
        if error is None:
            console.save(candidate)
            self._apply_alerts(name)
        return self._alerts_done(op, name, error, principal, ip)

    async def test_alert_channel(
        self, name: ChannelName, principal: Principal, ip: str
    ) -> dict[str, Any]:
        console = ConsoleChannels(self.hub)
        found = [
            x
            for x in build_channels(replace(self.hub, notify=console.settings()))
            if x.name == name
        ]
        if not found:
            raise OpError("not_found", 404, "This alert channel is not set.")
        error = await self._trial(found[0], console.language())
        if error is None:
            for runtime in self._runtimes.values():
                if runtime.notify is not None:
                    runtime.notify.forgive(name)
        return self._alerts_done("agent.fleet.alerts_test", name, error, principal, ip)

    def remove_alert_channel(
        self, name: ChannelName, principal: Principal, ip: str
    ) -> dict[str, Any]:
        try:
            ConsoleChannels(self.hub).remove(name)
        except Refused as exc:
            raise OpError(exc.code, exc.status, "This alert channel is set in a file.") from exc
        self._apply_alerts(name)
        return self._alerts_done("agent.fleet.alerts_remove", name, None, principal, ip)

    def set_alert_language(self, body: LanguageBody, principal: Principal, ip: str):
        ConsoleChannels(self.hub).set_language(body.language)
        self._apply_alerts()
        return self._alerts_done("agent.fleet.alerts_language", body.language, None, principal, ip)

    def aside(self) -> dict[str, Any]:
        """Ce qui est mis de côté, par NAS et sur tout le parc ; jamais les empreintes."""
        now = datetime.now(UTC)
        nas: dict[str, Any] = {}
        for member_id in self.members:
            rules = read_aside(self.hub.data_dir, self._dir(member_id))
            later = {
                k: {"until": v.until.astimezone(UTC).isoformat(timespec="seconds"), "note": v.note}
                for k, v in sorted(rules.later.items())
                if v.until > now
            }
            if rules.here or later:
                nas[member_id] = {"ignored": sorted(rules.here), "later": later}
        return {"everywhere": sorted(read_ignored(self.hub.data_dir)), "nas": nas}

    def _write_aside(
        self,
        directory: Path,
        ignored: frozenset[str],
        later: dict[str, Later],
        items: dict[str, dict[str, ItemRule]],
    ) -> None:
        write_private(directory / ASIDE_FILE, dump(ignored, later, datetime.now(UTC), items))
        for member_id, runtime in self._runtimes.items():
            runtime.engine.set_aside(read_aside(self.hub.data_dir, self._dir(member_id)))

    def _known_check(self, check_id: str) -> None:
        from nas_agent.catalog.ops.checks import check_titles

        if check_id not in check_titles("en"):
            raise OpError("not_found", 404, "No such check.")

    def set_ignored(self, body: IgnoredBody, principal: Principal, ip: str) -> dict[str, Any]:
        """Revue du 2026-12-21 : « Ignorer » vaut pour la console, les téléphones et les alertes.
        Un réglage du hub, jamais une écriture sur le NAS."""
        self._known_check(body.check_id)
        directory = (
            self.hub.data_dir if body.scope == "*" else self._dir(self._member(body.scope).id)
        )
        ids = read_ignored(directory)
        ids = ids | {body.check_id} if body.ignored else ids - {body.check_id}
        items = read_items(directory)
        if not body.ignored:
            # Suivre de nouveau le contrôle, c'est suivre de nouveau chacun de ses disques.
            items.pop(body.check_id, None)
        self._write_aside(directory, ids, read_later(directory), items)
        self.audit.record(
            channel="rest",
            op="agent.fleet.ignored",
            token_id=principal.token_id,
            client_ip=ip,
            outcome="ok",
            params=body.model_dump(),
        )
        return self.aside()

    async def set_later(
        self, member_id: str, body: LaterBody, principal: Principal, ip: str
    ) -> dict[str, Any]:
        """« Plus tard » : la situation se relit ici, jamais prise de l'appelant."""
        self._known_check(body.check_id)
        member, runtime = self._tokens_of(member_id)
        _in_time(body.until)
        check = await self._read_check(runtime, body.check_id)
        if check.status not in ("warning", "failed"):
            raise OpError("nothing_to_pause", 409, "This check is no longer failed or to watch.")
        directory = self._dir(member.id)
        rule = Later(body.until, clean_note(body.note), check.situation())
        self._write_aside(
            directory,
            read_ignored(directory),
            {**read_later(directory), body.check_id: rule},
            read_items(directory),
        )
        self.audit.record(
            channel="rest",
            op="agent.fleet.later",
            token_id=principal.token_id,
            client_ip=ip,
            outcome="ok",
            params={"id": member.id, "check_id": body.check_id, "until": body.until.isoformat()},
        )
        return self.aside()

    async def _read_check(self, runtime, check_id: str):
        try:
            report, _at = await runtime.engine.read_internal(
                "audit.checks", None, ASIDE_READER, "en"
            )
        except (DsmGatewayError, TimeoutError):
            raise OpError("dsm_unreachable", 503, "This NAS has no reading yet.") from None
        return next(c for c in report.checks if c.id == check_id)

    async def set_item(
        self, member_id: str, body: ItemBody, principal: Principal, ip: str
    ) -> dict[str, Any]:
        """Un disque mis de côté seul, depuis Stockage (2026-12-23). Ses compteurs se relisent ici,
        jamais pris de l'appelant : l'un d'eux monte, et le disque revient."""
        self._known_check(body.check_id)
        member, runtime = self._tokens_of(member_id)
        if (body.kind == "later") != (body.until is not None):
            raise OpError("invalid_params", 422, "A date goes with “later”, and only with it.")
        if body.until is not None:
            _in_time(body.until)
        check = await self._read_check(runtime, body.check_id)
        fact = check.fact(body.name)
        if fact is None:
            raise OpError("nothing_to_pause", 409, "This item is no longer at fault.")
        directory = self._dir(member.id)
        items = read_items(directory)
        rules = dict(items.get(check.id, {}))
        if body.kind == "follow":
            rules.pop(fact.key, None)
        else:
            rules[fact.key] = ItemRule(
                body.kind, body.until, clean_note(body.note), fact.level, fact.counts
            )
        items[check.id] = rules
        self._write_aside(directory, read_ignored(directory), read_later(directory), items)
        self.audit.record(
            channel="rest",
            op="agent.fleet.item",
            token_id=principal.token_id,
            client_ip=ip,
            outcome="ok",
            params={"id": member.id, "check_id": check.id, "kind": body.kind},
        )
        return self.aside()

    def clear_later(self, member_id: str, check_id: str, principal: Principal, ip: str) -> None:
        member = self._member(member_id)
        directory = self._dir(member.id)
        later = read_later(directory)
        later.pop(check_id, None)
        items = read_items(directory)
        items.pop(check_id, None)
        self._write_aside(directory, read_ignored(directory), later, items)
        self.audit.record(
            channel="rest",
            op="agent.fleet.later_end",
            token_id=principal.token_id,
            client_ip=ip,
            outcome="ok",
            params={"id": member.id, "check_id": check_id},
        )

    async def replace_text(
        self, member_id: str, body: TextBody, principal: Principal, ip: str
    ) -> tuple[Member, str, datetime]:
        """« Remplacer le texte » : un nouveau jeton et un nouveau texte pour un NAS déjà relié,
        avec d'autres actions ou d'autres clés. L'ancien texte vaut jusqu'à ce que le nouveau
        soit collé (son jeton sert)."""
        from nas_agent.deposit.store import TOKEN_TTL_S

        self._deposit_ready()
        async with self._lock:
            member = self.members.get(member_id) if _ID.match(member_id) else None
            if member is None:
                raise OpError("not_found", 404, "This hub does not follow this NAS.")
            program_sha = await self._actions_program(member.id, body.allow)
            # Un NAS relié par le relais garde sa boîte ; on peut aussi l'y passer.
            box = self.deposits.box_of(member.id) if self.deposits is not None else None
            if body.relay and box is None:
                box = await self._relay_box()
            _token, text = self._issue_text(member.id, body, program_sha, box)
        self.audit.record(
            channel="rest",
            op="agent.fleet.text",
            token_id=principal.token_id,
            client_ip=ip,
            outcome="ok",
            params={"id": member.id, "allow": body.allow, "keys": len(body.keys)},
        )
        return member, text, datetime.now(UTC) + timedelta(seconds=TOKEN_TTL_S)

    def order_outcome(
        self, member_id: str, order_id: str, state: str, code: int | None, detail: str
    ) -> None:
        """L'issue d'un ordre rendue par un NAS : au journal, et en alerte si elle a échoué ou si
        le NAS l'a refusé (service d'alertes de ce NAS)."""
        from nas_agent.orders import outcome_event

        self.audit.record(
            channel="internal",
            op="agent.orders.outcome",
            token_id=None,
            client_ip=None,
            outcome="ok" if state in ("running", "done") else "error",
            params={"id": member_id, "order": order_id[:16], "state": state, "code": code},
        )
        runtime = self._runtimes.get(member_id)
        notify = getattr(runtime, "notify", None)
        act = None
        if self.deposits is not None:
            act = next(
                (o["act"] for o in self.deposits.recent_orders(200) if o["id"] == order_id), None
            )
        if notify is not None and act is not None:
            event = outcome_event(act, state, code, detail, notify.lang)
            if event is not None:
                notify.add_event(event)

    def revoke_key(self, raw: str, principal: Principal, ip: str) -> None:
        self._deposit_ready()
        if self.deposits is not None:
            self.deposits.revoke_key(raw)
        self.audit.record(
            channel="rest",
            op="agent.fleet.revoke_key",
            token_id=principal.token_id,
            client_ip=ip,
            outcome="ok",
            params={"key": raw[:8]},
        )

    def deposit_state(self, member: Member) -> dict[str, Any] | None:
        """Où en est un NAS relié par le releveur : dernier dépôt, dernier refus, empreinte du
        texte qui tourne sur lui, et si c'est celle de la version de ce moteur."""
        store = self.deposits
        if store is None:
            return None
        seen = store.seen(member.id)
        survey = store.latest_survey(member.id)
        refused = store.last_refusal(member.id)
        text = store.text_of(member.id)
        rest = store.rest_since(member.id)
        pending = store.pending_since(member.id)
        ssh_open, closes_at = self.ssh_order(member.id)
        rights, waiting = store.rights(member.id)
        return {
            "last_at": datetime.fromtimestamp(seen, UTC).isoformat() if seen else None,
            # Le dernier relevé complet ; None avant le premier, qui suit de peu les premières
            # constantes (vu le 2026-12-17).
            "survey_at": datetime.fromtimestamp(survey[0], UTC).isoformat() if survey else None,
            "refused": {
                "kind": refused[0],
                "code": refused[1],
                "at": datetime.fromtimestamp(refused[2], UTC).isoformat(),
            }
            if refused
            else None,
            "text": text,
            "text_current": text in self.text_fingerprints() if text else None,
            # Un texte préparé pour ce NAS, qui ne s'est pas encore présenté avec lui : collé
            # mais tâche pas exécutée, ou pas encore collé. Depuis quand, ou None.
            "text_pending_since": datetime.fromtimestamp(pending, UTC).isoformat()
            if pending
            else None,
            # Disques au repos, relevé complet en attente de leur réveil (conception du
            # 2026-12-09) : depuis quand, ou None.
            "rest_since": datetime.fromtimestamp(rest, UTC).isoformat() if rest else None,
            # Les actions que ce NAS exécute sur ordre signé (conceptions
            # 2026-12-11-ecritures-ordre-signe et 2026-12-23-pour-la-0.7.0) ; vide : lecture seule.
            "allow": sorted(writer[0]) if (writer := store.writer(member.id)) else [],
            # Les droits ajoutés par un ordre signé, qui attendent leur heure ; et s'il laisse lire
            # le poids des dossiers.
            "rights_pending": [
                {"right": right, "from": datetime.fromtimestamp(at, UTC).isoformat()}
                for right, at in waiting.items()
            ],
            "folders": FOLDERS in rights,
            # SSH ouvert pour un temps par un ordre signé (conception 2026-12-22-ouvrir-ssh) :
            # quand ce NAS le referme ; ou qu'il l'a refermé depuis son dernier relevé.
            "ssh_closes_at": datetime.fromtimestamp(closes_at, UTC).isoformat()
            if closes_at is not None
            else None,
            "ssh_closed": ssh_open is False,
            # Relié par le relais (conception 2026-12-13-depot-par-le-relais) : aucune adresse.
            "relay": store.box_of(member.id) is not None,
            # « Revérifier maintenant » (2026-12-21) : une demande attend les prochaines
            # constantes ; et la version du programme qui tourne (0.4.3 et plus le savent).
            "again_pending": store.again_pending(member.id),
            "program_n": (store.program_state(member.id)["running"] or {}).get("n"),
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
        # Sa place aux actions se libère au relais (quatorze jours plus tard).
        await self.refresh_licence()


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

    def console(request: Request, op: str) -> tuple[Principal, str]:
        from nas_agent.setup import is_console

        principal, ip = manager(request, op)
        if not is_console(principal):
            raise OpError("forbidden", 403, "Only the console may do this.")
        return principal, ip

    add_phone_routes(app, fleet, console)

    @app.post("/v1/orders/prepare", include_in_schema=False)
    async def prepare_order(request: Request, body: PrepareBody) -> dict[str, Any]:
        console(request, "agent.orders.prepare")
        return await prepare(fleet, body, time.time())

    @app.post("/v1/orders", include_in_schema=False)
    async def submit_order(request: Request, body: SubmitBody) -> dict[str, Any]:
        principal, ip = console(request, "agent.orders.submit")
        return submit(fleet, body, principal, ip, time.time())

    @app.get("/v1/orders", include_in_schema=False)
    async def list_orders(request: Request) -> dict[str, Any]:
        console(request, "agent.orders")
        return {"orders": recent(fleet)}

    # Les mises à jour du programme des NAS (conception 2026-12-13-mise-a-jour-signee) : la
    # console seule, comme les ordres.

    @app.get("/v1/updates", include_in_schema=False)
    async def list_updates(request: Request) -> dict[str, Any]:
        console(request, "agent.updates")
        return update_status(fleet)

    @app.post("/v1/updates/prepare", include_in_schema=False)
    async def prepare_updates(request: Request, body: UpdateBody) -> dict[str, Any]:
        console(request, "agent.updates.prepare")
        return prepare_update(fleet, body.nas, time.time())

    @app.post("/v1/updates", include_in_schema=False)
    async def approve_updates(request: Request, body: UpdateBody) -> dict[str, Any]:
        principal, ip = console(request, "agent.updates.approve")
        return approve_update(fleet, body, principal, ip, time.time())

    # La licence des actions (conception 2026-12-12-actions-payantes, section 7) : la console
    # seule, et le hub seul parle au relais.

    def licence_of() -> Licence:
        if fleet.licence is None:
            raise OpError("licence_unavailable", 503, "This hub has no licence service.")
        return fleet.licence

    def licence_failed(err: LicenceError) -> OpError:
        return OpError(err.code, err.status, str(err))

    @app.get("/v1/licence", include_in_schema=False)
    async def licence_status(request: Request) -> dict[str, Any]:
        console(request, "agent.licence")
        return licence_of().status() if fleet.licence is not None else {"active": False}

    @app.post("/v1/licence/start", status_code=202, include_in_schema=False)
    async def licence_start(request: Request, body: LicenceStartBody) -> dict[str, Any]:
        console(request, "agent.licence.start")
        try:
            await licence_of().start(body.email, body.lang)
        except LicenceError as err:
            raise licence_failed(err) from err
        return {"sent": True}

    @app.post("/v1/licence/claim", status_code=201, include_in_schema=False)
    async def licence_claim(request: Request, body: LicenceClaimBody) -> dict[str, Any]:
        principal, ip = console(request, "agent.licence.claim")
        licence = licence_of()
        try:
            await licence.claim(body.email, body.code, body.label)
        except LicenceError as err:
            raise licence_failed(err) from err
        await fleet.refresh_licence()
        fleet.audit.record(
            channel="rest",
            op="agent.licence.claim",
            token_id=principal.token_id,
            client_ip=ip,
            outcome="ok",
            params={"label": body.label},
        )
        return licence.status()

    @app.delete("/v1/licence", status_code=204, include_in_schema=False)
    async def licence_forget(request: Request) -> Response:
        principal, ip = console(request, "agent.licence.forget")
        await licence_of().forget()
        fleet.audit.record(
            channel="rest",
            op="agent.licence.forget",
            token_id=principal.token_id,
            client_ip=ip,
            outcome="ok",
            params={},
        )
        return Response(status_code=204)

    @app.post("/v1/fleet/revoked-keys", status_code=204, include_in_schema=False)
    async def revoked_key(request: Request, body: RevokedKeyBody) -> Response:
        principal, ip = manager(request, "agent.fleet.revoke_key")
        fleet.revoke_key(body.raw, principal, ip)
        return Response(status_code=204)

    @app.post("/v1/fleet/{member_id}/text", status_code=201, include_in_schema=False)
    async def replace_text(request: Request, member_id: str, body: TextBody) -> dict[str, Any]:
        principal, ip = manager(request, "agent.fleet.text")
        member, text, expires = await fleet.replace_text(member_id, body, principal, ip)
        from nas_agent.releveur.text import text_fingerprint

        return {
            "nas": member.public(),
            "text": text,
            "fingerprint": text_fingerprint(text),
            "characters": len(text),
            "expires_at": expires.isoformat(timespec="seconds"),
        }

    @app.post("/v1/fleet/{member_id}/again", status_code=202, include_in_schema=False)
    async def ask_again(request: Request, member_id: str) -> Response:
        principal, ip = manager(request, "agent.fleet.again")
        fleet.ask_again(member_id, principal, ip)
        return Response(status_code=202)

    # Des noms de dossiers : la console seule, jamais un jeton d'IA ou de téléphone.
    @app.get("/v1/fleet/{member_id}/folders", include_in_schema=False)
    async def get_folders(request: Request, member_id: str) -> dict[str, Any]:
        console(request, "agent.fleet.folders")
        return fleet.folders(member_id)

    @app.get("/v1/fleet/{member_id}/folders/result", include_in_schema=False)
    async def get_folder_result(request: Request, member_id: str, share: str) -> dict[str, Any]:
        console(request, "agent.fleet.folders")
        return fleet.folder_result(member_id, share)

    @app.post("/v1/fleet/{member_id}/folders", status_code=202, include_in_schema=False)
    async def scan_folders(request: Request, member_id: str, body: FoldersBody) -> Response:
        principal, ip = console(request, "agent.fleet.folders_scan")
        fleet.scan_folders(member_id, body, principal, ip)
        return Response(status_code=202)

    @app.delete("/v1/fleet/{member_id}/folders/scan", status_code=204, include_in_schema=False)
    async def stop_folders(request: Request, member_id: str) -> Response:
        principal, ip = console(request, "agent.fleet.folders_stop")
        fleet.stop_folders(member_id, principal, ip)
        return Response(status_code=204)

    @app.delete("/v1/fleet/{member_id}/folders/result", status_code=204, include_in_schema=False)
    async def erase_folders(request: Request, member_id: str, share: str) -> Response:
        principal, ip = console(request, "agent.fleet.folders_erase")
        fleet.erase_folders(member_id, share, principal, ip)
        return Response(status_code=204)

    @app.get("/v1/fleet/{member_id}/tokens", include_in_schema=False)
    async def list_ai_tokens(request: Request, member_id: str) -> dict[str, Any]:
        manager(request, "agent.fleet.tokens")
        return {"tokens": fleet.ai_tokens(member_id)}

    @app.post("/v1/fleet/{member_id}/tokens", status_code=201, include_in_schema=False)
    async def create_ai_token(
        request: Request, member_id: str, body: AiTokenBody
    ) -> dict[str, Any]:
        principal, ip = manager(request, "agent.fleet.token_create")
        return fleet.create_ai_token(member_id, body, principal, ip)

    @app.delete("/v1/fleet/{member_id}/tokens/{token_id}", status_code=204, include_in_schema=False)
    async def revoke_ai_token(request: Request, member_id: str, token_id: str) -> Response:
        principal, ip = manager(request, "agent.fleet.token_revoke")
        fleet.revoke_ai_token(member_id, token_id, principal, ip)
        return Response(status_code=204)

    @app.get("/v1/fleet/{member_id}/volume-limits", include_in_schema=False)
    async def get_volume_limits(request: Request, member_id: str) -> dict[str, Any]:
        manager(request, "agent.fleet.volume_limits")
        return fleet.volume_limits(member_id)

    @app.put("/v1/fleet/{member_id}/volume-limits", include_in_schema=False)
    async def put_volume_limits(
        request: Request, member_id: str, body: VolumeLimitsBody
    ) -> dict[str, Any]:
        principal, ip = manager(request, "agent.fleet.volume_limits")
        return fleet.set_volume_limits(member_id, body, principal, ip)

    # Les alertes : la console seule, car un canal reçoit ce que disent les contrôles.
    @app.get("/v1/fleet/notify", include_in_schema=False)
    async def get_alerts(request: Request) -> dict[str, Any]:
        console(request, "agent.fleet.alerts")
        return fleet.alerts()

    @app.put("/v1/fleet/notify/language", include_in_schema=False)
    async def put_alert_language(request: Request, body: LanguageBody) -> dict[str, Any]:
        principal, ip = console(request, "agent.fleet.alerts_language")
        return fleet.set_alert_language(body, principal, ip)

    @app.put("/v1/fleet/notify/email", include_in_schema=False)
    async def put_alert_email(request: Request, body: EmailBody) -> dict[str, Any]:
        principal, ip = console(request, "agent.fleet.alerts")
        return await fleet.set_alert_channel("email", body, principal, ip)

    @app.put("/v1/fleet/notify/ntfy", include_in_schema=False)
    async def put_alert_ntfy(request: Request, body: NtfyBody) -> dict[str, Any]:
        principal, ip = console(request, "agent.fleet.alerts")
        return await fleet.set_alert_channel("ntfy", body, principal, ip)

    @app.put("/v1/fleet/notify/webhook", include_in_schema=False)
    async def put_alert_webhook(request: Request, body: WebhookBody) -> dict[str, Any]:
        principal, ip = console(request, "agent.fleet.alerts")
        return await fleet.set_alert_channel("webhook", body, principal, ip)

    def channel_name(name: str) -> ChannelName:
        for known in CHANNELS:
            if known == name:
                return known
        raise OpError("not_found", 404, "No such alert channel.")

    @app.post("/v1/fleet/notify/{name}/test", include_in_schema=False)
    async def test_alerts(request: Request, name: str) -> dict[str, Any]:
        principal, ip = console(request, "agent.fleet.alerts_test")
        return await fleet.test_alert_channel(channel_name(name), principal, ip)

    @app.delete("/v1/fleet/notify/{name}", include_in_schema=False)
    async def delete_alerts(request: Request, name: str) -> dict[str, Any]:
        principal, ip = console(request, "agent.fleet.alerts_remove")
        return fleet.remove_alert_channel(channel_name(name), principal, ip)

    @app.get("/v1/fleet/aside", include_in_schema=False)
    async def get_aside(request: Request) -> dict[str, Any]:
        manager(request, "agent.fleet.aside")
        return fleet.aside()

    @app.put("/v1/fleet/aside/ignored", include_in_schema=False)
    async def put_ignored(request: Request, body: IgnoredBody) -> dict[str, Any]:
        principal, ip = manager(request, "agent.fleet.ignored")
        return fleet.set_ignored(body, principal, ip)

    @app.put("/v1/fleet/{member_id}/aside/later", include_in_schema=False)
    async def put_later(request: Request, member_id: str, body: LaterBody) -> dict[str, Any]:
        principal, ip = manager(request, "agent.fleet.later")
        return await fleet.set_later(member_id, body, principal, ip)

    @app.put("/v1/fleet/{member_id}/aside/item", include_in_schema=False)
    async def put_item(request: Request, member_id: str, body: ItemBody) -> dict[str, Any]:
        principal, ip = manager(request, "agent.fleet.item")
        return await fleet.set_item(member_id, body, principal, ip)

    @app.delete(
        "/v1/fleet/{member_id}/aside/later/{check_id}", status_code=204, include_in_schema=False
    )
    async def delete_later(request: Request, member_id: str, check_id: str) -> Response:
        principal, ip = manager(request, "agent.fleet.later_end")
        fleet.clear_later(member_id, check_id, principal, ip)
        return Response(status_code=204)

    @app.delete("/v1/fleet/{member_id}", status_code=204, include_in_schema=False)
    async def remove(request: Request, member_id: str) -> Response:
        principal, ip = manager(request, "agent.fleet.remove")
        await fleet.remove(member_id, principal, ip)
        return Response(status_code=204)
