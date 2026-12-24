"""Les ordres signés, au hub (conception 2026-12-11-ecritures-ordre-signe, sections 6 et 7).

La console prépare un ordre ici ; la clé d'accès de l'administrateur en signe le SHA-256 ; le hub
refait les vérifications du NAS avec les mêmes fonctions (`nas_agent.releveur.releveur`) et son
heure, refuse aussitôt une clé retirée de la console, et garde l'ordre en attente jusqu'au dépôt
suivant de chaque NAS visé. Le hub ne décide rien : le NAS vérifie tout à nouveau, avec ce que dit
son propre texte. Seul le jeton de la console prépare et envoie des ordres.
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
import secrets
import time
from typing import TYPE_CHECKING, Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from nas_agent.catalog.ops.checks_base import minutes_text
from nas_agent.engine import OpError
from nas_agent.i18n import Lang, say
from nas_agent.releveur import protocol as rv
from nas_agent.tokens import Principal

if TYPE_CHECKING:
    from nas_agent.fleet import Fleet

log = logging.getLogger("nas_agent.orders")

ORDER_TTL_S = 600
# Ce que le hub lit pour préparer un ordre : les versions proposées et l'état des accès.
READER = Principal(
    token_id="orders",  # noqa: S106 - un nom, pas un secret
    label="signed orders",
    scopes=frozenset({"system:read", "security:read"}),
)
_NAS = r"^[0-9a-f]{8}$"


class PrepareBody(BaseModel):
    """L'action, les NAS visés et ses précisions : le service à fermer, les paquets (tous ceux
    qui ont une mise à jour, sinon), les avertissements de DSM acceptés."""

    model_config = ConfigDict(extra="forbid")
    act: Literal[
        "access.close",
        "access.open",
        "containers.restart",
        "packages.update",
        "dsm.update",
        "rights.change",
    ]
    nas: list[Annotated[str, Field(pattern=_NAS)]] = Field(min_length=1, max_length=64)
    service: Literal["ssh", "telnet"] | None = None
    # Combien de temps SSH reste ouvert (conception 2026-12-22-ouvrir-ssh) : `rv.OPEN_MINUTES`.
    minutes: Literal[15, 60, 240] | None = None
    # Le conteneur à redémarrer (conception 2026-12-23-pour-la-0.7.0) : son nom, tel que lu.
    container: Annotated[str, Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$")] | None = None
    # Tous les droits voulus sur ce NAS (section 7) : ce qui n'y est pas est retiré.
    rights: list[Annotated[str, Field(max_length=32)]] | None = Field(
        default=None, max_length=len(rv.RIGHTS)
    )
    packages: list[Annotated[str, Field(min_length=1, max_length=128)]] | None = Field(
        default=None, max_length=64
    )
    ack: list[Annotated[str, Field(min_length=1, max_length=64)]] = Field(
        default_factory=list, max_length=32
    )


class Assertion(BaseModel):
    """Ce que rend la clé d'accès, en base64url sans bourrage."""

    model_config = ConfigDict(extra="forbid")
    id: str = Field(max_length=1400)
    cd: str = Field(max_length=8192)
    ad: str = Field(max_length=8192)
    sig: str = Field(max_length=1024)


class SubmitBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    order: str = Field(min_length=2, max_length=rv.MAX_ORDER)
    asr: Assertion


class _Refused(Exception):
    """Cet ordre n'a pas lieu d'être pour ce NAS : la raison, dite avant toute signature."""


async def _args(fleet: Fleet, member_id: str, body: PrepareBody) -> Any:
    """L'argument de l'ordre pour ce NAS, tiré de son dernier relevé ; None : rien à faire."""
    runtime = fleet.runtimes().get(member_id)
    if runtime is None:
        raise LookupError("not running")

    async def read(op: str) -> dict[str, Any]:
        env = await runtime.engine.run(op, {}, READER, channel="internal", client_ip=None)
        return env.data

    if body.act == "access.close":
        data = await read("security.settings")
        enabled = (
            (data.get("ssh") or {}).get("enabled")
            if body.service == "ssh"
            else (data.get("telnet_enabled"))
        )
        # Inconnu : fermer reste sans danger ; déjà fermé : rien à faire.
        return None if enabled is False else body.service
    if body.act == "access.open":
        ssh = (await read("security.settings")).get("ssh") or {}
        if ssh.get("enabled") and not ssh.get("closes_at"):
            # Ouvert dans DSM : le NAS refuserait, ce n'est pas à lui de le refermer.
            raise _Refused("already_open")
        return ["ssh", body.minutes]
    if body.act == "containers.restart":
        rows = (await read("containers.list")).get("containers") or []
        found = next((c for c in rows if c.get("name") == body.container), None)
        if found is None or not found.get("id"):
            raise _Refused("container_gone")
        if found.get("own"):
            raise _Refused("own_container")
        return [found["id"], found["name"]]
    if body.act == "rights.change":
        have, waiting = fleet.deposits.rights(member_id)
        wanted = [r for r in rv.RIGHTS if r in (body.rights or [])]
        return None if set(wanted) == have | set(waiting) else wanted
    if body.act == "dsm.update":
        # La mise à jour dans la même version majeure, celle que Synology propose au NAS ; une
        # nouvelle version majeure n'est pas une action de la v1.
        data = await read("dsm.update")
        version = data.get("update_version")
        return version if data.get("update_available") and version else None
    data = await read("packages.list")
    wanted = set(body.packages) if body.packages is not None else None
    # Le NAS s'arrête au premier échec : ce qui vient d'échouer passe en dernier, pour ne plus
    # empêcher les autres d'être mis à jour.
    failed = fleet.deposits.failed_packages(member_id) if fleet.deposits else frozenset()
    found = sorted(
        [p["id"], p["available_version"]]
        for p in data.get("packages", [])
        if p.get("update_available")
        and p.get("id")
        and p.get("available_version")
        and (wanted is None or p["id"] in wanted)
    )
    return sorted(found, key=lambda p: p[0] in failed) or None


async def prepare(fleet: Fleet, body: PrepareBody, now: float) -> dict[str, Any]:
    """L'ordre canonique à signer, son défi, ce qu'il fera sur chaque NAS et ceux qu'il laisse."""
    if body.act == "access.close" and body.service is None:
        raise OpError("service_required", 400, "Say which service to close: ssh or telnet.")
    if body.act == "access.open":
        if body.minutes is None:
            raise OpError("minutes_required", 400, "Say for how long: 15, 60 or 240 minutes.")
        if len(set(body.nas)) != 1:
            raise OpError("one_nas", 400, "SSH opens on a single NAS per order.")
    if body.act == "containers.restart":
        if body.container is None:
            raise OpError("container_required", 400, "Say which container to restart.")
        if len(set(body.nas)) != 1:
            raise OpError("one_nas", 400, "A container restarts on a single NAS per order.")
    if body.act == "rights.change":
        wanted = [r for r in rv.RIGHTS if r in (body.rights or [])]
        if body.rights is None or len(wanted) != len(body.rights):
            raise OpError("rights_required", 400, "Say every right this NAS should have, once.")
        if "access.open" in wanted and "access.close" not in wanted:
            raise OpError("open_needs_close", 400, "Opening SSH comes with closing it.")
        if len(set(body.nas)) != 1:
            raise OpError("one_nas", 400, "Rights change on a single NAS per order.")
    store = fleet.deposits
    args: dict[str, Any] = {}
    refused: list[dict[str, str]] = []
    for nas in dict.fromkeys(body.nas):
        if nas not in fleet.members or store is None:
            refused.append({"nas": nas, "reason": "not_found"})
            continue
        writer = store.writer(nas)
        if writer is None:
            refused.append({"nas": nas, "reason": "not_writer"})
            continue
        if body.act not in writer[0]:
            refused.append({"nas": nas, "reason": "not_allowed"})
            continue
        if fleet.licence is None or nas not in fleet.licence.granted():
            # Pas de place aux actions pour ce NAS : il refuserait l'ordre (licence).
            refused.append({"nas": nas, "reason": "licence"})
            continue
        try:
            arg = await _args(fleet, nas, body)
        except _Refused as e:
            refused.append({"nas": nas, "reason": str(e)})
            continue
        except Exception:  # un NAS sans relevé lisible ne fait pas tomber les autres
            refused.append({"nas": nas, "reason": "no_survey"})
            continue
        if arg is None:
            refused.append({"nas": nas, "reason": "nothing_to_do"})
            continue
        args[nas] = arg
    if not args:
        return {"order": None, "challenge": None, "plan": [], "refused": refused}
    order = {
        "v": 1,
        "nas": list(args),
        "act": body.act,
        "args": args,
        "ack": sorted(set(body.ack)),
        "nonce": rv.b64e(secrets.token_bytes(16)),
        "nb": int(now),
        "na": int(now) + ORDER_TTL_S,
    }
    raw = rv.canon(order)
    return {
        "order": raw.decode("utf-8"),
        "challenge": rv.b64e(hashlib.sha256(raw).digest()),
        "plan": [{"nas": nas, "args": arg} for nas, arg in args.items()],
        "refused": refused,
    }


def submit(
    fleet: Fleet, body: SubmitBody, principal: Principal, ip: str, now: float
) -> dict[str, Any]:
    """Les vérifications 2 à 9 pour chaque NAS visé, avec ses actions et ses clés ; une clé
    retirée de la console est refusée ; puis l'ordre attend le dépôt suivant de chaque NAS."""
    store = fleet.deposits
    raw = body.order.encode("utf-8")
    try:
        order = json.loads(raw)
        targets = order["nas"] if isinstance(order, dict) else None
        canonical = rv.canon(order) == raw
    except (ValueError, KeyError, TypeError):
        targets, canonical = None, False
    if store is None or not canonical or not isinstance(targets, list) or not targets:
        raise OpError("bad_order", 400, "This is not an order prepared by this hub.")
    order_id = rv.order_id(raw)
    if store.order_known(order_id):
        raise OpError("replayed_order", 409, "This order was already sent.")
    asr = body.asr.model_dump()
    queued: list[str] = []
    refused: list[dict[str, str]] = []
    states: dict[str, tuple[str, str | None]] = {}
    signer: str | None = None
    for nas in dict.fromkeys(t for t in targets if isinstance(t, str)):
        writer = store.writer(nas) if nas in fleet.members else None
        if writer is None:
            reason = "not_found" if nas not in fleet.members else "not_writer"
        else:
            allow, keys = writer
            reason, _order, key = rv.check_order(raw, asr, nas, allow, keys, now, set())
            if not reason and key is not None and store.is_revoked(keys[key][2]):
                reason = "revoked"
        if reason:
            refused.append({"nas": nas, "reason": reason})
            states[nas] = ("refused", reason)
        else:
            queued.append(nas)
            states[nas] = ("queued", None)
            signer = rv.b64e(keys[key][2]) if key is not None else signer
    if queued:
        store.add_order(
            order_id,
            body.order,
            json.dumps(asr),
            str(order.get("act")),
            float(order["na"]),
            states,
            key=signer,
        )
    fleet.audit.record(
        channel="rest",
        op="agent.orders.submit",
        token_id=principal.token_id,
        client_ip=ip,
        outcome="ok" if queued else "denied",
        params={"id": order_id[:16], "act": order.get("act"), "queued": queued, "refused": refused},
    )
    return {"id": order_id, "queued": queued, "refused": refused}


def recent(fleet: Fleet, limit: int = 50) -> list[dict[str, Any]]:
    return fleet.deposits.recent_orders(limit) if fleet.deposits is not None else []


# Les issues, dites à l'administrateur : alertes du moteur (la console a les siennes, en anglais
# et en français aussi, `console/src/lib/agents/orders.ts`).

ACT_NAMES = {
    "access.close": ("la fermeture d'un accès", "closing access"),
    "access.open": ("l'ouverture de SSH", "opening SSH"),
    "containers.restart": ("le redémarrage d'un conteneur", "the container restart"),
    "rights.change": ("le changement des droits", "the change of rights"),
    "packages.update": ("la mise à jour des paquets", "the package update"),
    "dsm.update": ("la mise à jour de DSM", "the DSM update"),
}

REASONS: dict[str, tuple[str, str]] = {
    "format": ("l'ordre est mal formé", "the order is malformed"),
    "nas": ("l'ordre ne vise pas ce NAS", "the order does not name this NAS"),
    "action": (
        "le texte de ce NAS ne permet pas cette action",
        "this NAS's text does not allow this action",
    ),
    "time": (
        "l'horloge du NAS est décalée de plus de cinq minutes, ou l'ordre a expiré",
        "the NAS clock is more than five minutes off, or the order expired",
    ),
    "replay": ("cet ordre a déjà servi", "this order was already used"),
    "key": ("le texte de ce NAS n'a aucune clé d'accès", "this NAS's text has no passkey"),
    "signature": (
        "la signature n'est d'aucune clé du texte de ce NAS",
        "the signature is from no key in this NAS's text",
    ),
    "authenticator": (
        "la clé d'accès n'a pas vérifié la personne, ou vient d'une autre console",
        "the passkey did not verify the person, or comes from another console",
    ),
    "client": ("la signature ne porte pas sur cet ordre", "the signature is not for this order"),
    "crypto": (
        "le Python de ce NAS ne peut pas vérifier une signature",
        "this NAS's Python cannot verify a signature",
    ),
    "busy": (
        "une autre action tourne encore sur ce NAS",
        "another action is still running on this NAS",
    ),
    "revoked": (
        "cette clé d'accès a été retirée de la console",
        "this passkey was removed from the console",
    ),
    "not_offered": (
        "Synology ne propose pas cette version à ce NAS",
        "Synology does not offer this version to this NAS",
    ),
    "timeout": ("l'action n'a pas fini à temps", "the action did not finish in time"),
    "version": (
        "la version installée n'est pas celle de l'ordre",
        "the installed version is not the ordered one",
    ),
    "no_reboot": (
        "le NAS n'a pas redémarré six heures après le début de la mise à jour",
        "the NAS did not restart within six hours of the start of the update",
    ),
    "still_open": (
        "l'accès est toujours ouvert après l'ordre",
        "access is still open after the order",
    ),
    "already_open": (
        "SSH est déjà ouvert dans DSM, le NAS ne le refermera pas à votre place",
        "SSH is already open in DSM, the NAS will not close it for you",
    ),
    "still_closed": (
        "SSH est toujours fermé après l'ordre",
        "SSH is still closed after the order",
    ),
    "container_gone": (
        "ce conteneur n'existe plus, ou a été recréé depuis le dernier relevé",
        "this container is gone, or was recreated since the last reading",
    ),
    "own_container": (
        "ce conteneur fait partie de Fulmar, qui ne se redémarre pas lui-même",
        "this container is part of Fulmar, which does not restart itself",
    ),
    "not_running": (
        "le conteneur ne tourne pas une minute après son redémarrage",
        "the container is not running a minute after its restart",
    ),
    "dsm": ("DSM a refusé l'appel", "DSM refused the call"),
    "reread": (
        "DSM n'a pas pu relire l'état après l'action",
        "DSM could not read back the state after the action",
    ),
    "unsupported": ("action inconnue de ce releveur", "action unknown to this releveur"),
    "error": ("erreur inattendue du releveur", "unexpected releveur error"),
    "memory": ("le NAS n'a pas pu retenir l'ordre", "the NAS could not remember the order"),
}


def reason_text(reason: str, lang: Lang) -> str:
    """Une raison dite en phrase. Une précision suit les deux-points : le paquet en cause, ou,
    pour un avertissement de DSM (`warning:<code>:<texte>`), son code et ce qu'il dit."""
    base, _, arg = reason.partition(":")
    if base == "warning":
        code, _, why = arg.partition(":")
        said = f"{code}: {why}" if why else code
        return say(
            lang,
            fr=f"DSM avertit avant l'action ({said}) : à accepter en signant à nouveau",
            en=f"DSM warns before the action ({said}): accept it by signing again",
        )
    if base == "licence":
        # Le jeton du jour (conception 2026-12-12-actions-payantes, section 4).
        fr, en = {
            "nas": (
                "le jeton du jour ne nomme pas ce NAS : pas de place pour lui dans l'abonnement",
                "today's token does not name this NAS: no place for it in the plan",
            ),
            "time": (
                "le jeton du jour a expiré : le hub n'a plus de nouvelles de Cape Pebble depuis "
                "quatorze jours, ou l'horloge du NAS est fausse",
                "today's token has expired: the hub has not heard from Cape Pebble for fourteen "
                "days, or the NAS clock is wrong",
            ),
        }.get(
            arg,
            (
                "aucun jeton valable : les actions viennent avec Perso ou Pro",
                "no valid token: actions come with Personal or Pro",
            ),
        )
        return say(lang, fr=fr, en=en)
    if base == "blocked":
        return say(
            lang,
            fr="DSM refuse l'action" + (f" : {arg}" if arg else ""),
            en="DSM refuses the action" + (f": {arg}" if arg else ""),
        )
    fr, en = REASONS.get(base, (reason, reason) if not arg else (base, base))
    text = say(lang, fr=fr, en=en)
    return f"{text} ({arg})" if arg and base in REASONS else text


_OPENED = re.compile(r"^open:([0-9]{1,11}):([0-9]{1,5})$")


def _opened_event(detail: str, lang: Lang, now: float) -> dict[str, Any] | None:
    """Une porte qui s'ouvre se dit, même à celui qui l'a demandée (conception
    2026-12-22-ouvrir-ssh) ; rien quand elle se referme ou se prolonge."""
    said = _OPENED.match(detail)
    if said is None:
        return None
    left = minutes_text((int(said.group(1)) - now) / 60, lang)
    port = said.group(2)
    return {
        "key": "order:access.open",
        "kind": "order",
        "id": "order",
        "title": say(lang, fr="SSH ouvert par un ordre signé", en="SSH opened by a signed order"),
        "from": "sent",
        "to": "done",
        "level": "notice",
        "ring": True,
        "observed": say(
            lang,
            fr=f"Port {port} ; le NAS le referme lui-même dans {left}.",
            en=f"Port {port}; the NAS closes it by itself in {left}.",
        ),
        "advice": None,
    }


# Ce que chaque droit permet, dit à qui reçoit l'alerte.
RIGHT_NAMES: dict[str, tuple[str, str]] = {
    "access.close": ("fermer SSH ou Telnet", "turn SSH or Telnet off"),
    "access.open": ("ouvrir SSH pour un temps", "open SSH for a while"),
    "containers.restart": ("redémarrer un conteneur", "restart a container"),
    "packages.update": ("mettre à jour les paquets", "update packages"),
    "dsm.update": ("mettre à jour DSM", "update DSM"),
    "rights.change": ("changer les droits de ce NAS", "change the rights of this NAS"),
    "folders.read": ("lire le poids des dossiers", "read folder sizes"),
}
_ADDED = re.compile(r"^rights:([0-9]{1,11}):([a-z.,]{1,180})$")


def _rights_event(detail: str, lang: Lang, now: float) -> dict[str, Any] | None:
    """Un droit de plus se dit, même à qui l'a demandé, un jour avant de valoir ; retirer un droit
    ne se dit pas."""
    said = _ADDED.match(detail)
    if said is None:
        return None
    hours = max(1, round((int(said.group(1)) - now) / 3600))
    index = 0 if lang == "fr" else 1
    names = ", ".join(RIGHT_NAMES[r][index] for r in said.group(2).split(",") if r in RIGHT_NAMES)
    return {
        "key": "order:rights.change",
        "kind": "order",
        "id": "order",
        "title": say(
            lang,
            fr=f"Des droits de plus sur ce NAS dans {hours} h",
            en=f"More rights on this NAS in {hours} h",
        ),
        "from": "sent",
        "to": "done",
        "level": "warning",
        "ring": True,
        "observed": say(
            lang,
            fr=f"Demandé par un ordre signé : {names}.",
            en=f"Asked by a signed order: {names}.",
        ),
        "advice": say(
            lang,
            fr="Ce n'est pas vous ? Annulez dans les réglages de ce NAS, ou désactivez la tâche "
            "« Fulmar » dans le Planificateur de tâches de DSM.",
            en="Not you? Cancel it in the settings of this NAS, or disable the “Fulmar” task in "
            "DSM's Task Scheduler.",
        ),
    }


def outcome_event(
    act: str, state: str, code: int | None, detail: str, lang: Lang, now: float | None = None
) -> dict[str, Any] | None:
    """L'alerte d'une issue rendue par un NAS : un échec (grave) ou un refus (à surveiller), et
    SSH qui s'ouvre ; rien pour une autre action en cours ou faite."""
    if act == "access.open" and state == "done":
        return _opened_event(detail, lang, time.time() if now is None else now)
    if act == "rights.change" and state == "done":
        return _rights_event(detail, lang, time.time() if now is None else now)
    if state not in ("failed", "refused"):
        return None
    fr_act, en_act = ACT_NAMES.get(act, (act, act))
    title = say(
        lang,
        fr=f"Ordre signé : {fr_act} a échoué"
        if state == "failed"
        else f"Ordre signé refusé par le NAS : {fr_act}",
        en=f"Signed order: {en_act} failed"
        if state == "failed"
        else f"Signed order refused by the NAS: {en_act}",
    )
    observed = reason_text(detail, lang) if detail else ""
    if act == "access.open" and detail == "still_open":
        title = say(
            lang, fr="SSH ne s'est pas refermé à l'heure", en="SSH did not close at its time"
        )
        observed = say(
            lang,
            fr="Le NAS réessaie chaque minute ; pour ne pas attendre, coupez SSH dans DSM",
            en="The NAS tries again every minute; to not wait, turn SSH off in DSM",
        )
    if code is not None:
        observed = f"{observed} (DSM {code})".strip()
    return {
        "key": f"order:{act}",
        "kind": "order",
        "id": "order",
        "title": title,
        "from": "sent",
        "to": state,
        "level": "critical" if state == "failed" else "warning",
        "ring": True,
        "observed": observed or None,
        "advice": None,
    }
