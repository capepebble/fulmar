"""La liste fermée des lectures du releveur, tirée du catalogue.

Le releveur ne fait que ces appels, écrits dans son texte : il n'en reçoit aucun du hub. Chaque
opération de lecture du catalogue y contribue ses appels, avec leurs paramètres fixes ou ceux de
ses valeurs par défaut ; une opération dont un paramètre est obligatoire ne peut pas être lue
d'avance et reste de côté (elle dira « non pris en charge » sur un NAS relié par le releveur).
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

from nas_agent.catalog.model import Catalog, DsmCall, Operation

# Toutes les 6 heures : deux lectures parlent au serveur de Synology, et la lecture SMART écrit
# dans la base de `diskutil` sur la partition système (vérifications du 2026-12-04).
SLOW_CALLS = frozenset(
    {
        "SYNO.Core.Upgrade.Server.check",
        "SYNO.Core.Package.Server.list",
        "SYNO.Storage.CGI.Smart.get_health_info",
    }
)


@dataclass(frozen=True)
class EachSpec:
    """Appel répété pour chaque élément d'une réponse précédente (`Each` du catalogue) ;
    `source` est le rang de l'appel source dans la liste."""

    source: int
    items: str
    key: str
    limit: int
    as_json: bool


@dataclass(frozen=True)
class ReadSpec:
    api: str
    method: str
    max_version: int
    min_version: int
    params: Mapping[str, Any]
    each: EachSpec | None
    slow: bool
    # Fenêtres de temps de l'appel (`DsmCall.since`), que le releveur calcule à la lecture.
    since: Mapping[str, int] = field(default_factory=dict)


def call_key(
    api: str,
    method: str,
    params: Mapping[str, Any] | None,
    since: Mapping[str, int] | None = None,
) -> str:
    """Clé canonique d'un appel : la même quel que soit l'ordre des paramètres, et pour un
    paramètre de fenêtre (`since`), la même quelle que soit l'heure : la fenêtre, pas sa date."""
    body = dict(params or {})
    for name, seconds in (since or {}).items():
        body[name] = {"since": seconds}
    return f"{api}.{method}{json.dumps(body, sort_keys=True, separators=(',', ':'))}"


def _op_params(op: Operation) -> tuple[bool, Any]:
    """(lisible d'avance, paramètres validés) : sans modèle, ou avec un modèle tout en défauts."""
    model = op.params_model
    if model is None:
        return True, None
    if any(field.is_required() for field in model.model_fields.values()):
        return False, None
    return True, model()


def _params(call: DsmCall, validated: Any) -> dict[str, Any]:
    return dict(call.params(validated) if callable(call.params) else call.params)


def read_list(catalog: Catalog) -> list[ReadSpec]:
    reads: list[ReadSpec] = []
    index: dict[tuple[Any, ...], int] = {}
    for op in catalog:
        if op.kind != "read" or not op.calls:
            continue
        readable, validated = _op_params(op)
        if not readable:
            continue
        # Rang de chaque appel de cette opération, pour retrouver la source d'un appel répété.
        local: dict[str, int] = {}
        for call in op.calls:
            each = None
            if call.each is not None:
                e = call.each
                each = EachSpec(local[e.source], e.items, e.key, e.limit, e.as_json)
            spec = ReadSpec(
                api=call.api,
                method=call.method,
                max_version=call.max_version,
                min_version=call.min_version,
                params=_params(call, validated),
                each=each,
                slow=call.key in SLOW_CALLS,
                since=dict(call.since),
            )
            key = (
                call_key(spec.api, spec.method, spec.params, spec.since),
                spec.max_version,
                spec.min_version,
                each,
            )
            if key not in index:
                index[key] = len(reads)
                reads.append(spec)
            local[call.key] = index[key]
    return reads


def personal_calls(catalog: Catalog) -> frozenset[str]:
    """Les appels (« api.method ») qui portent des données personnelles : ceux des opérations
    marquées `personal` (comptes, connexions, journaux des connexions et des transferts). Le hub
    s'en sert en mémoire et ne les écrit jamais sur son disque (`deposit.store`)."""
    return frozenset(
        call.key for op in catalog if op.kind == "read" and op.personal for call in op.calls
    )


def encode(reads: list[ReadSpec]) -> list[list[Any]]:
    """La liste telle que l'écrit le texte : `[api sans « SYNO. », méthode, version maximale,
    paramètres, répétition, version minimale, lente, fenêtres]`, valeurs par défaut de fin
    retirées (`{}`, `0`, `1`, `0`, `{}`), pour tenir dans les 8 192 caractères."""
    out: list[list[Any]] = []
    for r in reads:
        if not r.api.startswith("SYNO."):
            raise ValueError(f"Unexpected API name: {r.api}")
        each = (
            [r.each.source, r.each.items, r.each.key, r.each.limit, int(r.each.as_json)]
            if r.each
            else 0
        )
        entry: list[Any] = [
            r.api[5:],
            r.method,
            r.max_version,
            dict(r.params),
            each,
            r.min_version,
            int(r.slow),
            dict(r.since),
        ]
        defaults: list[Any] = [{}, 0, 1, 0, {}]
        while len(entry) > 3 and entry[-1] == defaults[len(entry) - 4]:
            entry.pop()
        out.append(entry)
    return out
