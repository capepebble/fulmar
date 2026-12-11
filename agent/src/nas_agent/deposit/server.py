"""L'adresse de dépôt : la seule que voient les releveurs (`POST /v1/survey`, `/v1/vitals`).

Elle tourne sur son propre port, avec son propre certificat, épinglé dans le texte collé
(`nas_agent.deposit.cert`). Elle ne répond qu'un code : le releveur n'en lit pas plus.
"""

from __future__ import annotations

import json
import logging
import re
import time
import zlib
from collections.abc import Callable
from datetime import UTC, datetime

from fastapi import FastAPI, Request
from fastapi.responses import Response

from nas_agent.deposit.model import MAX_COMPRESSED, MAX_RAW, Invalid, Vitals, parse
from nas_agent.deposit.store import DepositStore
from nas_agent.history import HistoryStore

log = logging.getLogger("nas_agent.deposit")

_SECRET = re.compile(r"^Fulmar ([0-9a-f]{64})$")
_TOKEN = re.compile(r"^[A-Za-z0-9_-]{32,64}$")


class TooLarge(Exception):
    pass


def gunzip(data: bytes, limit: int) -> bytes:
    """Décompresse sans jamais dépasser `limit` octets : une bombe s'arrête là."""
    inflater = zlib.decompressobj(wbits=31)
    out = inflater.decompress(data, limit)
    if inflater.unconsumed_tail or len(out) > limit:
        raise TooLarge
    if not inflater.eof:
        raise ValueError("truncated")
    return out


def deposit_app(
    store: DepositStore,
    history_for: Callable[[str], HistoryStore | None],
    *,
    clock: Callable[[], float] = time.time,
) -> FastAPI:
    app = FastAPI(openapi_url=None, docs_url=None, redoc_url=None)
    # Un seul dépôt en cours par NAS et par sorte : un NAS pris ne multiplie pas les décodages.
    busy: set[tuple[str, str]] = set()

    def refused(member: str, kind: str, status: int) -> Response:
        """Un dépôt illisible ou trop gros se voit : gardé pour la console, et au journal. Rien de
        ce qu'a envoyé le NAS n'entre dans le message."""
        store.refuse(member, kind, status)
        log.warning("Deposit refused: member=%s kind=%s status=%d", member, kind, status)
        return Response(status_code=status)

    @app.post("/v1/{kind}")
    async def deposit(kind: str, request: Request) -> Response:
        if kind not in ("survey", "vitals"):
            return Response(status_code=404)
        auth = _SECRET.match(request.headers.get("authorization", ""))
        if auth is None:
            return Response(status_code=401)
        token = request.headers.get("fulmar-enroll")
        if token is not None and not _TOKEN.match(token):
            return Response(status_code=401)
        member, status = store.authenticate(auth.group(1), token)
        if member is None:
            return Response(status_code=status)
        if request.headers.get("content-encoding") != "gzip":
            return Response(status_code=415)
        if store.ready(member, kind) != 204 or (member, kind) in busy:
            return Response(status_code=429)
        declared = request.headers.get("content-length", "")
        if declared.isdigit() and int(declared) > MAX_COMPRESSED[kind]:
            return refused(member, kind, 413)
        busy.add((member, kind))
        try:
            body = bytearray()
            async for chunk in request.stream():
                body += chunk
                if len(body) > MAX_COMPRESSED[kind]:
                    return refused(member, kind, 413)
            try:
                got = parse(kind, json.loads(gunzip(bytes(body), MAX_RAW[kind])))
            except TooLarge:
                return refused(member, kind, 413)
            except (Invalid, ValueError, RecursionError, zlib.error):
                return refused(member, kind, 400)
            status = store.accept(member, got)
        finally:
            busy.discard((member, kind))
        if status == 204 and isinstance(got, Vitals):
            history = history_for(member)
            if history is not None:
                now = clock()
                for age, values in got.samples:
                    if values:
                        history.record(datetime.fromtimestamp(now - age, UTC), values)
        return Response(status_code=status)

    return app
