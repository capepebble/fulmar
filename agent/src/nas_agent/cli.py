"""Ligne de commande : nas-agent serve | ops | token … | audit … | relay … | notify … | releveur …

L'enrôlement par mot de passe (`enroll`) et la sonde de DSM (`probe`) sont retirés avec le compte
de l'agent (bloc 1 du 2026-12-08) : le moteur ne se connecte plus à aucun DSM."""

from __future__ import annotations

import argparse
import os
import sys
from collections.abc import Sequence
from pathlib import Path

from nas_agent import __version__
from nas_agent.audit import AuditLog
from nas_agent.config import (
    DEFAULT_DATA_DIR,
    ConfigError,
    Settings,
    drop_old_dsm_settings,
    load_settings,
)
from nas_agent.db import open_db, transaction
from nas_agent.tokens import KNOWN_SCOPES, TokenStore


def _data_dir(args: argparse.Namespace) -> Path:
    return Path(args.data_dir or os.environ.get("NAS_AGENT_DATA_DIR") or DEFAULT_DATA_DIR)


def _parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="nas-agent",
        description="Fulmar's engine: a hub that reads Synology NAS linked by the releveur.",
    )
    p.add_argument("--version", action="version", version=f"nas-agent {__version__}")
    p.add_argument("--data-dir", help="Data folder (default: $NAS_AGENT_DATA_DIR or /data).")
    sub = p.add_subparsers(dest="command", required=True)

    serve = sub.add_parser("serve", help="Run the hub (NAS_AGENT_HUB=1): REST and MCP API.")
    serve.add_argument("--fixtures", type=Path, help="Development: recorded answers.")
    sub.add_parser("ops", help="List the catalog operations.")

    token = sub.add_parser("token", help="Manage access tokens.").add_subparsers(
        dest="action", required=True
    )
    create = token.add_parser("create", help="Create a token (shown only once).")
    create.add_argument("--label", required=True)
    create.add_argument(
        "--scopes",
        required=True,
        help=f"Comma-separated scopes: {', '.join(sorted(KNOWN_SCOPES))}",
    )
    create.add_argument("--ttl-days", type=int, default=90)
    create.add_argument("--cidr", action="append", default=[], help="Allowed address range.")
    token.add_parser("list", help="List the tokens.")
    revoke = token.add_parser("revoke", help="Revoke a token.")
    revoke.add_argument("token_id")

    audit = sub.add_parser("audit", help="Call log.").add_subparsers(dest="action", required=True)
    audit.add_parser("verify", help="Verify the hash chain.")
    tail = audit.add_parser("tail", help="Latest entries.")
    tail.add_argument("-n", type=int, default=20)

    from nas_agent import relay

    # Le relais (téléphones) n'est là qu'avec son chiffrement (`relay.available()`).
    if relay.available():
        from nas_agent.relay import cli as relay_cli

        relay_cli.add_parser(sub)
    from nas_agent.notify import cli as notify_cli

    notify_cli.add_parser(sub)
    from nas_agent.releveur import cli as releveur_cli

    releveur_cli.add_parser(sub)
    return p


def main(argv: Sequence[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    data_dir = _data_dir(args)

    if args.command == "ops":
        from nas_agent.catalog.ops import build_catalog

        for op in build_catalog():
            flag = " (personal data)" if op.personal else ""
            print(f"{op.id:<26} {op.kind:<6} {op.scope:<14} /v1{op.path}{flag}")
        return 0

    if args.command == "serve":
        return _serve(data_dir, args.fixtures)

    if args.command == "relay":
        from nas_agent.relay import cli as relay_cli

        return relay_cli.run(args, data_dir)

    if args.command == "notify":
        from nas_agent.notify import cli as notify_cli

        return notify_cli.run(args, data_dir)

    if args.command == "releveur":
        from nas_agent.releveur import cli as releveur_cli

        return releveur_cli.run(args, data_dir)

    db_path = data_dir / "agent.db"
    if not db_path.exists() and not (args.command == "token" and args.action == "create"):
        print(f"Database missing: {db_path}. Wrong --data-dir?", file=sys.stderr)
        return 2
    conn = open_db(db_path)
    audit = AuditLog(conn)
    if args.command == "token":
        return _token(args, TokenStore(conn), audit)
    return _audit(args, audit)


_UVICORN = {
    "proxy_headers": False,
    "server_header": False,
    "log_level": "info",
    # Une ligne par requête de la console, toutes les minutes et pour chaque NAS, userait le disque
    # pour rien : les appels d'un outil sont déjà au journal de l'agent.
    "access_log": False,
    "limit_concurrency": 32,
    "h11_max_incomplete_event_size": 16 * 1024,
}


def server_options(settings: Settings) -> dict[str, object]:
    """Les réglages d'uvicorn. Un hub sert aussi ses NAS ajoutés, que la console lit chacun
    en une vingtaine de requêtes parallèles : la limite de connexions suit leur nombre."""
    options = dict(_UVICORN)
    if settings.console_token_file is not None:
        options["limit_concurrency"] = int(_UVICORN["limit_concurrency"]) * (1 + settings.fleet_max)
    return options


def _serve(data_dir: Path, fixtures: Path | None) -> int:
    import uvicorn

    from nas_agent.app_factory import build_runtime

    env = dict(os.environ, NAS_AGENT_DATA_DIR=str(data_dir))
    try:
        drop_old_dsm_settings(data_dir / "config.toml")
        settings = load_settings(data_dir / "config.toml", env)
        runtime = build_runtime(settings, fixtures=fixtures)
    except ConfigError as exc:
        print(f"Invalid configuration: {exc}", file=sys.stderr)
        return 2
    server = uvicorn.Server(
        uvicorn.Config(
            runtime.app,
            host=settings.bind_host,
            port=settings.bind_port,
            **server_options(settings),  # type: ignore[arg-type]
        )
    )
    server.run()
    runtime.close()
    return 0


def _token(args: argparse.Namespace, tokens: TokenStore, audit: AuditLog) -> int:
    if args.action == "create":
        scopes = [s.strip() for s in args.scopes.split(",") if s.strip()]
        try:
            # Le jeton et sa trace dans le journal existent ensemble ou pas du tout.
            with transaction(tokens.conn):
                info, raw = tokens.create(args.label, scopes, args.ttl_days, args.cidr)
                audit.record(
                    channel="cli",
                    op="token.create",
                    token_id=info.id,
                    client_ip=None,
                    outcome="ok",
                    params={"label": args.label, "scopes": ",".join(scopes)},
                )
        except ValueError as exc:
            print(f"Refused: {exc}", file=sys.stderr)
            return 2
        print(raw)
        print(
            f"Token {info.id} created, expires on {info.expires_at:%Y-%m-%d}. It will never be "
            "shown again: store it now.",
            file=sys.stderr,
        )
        return 0
    if args.action == "list":
        for t in tokens.list():
            state = "revoked" if t.revoked_at else f"expires {t.expires_at:%Y-%m-%d}"
            used = f"{t.last_used_at:%Y-%m-%d %H:%M}" if t.last_used_at else "never"
            print(
                f"{t.id}  {t.label:<20} {','.join(sorted(t.scopes)):<40} {state:<18} used: {used}"
            )
        return 0
    ok = tokens.revoke(args.token_id)
    audit.record(
        channel="cli",
        op="token.revoke",
        token_id=args.token_id,
        client_ip=None,
        outcome="ok" if ok else "error",
    )
    print("Revoked." if ok else "Unknown or already revoked token.", file=sys.stderr)
    return 0 if ok else 1


def _audit(args: argparse.Namespace, audit: AuditLog) -> int:
    if args.action == "verify":
        result = audit.verify()
        if result.ok:
            print(f"Chain intact: {result.checked} entries checked.")
            return 0
        print(
            f"Chain broken at entry {result.broken_at} ({result.checked} sound entries before it).",
            file=sys.stderr,
        )
        return 1
    for e in audit.tail(args.n):
        print(
            f"{e.seq:>6} {e.ts} {e.channel:<4} {e.outcome:<6} {e.op or '-':<24} "
            f"{e.code or '':<16} {e.token_id or '-'} {e.client_ip or '-'}"
        )
    return 0


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
