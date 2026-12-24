"""L'adresse de dépôt : la seule que voient les releveurs (`POST /v1/survey`, `/v1/vitals`), et
d'où leur chargeur prend le programme (`GET /v1/program/<empreinte>`, texte 0.4.0).

Elle tourne sur son propre port, avec son propre certificat, épinglé dans le texte collé
(`nas_agent.deposit.cert`). Le programme est public et sans secret : la route ne demande rien, et
ne sert que des octets dont le SHA-256 est l'empreinte demandée, celle que le NAS a dans son texte.
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
import time
import zlib
from collections.abc import Callable
from datetime import UTC, datetime
from importlib.resources import files
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, Response

from nas_agent.deposit.model import MAX_COMPRESSED, MAX_RAW, Invalid, Vitals, parse
from nas_agent.deposit.store import DepositStore
from nas_agent.history import HistoryStore
from nas_agent.licence import Licence

log = logging.getLogger("nas_agent.deposit")

_SECRET = re.compile(r"^Fulmar ([0-9a-f]{64})$")
_TOKEN = re.compile(r"^[A-Za-z0-9_-]{32,64}$")
_SHA = re.compile(r"^[0-9a-f]{64}$")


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


class DepositGate:
    """La porte des dépôts, la même pour un dépôt direct et pour un dépôt par le relais
    (conception 2026-12-13-depot-par-le-relais) : lire, vérifier, garder, puis la réponse
    (ordres en attente, mise à jour proposée)."""

    def __init__(
        self,
        store: DepositStore,
        history_for: Callable[[str], HistoryStore | None],
        *,
        clock: Callable[[], float] = time.time,
        on_outcome: Callable[[str, str, str, int | None, str], None] | None = None,
        licence: Licence | None = None,
    ):
        self.store = store
        self.history_for = history_for
        self.clock = clock
        self.on_outcome = on_outcome
        self.licence = licence
        # Un seul dépôt en cours par NAS et par sorte : un NAS pris ne multiplie pas les décodages.
        self.busy: set[tuple[str, str]] = set()

    def refused(self, member: str, kind: str, status: int, reason: str = "") -> int:
        """Un dépôt illisible ou trop gros se voit : gardé pour la console, et au journal. Rien de
        ce qu'a envoyé le NAS n'entre dans le message : `reason` est le contrôle du hub qui a
        échoué (une étiquette à nous, retour d'essai du 2026-12-21)."""
        self.store.refuse(member, kind, status)
        log.warning(
            "Deposit refused: member=%s kind=%s status=%d%s",
            member,
            kind,
            status,
            f" reason={reason}" if reason else "",
        )
        return status

    def process(
        self,
        member: str,
        kind: str,
        body: bytes,
        *,
        received: float | None = None,
        last: bool = True,
    ) -> tuple[int, dict[str, Any] | None]:
        """Un dépôt compressé d'un NAS déjà reconnu : son statut, et la réponse à lui rendre.
        `received` : l'heure où le relais l'a reçu, quand il a attendu. `last` : faux pour un
        dépôt que d'autres du même NAS suivent dans la même relève ; la réponse attend le dernier,
        le seul que le NAS lira."""
        store = self.store
        if len(body) > MAX_COMPRESSED[kind]:
            return self.refused(member, kind, 413), None
        try:
            got = parse(kind, json.loads(gunzip(body, MAX_RAW[kind])))
        except TooLarge:
            return self.refused(member, kind, 413), None
        except Invalid as err:
            return self.refused(member, kind, 400, str(err).removeprefix("Invalid deposit: ")), None
        except ValueError:
            return self.refused(member, kind, 400, "json"), None
        except RecursionError:
            return self.refused(member, kind, 400, "too deep"), None
        except zlib.error:
            return self.refused(member, kind, 400, "gzip"), None
        status = store.accept(member, got, received)
        if status == 204 and isinstance(got, Vitals):
            history = self.history_for(member)
            if history is not None:
                now = self.clock() if received is None else received
                for age, values in got.samples:
                    if values:
                        history.record(datetime.fromtimestamp(now - age, UTC), values)
            # Les issues des ordres signés : gardées, et une alerte pour un échec ou un refus.
            for order_id, state, code, detail in got.outcomes:
                if store.outcome(member, order_id, state, code, detail) and self.on_outcome:
                    self.on_outcome(member, order_id, state, code, detail)
        if status == 204 and last:
            # Les ordres en attente partent en réponse, au releveur qui tourne le texte collé.
            orders = store.deliver(member, got.text)
            # La mise à jour proposée à ce NAS, tant qu'il ne la tourne pas (conception
            # 2026-12-13-mise-a-jour-signee) : signée par Cape Pebble et par ce hub.
            offer = store.update_for(member)
            # « Revérifier maintenant » (2026-12-21) : joint aux constantes ; un relevé complet
            # arrivé entre-temps l'efface.
            again = store.take_again(member) and isinstance(got, Vitals)
            # Le poids des dossiers (conception 2026-12-23-pour-la-0.7.0, section 8).
            scan = store.folders.hear(member, got.folders) if isinstance(got, Vitals) else None
            if orders or offer or again or scan:
                answer: dict[str, Any] = {"o": orders}
                if scan:
                    answer["f"] = scan
                if again:
                    answer["s"] = 1
                if orders:
                    # Le jeton du jour part avec les ordres : sans lui, le NAS n'en lit aucun.
                    token = self.licence.token_for_answer() if self.licence is not None else None
                    if token:
                        answer["licence"] = token
                if offer:
                    answer.update(offer)
                return 200, answer
        return status, None


def deposit_app(
    store: DepositStore,
    history_for: Callable[[str], HistoryStore | None],
    *,
    clock: Callable[[], float] = time.time,
    published: Path | None = None,
    on_outcome: Callable[[str, str, str, int | None, str], None] | None = None,
    licence: Licence | None = None,
    gate: DepositGate | None = None,
) -> FastAPI:
    """`published` : les programmes des versions publiées depuis la 0.4.0, nommés
    `<empreinte>.py`, pour qu'un NAS au texte ancien reprenne le sien s'il a perdu sa copie.
    `licence` : la licence des actions du hub, qui garde les programmes des actions signés et le
    jeton du jour joint aux ordres (conception 2026-12-12-actions-payantes). `gate` : la porte
    des dépôts, partagée avec la relève du relais."""
    app = FastAPI(openapi_url=None, docs_url=None, redoc_url=None)
    shelf = (
        published if published is not None else Path(str(files("nas_agent.releveur") / "published"))
    )
    gate = gate or DepositGate(
        store, history_for, clock=clock, on_outcome=on_outcome, licence=licence
    )

    @app.get("/v1/program/{sha}")
    async def serve_program(sha: str) -> Response:
        from nas_agent.releveur.text import program, program_fingerprint

        if not _SHA.match(sha):
            return Response(status_code=404)
        if sha == program_fingerprint():
            body = program()
        elif licence is not None and (signed := licence.program(sha)) is not None:
            body = signed
        else:
            try:
                body = (shelf / f"{sha}.py").read_bytes()
            except OSError:
                return Response(status_code=404)
            if hashlib.sha256(body).hexdigest() != sha:
                log.warning("Published program does not match its name: %s", sha)
                return Response(status_code=404)
        return Response(body, media_type="text/x-python", headers={"Cache-Control": "no-store"})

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
        if store.ready(member, kind) != 204 or (member, kind) in gate.busy:
            return Response(status_code=429)
        declared = request.headers.get("content-length", "")
        if declared.isdigit() and int(declared) > MAX_COMPRESSED[kind]:
            return Response(status_code=gate.refused(member, kind, 413))
        gate.busy.add((member, kind))
        try:
            body = bytearray()
            async for chunk in request.stream():
                body += chunk
                if len(body) > MAX_COMPRESSED[kind]:
                    return Response(status_code=gate.refused(member, kind, 413))
            status, answer = gate.process(member, kind, bytes(body))
        finally:
            gate.busy.discard((member, kind))
        if answer is not None:
            return JSONResponse(answer)
        return Response(status_code=status)

    return app
