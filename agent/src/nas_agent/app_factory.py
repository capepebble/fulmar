"""Assemblage de l'agent : base, jetons, journal, lecteur des relevés, moteur, REST et MCP.

Depuis le bloc 1 du 2026-12-08, l'agent ne se connecte à aucun DSM et n'y écrit rien : la racine
d'un hub sert le parc et l'adresse de dépôt, chaque NAS lit le dernier relevé de son releveur.
Sans hub, l'agent ne sert que des réponses enregistrées (développement, essais)."""

from __future__ import annotations

import asyncio
import json
import logging
import sqlite3
from collections.abc import AsyncIterator, Iterator, Mapping
from contextlib import asynccontextmanager, contextmanager, suppress
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any

import uvicorn
from fastapi import FastAPI

from nas_agent import relay as relay_module
from nas_agent.access import AccessSources
from nas_agent.api import create_app
from nas_agent.audit import AuditLog
from nas_agent.auth import Authenticator
from nas_agent.catalog.ops import build_catalog
from nas_agent.config import ConfigError, Settings
from nas_agent.db import open_db
from nas_agent.deposit.caller import HubHasNoDsm
from nas_agent.deposit.model import METRICS as RELEVEUR_METRICS
from nas_agent.deposit.server import DepositGate, deposit_app
from nas_agent.deposit.store import DepositStore
from nas_agent.dsm.gateway import DsmCaller, DsmUnsupported
from nas_agent.engine import Engine
from nas_agent.fleet import FLEET_DIR, Fleet, MemberRoute, add_fleet_routes
from nas_agent.history import HistoryStore
from nas_agent.licence import Licence
from nas_agent.mcp_server import McpEndpoint
from nas_agent.notify.service import NotifyService, build_channels
from nas_agent.ratelimit import Lockout
from nas_agent.relay.blackbox import BlackBox
from nas_agent.relay.client import Transport
from nas_agent.relay.months import Months
from nas_agent.relay.state import StateCache, build_state
from nas_agent.relay.store import RelayStore
from nas_agent.sampler import SAMPLED_OPS, Sampler
from nas_agent.setup import add_setup_status, ensure_console_token
from nas_agent.synology import SynologyFeed
from nas_agent.tokens import TokenStore
from nas_agent.verdicts import VerdictLog

if TYPE_CHECKING:
    from nas_agent.relay.service import RelayService

log = logging.getLogger(__name__)


@dataclass
class Runtime:
    app: FastAPI
    engine: Engine
    tokens: TokenStore
    audit: AuditLog
    history: HistoryStore | None
    # Absent du moteur publié sans le chiffrement du relais (`relay.available()`).
    relay: RelayService | None
    notify: NotifyService | None = None
    conn: sqlite3.Connection | None = None
    fleet: Fleet | None = None
    # Les relevés déposés par les releveurs du parc (hub sans mot de passe).
    deposit_store: DepositStore | None = None
    sampler: Sampler | None = None
    licence: Licence | None = None
    # La porte des dépôts, commune au dépôt direct et à la relève du relais.
    gate: DepositGate | None = None

    def close(self) -> None:
        """Les bases fermées, une fois l'application arrêtée (NAS retiré du hub)."""
        if self.history is not None:
            self.history.close()
        if self.conn is not None:
            self.conn.close()
        if self.deposit_store is not None:
            self.deposit_store.close()


class FixtureDsm:
    """Développement seulement : rend des réponses enregistrées au lieu d'appeler DSM.

    Le dossier contient un fichier « <api>.<method>.json » par appel, ou un index.json qui
    associe « api.method » à un nom de fichier. Une entrée « api.method[logtype=…] » passe
    avant : les journaux de DSM partagent un même appel, que seul `logtype` distingue.
    """

    def __init__(self, directory: Path):
        self._dir = directory
        index = directory / "index.json"
        self._index: Mapping[str, str] = json.loads(index.read_text()) if index.exists() else {}

    async def call(
        self,
        api: str,
        method: str,
        *,
        max_version: int,
        min_version: int = 1,
        params: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]:
        key = f"{api}.{method}"
        logtype = (params or {}).get("logtype")
        name = self._index.get(f"{key}[logtype={logtype}]") if logtype else None
        path = self._dir / (name or self._index.get(key, f"{key}.json"))
        if not path.exists():
            raise DsmUnsupported(api)
        data = json.loads(path.read_text())
        return {k: v for k, v in data.items() if not k.startswith("_")}


class _DepositServer(uvicorn.Server):
    """Le serveur de l'adresse de dépôt, dans le processus de l'agent : les signaux restent à
    celui de l'agent, qui l'arrête."""

    @contextmanager
    def capture_signals(self) -> Iterator[None]:
        yield


def forget_dsm_passwords(data_dir: Path) -> None:
    """L'ancien moteur gardait le mot de passe d'un compte DSM : celui du NAS qui le portait, et
    celui de chaque NAS ajouté (`secrets/dsm.json`). Le hub n'en garde aucun : il les efface au
    démarrage, et dit de supprimer aussi ces comptes dans DSM."""
    paths = [data_dir / "secrets" / "dsm.json"]
    paths += sorted((data_dir / FLEET_DIR).glob("*/secrets/dsm.json"))
    for path in paths:
        if path.exists() or path.is_symlink():
            path.unlink()
            log.warning(
                "DSM password erased: %s. The engine no longer connects to DSM: delete this "
                "account in DSM too, then link the NAS with the releveur.",
                path,
            )


async def _licence_loop(fleet: Fleet) -> None:
    """Le jeton du jour : au démarrage, puis toutes les 24 heures (il vaut quatorze jours)."""
    while True:
        try:
            await fleet.refresh_licence()
        except Exception:
            log.exception("Licence refresh failed")
        await asyncio.sleep(86400)


async def _audit_loop(audit: AuditLog) -> None:
    """Le journal des appels, au démarrage puis chaque jour : vérifié dans un fil à part, pour que
    la console n'attende pas (la première lecture repart de là), puis allégé de ce qui a un an."""
    while True:
        try:
            await asyncio.to_thread(audit.verify, incremental=True)
            audit.prune(datetime.now(UTC))
        except Exception:
            log.exception("Call log upkeep failed")
        await asyncio.sleep(86400)


def build_runtime(
    settings: Settings,
    *,
    fixtures: Path | None = None,
    relay_transport: Transport | None = None,
    synology: SynologyFeed | None = None,
    caller: DsmCaller | None = None,
    licence: Licence | None = None,
) -> Runtime:
    """L'agent assemblé. Un hub (`settings.hub`) n'a pas de DSM à lui : sa racine sert le parc,
    et rien d'autre. `caller` : le NAS se lit par le dernier relevé de son releveur (un NAS du
    hub). `fixtures` : des réponses enregistrées (développement, essais)."""
    if caller is None and fixtures is None and not settings.hub:
        raise ConfigError(
            "Nothing to read: this engine connects to no DSM. Run it as a hub "
            "(NAS_AGENT_HUB=1, deploy/INSTALL.md), or with recorded answers (--fixtures)."
        )
    if settings.hub:
        forget_dsm_passwords(settings.data_dir)
    conn = open_db(settings.db_path)
    audit, tokens = AuditLog(conn), TokenStore(conn)
    catalog = build_catalog()
    if settings.console_token_file is not None:
        # Projet du moteur : la console lit son jeton dans un volume partagé.
        ensure_console_token(tokens, settings.console_token_file, settings.console_cidrs)

    # La racine d'un hub : ni DSM, ni relevé, ni alertes, ni téléphones ; elle sert le parc.
    bare = settings.hub and caller is None and fixtures is None
    dsm: DsmCaller
    if caller is not None:
        dsm = caller
    elif fixtures is not None:
        dsm = FixtureDsm(fixtures)
    else:
        dsm = HubHasNoDsm()

    history = HistoryStore(settings.history_path) if settings.history.enabled else None
    engine = Engine(catalog, dsm, audit, settings, history=history)
    authenticator = Authenticator(tokens, audit, settings.limits)
    mcp = McpEndpoint(engine, catalog, authenticator, settings)
    sampler = None
    if history is not None and not bare:
        # Un NAS relié par le releveur : ses constantes viennent de lui, pas du relevé.
        sampler = (
            Sampler(engine, history, audit, skip=RELEVEUR_METRICS, once=frozenset(SAMPLED_OPS))
            if caller is not None
            else Sampler(engine, history, audit)
        )
    # L'état des téléphones et des alertes du moteur, gardé 30 secondes : un seul jeu de lectures
    # DSM pour les deux.
    months = Months(engine)
    black_box = BlackBox(RelayStore(conn), history)
    state = StateCache(
        lambda: build_state(
            engine,
            unreachable_minutes=settings.audit.unreachable_minutes,
            # Lue au moteur : la console peut la changer sans redémarrer.
            lang=engine.settings.language,  # type: ignore[arg-type]
            name=settings.nas_name,
            months=months,
            black_box=black_box,
        )
    )
    # Le relais (téléphones) n'est là qu'avec PyNaCl et son code : le moteur publié avant le
    # classement « grand public » de l'ANSSI n'a ni l'un ni l'autre.
    relay: RelayService | None = None
    if bare:
        pass
    elif relay_module.available():
        from nas_agent.relay.service import RelayService

        relay = RelayService(
            settings, RelayStore(conn), audit, state.get, engine=engine, transport=relay_transport
        )
    elif settings.relay.url is not None:
        log.warning("This engine has no relay module: the relay address is ignored.")
    engine.relay = relay
    # Les pages de Synology (conception 2026-11-26-failles-fin-de-vie) : un lecteur pour le
    # processus, créé par le NAS du hub, prêté aux NAS ajoutés, qui ne le relancent pas.
    feed = synology
    if feed is None and settings.synology.enabled:
        feed = SynologyFeed(settings.data_dir / "synology")
    engine.synology = feed
    # Le journal des verdicts, pour le bilan du mois (conception 2026-11-26-bilan-du-mois).
    verdicts = VerdictLog(conn)
    engine.verdicts = verdicts

    # Les alertes du moteur (conception, 4.11) : sur l'état partagé avec le relais, gardé 30
    # secondes. Un secret de config.toml illisible arrête le démarrage. Sans canal, le service
    # attend que la console en pose un.
    notify = None
    if not bare:
        notify = NotifyService(
            RelayStore(conn),
            audit,
            state.get,
            build_channels(settings),
            lang=settings.language,  # type: ignore[arg-type]
            # Le relais surveillé par les canaux du moteur, quand le NAS y est inscrit.
            relay_joined=relay.joined if relay is not None else None,
        )

    # Le parc du hub (conception 2026-11-26) : dans le projet du moteur seulement. Un NAS ajouté
    # se construit comme celui-ci, sans jeton de projet, donc sans parc à lui.
    fleet: Fleet | None = None
    deposits: DepositStore | None = None
    if settings.console_token_file is not None:
        if settings.hub:
            # Les relevés des releveurs : l'adresse de dépôt et le parc les partagent.
            deposits = DepositStore(settings.data_dir / "deposit.db")
            # La licence des actions (conception 2026-12-12-actions-payantes) : le hub seul.
            if licence is None:
                licence = Licence(settings.data_dir, settings.licence_url)
        else:
            licence = None
        fleet = Fleet(
            settings,
            audit,
            lambda member, member_caller: build_runtime(
                member,
                relay_transport=relay_transport,
                synology=feed,
                caller=member_caller,
            ),
            deposits=deposits,
            licence=licence,
        )
        fleet.load()
    gate = (
        DepositGate(
            deposits,
            fleet.history_for,
            on_outcome=fleet.order_outcome,
            licence=fleet.licence,
        )
        if deposits is not None and fleet is not None
        else None
    )

    # Carte sur table (conception 2026-11-26) : les jetons, et la taille du parc.
    engine.access = AccessSources(
        tokens=tokens,
        fleet_size=lambda: len(fleet.members) if fleet is not None else None,
        link="releveur" if caller is not None else "fixtures" if fixtures is not None else "none",
        releveur_text=getattr(caller, "text", None),
        releveur_known=getattr(caller, "known", None),
        ssh_order=getattr(caller, "ssh", None),
    )

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        # Le relevé et le module relay vivent avec l'application : lancés au démarrage,
        # arrêtés avant la passerelle. Les NAS ajoutés démarrent après, s'arrêtent avant.
        tasks = [asyncio.create_task(_audit_loop(audit))]
        if relay is not None:
            tasks.append(asyncio.create_task(relay.run()))
        if sampler is not None:
            tasks.append(asyncio.create_task(sampler.run()))
        if notify is not None:
            tasks.append(asyncio.create_task(notify.run()))
        if synology is None and feed is not None:
            tasks.append(asyncio.create_task(feed.run()))
        if not bare:
            tasks.append(asyncio.create_task(verdicts.run(engine)))
        if fleet is not None and fleet.licence is not None:
            tasks.append(asyncio.create_task(_licence_loop(fleet)))
            tasks.append(asyncio.create_task(fleet.phones.run()))
            if deposits is not None and gate is not None:
                # Le dépôt par le relais (conception 2026-12-13-depot-par-le-relais).
                from nas_agent.relaypull import RelayDrop

                drop = RelayDrop(settings.data_dir, fleet.licence, deposits, gate)
                tasks.append(asyncio.create_task(drop.run()))
        # L'adresse de dépôt d'un hub, sur son port interne : la console seule la joint, et la
        # relaie en HTTPS aux releveurs (plan 2026-12-08-bloc-1, décision 2).
        depot = None
        depot_task = None
        if deposits is not None and fleet is not None:
            depot = _DepositServer(
                uvicorn.Config(
                    deposit_app(
                        deposits,
                        fleet.history_for,
                        on_outcome=fleet.order_outcome,
                        licence=fleet.licence,
                        gate=gate,
                    ),
                    host=settings.bind_host,
                    port=settings.deposit_port,
                    # Même processus que l'agent : ne pas régler le journal de uvicorn pour tous
                    # (le hub n'écrivait plus « Application startup complete »), ni noter chaque
                    # dépôt et l'adresse d'où il vient.
                    log_config=None,
                    log_level=None,
                    access_log=False,
                    proxy_headers=False,
                    server_header=False,
                    limit_concurrency=64,
                    h11_max_incomplete_event_size=16 * 1024,
                )
            )
            depot_task = asyncio.create_task(depot.serve())
            # Prêt avant que l'agent ne serve : la console relaie dès son premier dépôt.
            for _ in range(200):
                if depot.started or depot_task.done():
                    break
                await asyncio.sleep(0.025)
            if depot_task.done():
                depot_task.result()  # un port déjà pris arrête le démarrage, et le dit
        try:
            async with mcp.run():
                if fleet is not None:
                    await fleet.start()
                try:
                    yield
                finally:
                    if fleet is not None:
                        await fleet.stop()
        finally:
            if depot is not None and depot_task is not None:
                depot.should_exit = True
                with suppress(asyncio.CancelledError):
                    await depot_task
            for task in tasks:
                task.cancel()
            for task in tasks:
                with suppress(asyncio.CancelledError):
                    await task

    app = create_app(settings, engine, catalog, authenticator, mcp_app=mcp, lifespan=lifespan)
    limits = settings.limits
    lockout = Lockout(limits.auth_failures, limits.auth_window_s, limits.lockout_s)
    if relay is not None:
        from nas_agent.relay.direct import add_direct_routes

        add_direct_routes(app, relay, settings, audit, lockout)
    if settings.console_token_file is not None:
        add_setup_status(app, authenticator, settings.trusted_proxies, hub=settings.hub)
    if fleet is not None:
        add_fleet_routes(app, fleet, authenticator, settings.trusted_proxies)
        # Avant toute autre route : /nas/<id>/… appartient au NAS ajouté.
        app.router.routes.insert(0, MemberRoute(fleet))
    return Runtime(
        app=app,
        engine=engine,
        tokens=tokens,
        audit=audit,
        history=history,
        relay=relay,
        notify=notify,
        conn=conn,
        fleet=fleet,
        deposit_store=deposits,
        sampler=sampler,
        licence=fleet.licence if fleet is not None else None,
        gate=gate,
    )
