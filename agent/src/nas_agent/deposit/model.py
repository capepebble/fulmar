"""Forme d'un dépôt, validée comme une donnée hostile : un NAS pris peut tout envoyer.

Le hub ne fait confiance à rien de ce qui arrive : tailles bornées, formes vérifiées, textes
tronqués. Un NAS qui ment ne ment que sur lui-même.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Any

from nas_agent.releveur.reads import call_key

# Corps compressé, puis décompressé, par sorte : au-delà, refusé avant toute lecture. Mesuré le
# 2026-12-06 sur les réponses du NAS d'essai : un relevé fait 98 Ko bruts, 17 Ko compressés ; des
# constantes, quelques Ko. Large marge, mais un décodage JSON reste borné à quelques dizaines de Mo.
MAX_COMPRESSED = {"survey": 1024 * 1024, "vitals": 64 * 1024}
MAX_RAW = {"survey": 4 * 1024 * 1024, "vitals": 256 * 1024}
MAX_READS = 1000
# Entrées d'un même appel dans un dépôt : la plus grande répétition du catalogue (64 disques).
MAX_PER_CALL = 64
MAX_SAMPLES = 64
MAX_VALUES = 256
MAX_DEPTH = 32
MAX_NODES = 500_000
# Un texte plus long est tronqué : un journal hostile ne remplit ni la console ni une IA.
MAX_STRING = 8192

# Les constantes que le releveur sait lire ; une autre est ignorée (releveur plus récent).
METRICS = frozenset(
    {
        "cpu_pct",
        "memory_pct",
        "swap_pct",
        "load_1m",
        "load_5m",
        "load_15m",
        "network_rx_bps",
        "network_tx_bps",
        "disk_read_bps",
        "disk_write_bps",
        "disk_util_pct",
    }
)

_HEX64 = re.compile(r"^[0-9a-f]{64}$")
_BOOT = re.compile(r"^[0-9a-f-]{8,64}$")
_API = re.compile(r"^[A-Za-z0-9.]{1,80}$")
_METHOD = re.compile(r"^[A-Za-z0-9_]{1,40}$")
_SUBJECT = re.compile(r"^[A-Za-z0-9_.:-]{0,64}$")


class Invalid(ValueError):
    """Dépôt refusé ; le message ne reprend rien de ce qu'a envoyé le NAS."""


@dataclass(frozen=True)
class Read:
    api: str
    method: str
    # 0 : l'API n'existe pas sur ce NAS (ou pas dans une version connue du catalogue).
    version: int
    params: dict[str, Any]
    ok: bool
    # Réponse de DSM si `ok`, sinon son code d'erreur (-1 : pas de réponse, -2 : réponse trop
    # grosse pour un dépôt).
    data: Any
    # Paramètres de fenêtre de temps (`DsmCall.since`) : {nom: secondes}. La valeur du paramètre
    # est l'heure qu'a calculée le NAS ; la clé de l'appel n'en dépend pas.
    since: dict[str, int] = field(default_factory=dict)


@dataclass(frozen=True)
class Survey:
    boot: str
    seq: int
    text: str
    reads: tuple[Read, ...]


@dataclass(frozen=True)
class Vitals:
    boot: str
    seq: int
    text: str
    # (âge en secondes au moment de l'envoi, triplets (métrique, sujet, valeur))
    samples: tuple[tuple[float, tuple[tuple[str, str, float], ...]], ...]
    # Le dernier relevé prévu a été remis pour laisser dormir les disques (conception du
    # 2026-12-09) : `z` à 1 dans le dépôt.
    rest: bool = False


Deposit = Survey | Vitals


def _require(condition: bool, what: str) -> None:
    if not condition:
        raise Invalid(f"Invalid deposit: {what}")


class _Budget:
    def __init__(self) -> None:
        self.nodes = 0


def _bound(value: Any, depth: int, budget: _Budget) -> Any:
    """Copie bornée d'une réponse de DSM : profondeur et nœuds limités, textes tronqués."""
    budget.nodes += 1
    _require(depth <= MAX_DEPTH and budget.nodes <= MAX_NODES, "too deep or too large")
    if isinstance(value, str):
        return value[:MAX_STRING]
    if isinstance(value, bool) or value is None or isinstance(value, int):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, list):
        return [_bound(v, depth + 1, budget) for v in value]
    if isinstance(value, dict):
        out = {}
        for k, v in value.items():
            _require(isinstance(k, str) and len(k) <= 256, "key")
            out[k] = _bound(v, depth + 1, budget)
        return out
    raise Invalid("Invalid deposit: value type")


def _scalar(value: Any) -> bool:
    """Un paramètre d'appel : texte court, entier, booléen ou nombre fini."""
    if isinstance(value, str):
        return len(value) <= 4096
    if isinstance(value, float):
        return math.isfinite(value)
    return isinstance(value, int)


def _head(raw: Any, kind: str) -> tuple[str, int, str]:
    _require(isinstance(raw, dict), "not an object")
    _require(raw.get("v") == 1, "version")
    _require(raw.get("k") == kind, "kind")
    boot, seq, text = raw.get("b"), raw.get("n"), raw.get("h")
    _require(isinstance(boot, str) and bool(_BOOT.match(boot)), "boot")
    _require(isinstance(seq, int) and not isinstance(seq, bool) and 0 <= seq < 2**62, "order")
    _require(isinstance(text, str) and bool(_HEX64.match(text)), "fingerprint")
    return boot, seq, text


def parse_survey(raw: Any) -> Survey:
    boot, seq, text = _head(raw, "survey")
    entries = raw.get("r")
    _require(isinstance(entries, list) and len(entries) <= MAX_READS, "reads")
    budget = _Budget()
    reads = []
    keys: set[str] = set()
    per_call: dict[str, int] = {}
    for e in entries:
        _require(isinstance(e, list) and len(e) in (6, 7), "read")
        api, method, version, params, ok, data = e[:6]
        since = e[6] if len(e) == 7 else {}
        _require(isinstance(api, str) and bool(_API.match(api)), "api")
        _require(isinstance(method, str) and bool(_METHOD.match(method)), "method")
        _require(isinstance(version, int) and not isinstance(version, bool), "read version")
        _require(0 <= version <= 99, "read version")
        _require(isinstance(params, dict) and len(params) <= 32, "params")
        _require(all(isinstance(k, str) and len(k) <= 64 for k in params), "params")
        _require(all(_scalar(v) for v in params.values()), "params")
        _require(ok in (0, 1) and not isinstance(ok, bool), "outcome")
        if not ok:
            _require(isinstance(data, int) and not isinstance(data, bool), "error code")
        _require(isinstance(since, dict) and len(since) <= 4, "window")
        for name, seconds in since.items():
            _require(name in params, "window")
            _require(isinstance(seconds, int) and not isinstance(seconds, bool), "window")
            _require(0 < seconds <= 366 * 86400, "window")
        key = call_key("SYNO." + api, method, params, since)
        per_call[api + "." + method] = per_call.get(api + "." + method, 0) + 1
        _require(key not in keys and per_call[api + "." + method] <= MAX_PER_CALL, "repeated")
        keys.add(key)
        reads.append(
            Read(
                "SYNO." + api,
                method,
                version,
                dict(params),
                bool(ok),
                _bound(data, 0, budget),
                dict(since),
            )
        )
    return Survey(boot, seq, text, tuple(reads))


def parse_vitals(raw: Any) -> Vitals:
    boot, seq, text = _head(raw, "vitals")
    rest = raw.get("z", 0)
    _require(type(rest) is int and rest in (0, 1), "z")
    samples = raw.get("s")
    _require(isinstance(samples, list) and len(samples) <= MAX_SAMPLES, "samples")
    out = []
    for sample in samples:
        _require(isinstance(sample, list) and len(sample) == 2, "sample")
        age, values = sample
        _require(isinstance(age, (int, float)) and not isinstance(age, bool), "age")
        _require(math.isfinite(age) and 0 <= age <= 3600, "age")
        _require(isinstance(values, list) and len(values) <= MAX_VALUES, "values")
        kept = []
        for v in values:
            _require(isinstance(v, list) and len(v) == 3, "value")
            metric, subject, number = v
            _require(isinstance(metric, str) and isinstance(subject, str), "value")
            _require(bool(_SUBJECT.match(subject)), "subject")
            if isinstance(number, bool) or not isinstance(number, (int, float)):
                raise Invalid("Invalid deposit: number")
            if metric in METRICS and math.isfinite(number):
                kept.append((metric, subject, float(number)))
        out.append((float(age), tuple(kept)))
    return Vitals(boot, seq, text, tuple(out), rest == 1)


def parse(kind: str, raw: Any) -> Deposit:
    if kind == "survey":
        return parse_survey(raw)
    if kind == "vitals":
        return parse_vitals(raw)
    raise Invalid("Invalid deposit: kind")
