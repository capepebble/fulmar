"""Le projet du moteur (conception 2026-11-25) : le jeton de la console et l'état d'installation.

Dans le projet Compose du moteur, l'agent crée seul le jeton de la console et l'écrit dans un
volume qu'elle lit. Il n'y a plus rien à enrôler : le moteur ne se connecte à aucun DSM, chaque
NAS se relie par le releveur (bloc 1 du 2026-12-08). L'enrôlement par mot de passe est retiré.
"""

from __future__ import annotations

import ipaddress
import os
from collections.abc import Iterable
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Request

from nas_agent.auth import Authenticator
from nas_agent.engine import OpError
from nas_agent.tokens import Principal, TokenStore

# Les droits de la console : lecture, contrôles, téléphones, le parc et l'installation.
CONSOLE_SCOPES: frozenset[str] = frozenset(
    {
        "system:read",
        "storage:read",
        "backup:read",
        "security:read",
        "personal:read",
        "audit:checks",
        "devices:pair",
        "agent:setup",
        "fleet:manage",
    }
)
# Le jeton de la console pour un NAS ajouté au hub (conception 2026-11-26) : la lecture et les
# téléphones de ce NAS, sans l'installation ni le parc, qui restent au hub.
MEMBER_SCOPES: frozenset[str] = CONSOLE_SCOPES - {"agent:setup", "fleet:manage"}
CONSOLE_LABEL = "console-projet"


def is_console(principal: Principal) -> bool:
    """Le jeton de la console du projet : le seul qui prépare et envoie des ordres signés (un
    jeton d'API ou le MCP n'a pas de clé d'accès, conception 2026-12-11-ecritures-ordre-signe)."""
    return principal.label == CONSOLE_LABEL and "fleet:manage" in principal.scopes


# Dix ans : le jeton vit avec le projet ; révoqué ou perdu, il est remplacé au démarrage.
CONSOLE_TTL_DAYS = 3650


# Le jeton de la console


def _probe_ip(cidrs: list[str]) -> str:
    """Une adresse du réseau du projet, pour éprouver le jeton comme la console le présentera."""
    for cidr in cidrs:
        net = ipaddress.ip_network(cidr, strict=False)
        return str(next(iter(net.hosts()), net.network_address))
    return "127.0.0.1"


def _networks(cidrs: Iterable[str]) -> frozenset[str]:
    return frozenset(str(ipaddress.ip_network(c, strict=False)) for c in cidrs)


def _cidrs_of(tokens: TokenStore, token_id: str) -> tuple[str, ...]:
    """Les réseaux d'un jeton : un jeton bâti pour un autre réseau que celui du projet (un
    sous-réseau entier, avant le 2026-12-08) est remplacé."""
    for info in tokens.list():
        if info.id == token_id:
            return info.cidrs
    return ()


def write_private(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.unlink(missing_ok=True)
    fd = os.open(tmp, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "w") as fh:
        fh.write(text)
        # Sur le disque avant de remplacer l'ancien : une coupure de courant laissait sinon un
        # fichier vide, et un NAS dont la fiche est vide quitte le parc (revue du 2026-12-23).
        fh.flush()
        os.fsync(fh.fileno())
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def ensure_console_token(
    tokens: TokenStore,
    path: Path,
    cidrs: list[str],
    scopes: frozenset[str] = CONSOLE_SCOPES,
) -> bool:
    """Le fichier porte un jeton valide de la console ; sinon, en crée un. Vrai s'il est neuf.

    Un jeton aux droits d'une version précédente est remplacé : ajouter un droit à la console
    lui parvient au démarrage suivant.
    """
    raw = path.read_text().strip() if path.exists() else ""
    principal = tokens.authenticate(raw, _probe_ip(cidrs)) if raw else None
    if (
        principal is not None
        and principal.label == CONSOLE_LABEL
        and principal.scopes == scopes
        and _networks(_cidrs_of(tokens, principal.token_id)) == _networks(cidrs)
    ):
        return False
    # Un seul jeton de projet à la fois : celui d'un fichier perdu ne doit plus rien ouvrir.
    for info in tokens.list():
        if info.label == CONSOLE_LABEL and info.revoked_at is None:
            tokens.revoke(info.id)
    _info, new = tokens.create(CONSOLE_LABEL, scopes, ttl_days=CONSOLE_TTL_DAYS, cidrs=cidrs)
    write_private(path, new + "\n")
    return True


def add_setup_status(
    app: FastAPI, authenticator: Authenticator, trusted: list[str], *, hub: bool = False
) -> None:
    """La console lit qu'il n'y a rien à installer : un hub n'a pas de DSM à relier."""
    from nas_agent.auth import client_ip

    @app.get("/v1/setup", include_in_schema=False)
    async def status(request: Request) -> dict[str, Any]:
        peer = request.client.host if request.client else None
        principal = authenticator.authenticate(
            request.headers.get("authorization"),
            client_ip(peer, request.headers, trusted),
            "rest",
            "agent.setup",
        )
        if "agent:setup" not in principal.scopes:
            raise OpError("forbidden", 403, "This token may not read the setup.")
        return {"enrolled": True, "mode": "hub"} if hub else {"enrolled": True}
