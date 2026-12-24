"""Forme d'un dépôt, validée comme une donnée hostile : un NAS pris peut tout envoyer.

Le hub ne fait confiance à rien de ce qui arrive : tailles bornées, formes vérifiées, textes
tronqués. Un NAS qui ment ne ment que sur lui-même.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Any

from nas_agent.deposit.folders import MAX_FILES, MAX_FOLDERS, FolderSaid
from nas_agent.releveur.protocol import RIGHTS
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
_DETAIL = re.compile(r"^[^\x00-\x1f\x7f]{0,200}$")
MAX_OUTCOMES = 16
OUTCOME_STATES = ("refused", "running", "done", "failed")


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
    # Le programme en marche, version et empreinte (`p`, conception 2026-12-13-mise-a-jour-signee).
    program: tuple[int, str] | None = None
    # Le numéro de la marche du programme (`e`, revue du 2026-12-16) : il ne fait que croître.
    epoch: int | None = None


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
    # Les issues des ordres signés (conception 2026-12-11-ecritures-ordre-signe, section 7) :
    # (empreinte de l'ordre, état, code de DSM ou rien, précision), `o` dans le dépôt.
    outcomes: tuple[tuple[str, str, int | None, str], ...] = ()
    program: tuple[int, str] | None = None
    # Une mise à jour refusée par le NAS : (version, empreinte, raison), `u` dans le dépôt.
    update_refusal: tuple[int | None, str | None, str] | None = None
    epoch: int | None = None
    # Les droits que ce NAS applique, et ceux qui attendent leur heure (conception
    # 2026-12-23-pour-la-0.7.0, section 7), `a` dans le dépôt ; None : un programme qui n'en dit
    # rien, ce que dit le texte vaut.
    rights: tuple[tuple[str, ...], dict[str, int]] | None = None
    # Le parcours d'un dossier partagé (même conception, section 8), `f` dans le dépôt.
    folders: FolderSaid | None = None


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


_REASON = re.compile(r"^[a-z-]{1,24}$")


def _epoch(raw: dict) -> int | None:
    """`e` : le numéro de la marche du programme ; absent d'un programme d'avant."""
    if "e" not in raw:
        return None
    e = raw["e"]
    _require(type(e) is int and 0 < e < 2**53, "run number")
    return e


# Ce que les programmes des actions 0.4.0 à 0.4.2 envoient à la place de leur empreinte : leur
# table des actions, qui portait le même nom (`RUN`) et l'écrasait (retour d'essai du
# 2026-12-21). Cette valeur exacte se lit comme un programme inconnu, pour que ces NAS déposent
# encore et puissent recevoir le programme corrigé ; toute autre reste refusée.
_FIRST_ACTIONS_TABLE = {
    "access.close": "run_close",
    "packages.update": "run_packages",
    "dsm.update": "run_dsm",
}


def _program(raw: dict) -> tuple[int, str] | None:
    """`p` : la version (entière) et l'empreinte du programme en marche ; vide avant la 0.4.0."""
    if "p" not in raw:
        return None
    p = raw["p"]
    _require(isinstance(p, list) and len(p) == 2, "program")
    number, sha = p
    _require(type(number) is int and 0 <= number < 2**31, "program version")
    if sha == _FIRST_ACTIONS_TABLE:
        return None
    _require(isinstance(sha, str) and (sha == "" or bool(_HEX64.match(sha))), "program fingerprint")
    return (number, sha) if sha else None


def _refusal(raw: dict) -> tuple[int | None, str | None, str] | None:
    if "u" not in raw:
        return None
    u = raw["u"]
    _require(isinstance(u, list) and len(u) == 3, "update refusal")
    number, sha, why = u
    _require(number is None or (type(number) is int and 0 <= number < 2**31), "update version")
    _require(
        sha is None or (isinstance(sha, str) and bool(_HEX64.match(sha))), "update fingerprint"
    )
    _require(isinstance(why, str) and bool(_REASON.match(why)), "update reason")
    return number, sha, why


_RIGHT = re.compile(r"^[a-z]{1,24}\.[a-z]{1,24}$")
MAX_RIGHTS = 32
# 2100 : au-delà, ce n'est pas l'heure d'un droit, et une date illisible ferait échouer la liste
# de tout le parc.
_LAST_TIME = 4_102_444_800


def _rights(raw: dict) -> tuple[tuple[str, ...], dict[str, int]] | None:
    """`a` : [droits en vigueur, {droit qui attend : pas avant}]. Un droit d'un programme plus
    récent que ce hub se lit, sans être retenu."""
    if "a" not in raw:
        return None
    a = raw["a"]
    _require(isinstance(a, list) and len(a) == 2, "rights")
    have, wait = a
    _require(isinstance(have, list) and isinstance(wait, dict), "rights")
    _require(len(have) <= MAX_RIGHTS and len(wait) <= MAX_RIGHTS, "rights")
    _require(all(isinstance(r, str) and _RIGHT.match(r) for r in (*have, *wait)), "rights")
    _require(len(set(have)) == len(have), "rights")
    _require(all(type(t) is int and 0 < t < _LAST_TIME for t in wait.values()), "rights")
    return (
        tuple(r for r in RIGHTS if r in have),
        {r: wait[r] for r in RIGHTS if r in wait and r not in have},
    )


_SCAN = re.compile(r"^[0-9a-f]{16}$")
_WHY = re.compile(r"^[a-z_]{1,24}$")
# Ni caractère de contrôle, ni moitié de paire Unicode, que rien ne saurait réécrire.
_NAME = re.compile(r"^[^\x00-\x1f\x7f\ud800-\udfff]*$")
MAX_PARTS = 256


def _count(value: Any) -> bool:
    return type(value) is int and 0 <= value < 2**62


def _named(value: Any, limit: int) -> bool:
    return isinstance(value, str) and len(value) <= limit and bool(_NAME.match(value))


def _folder_row(row: Any) -> bool:
    """[rang du parent, nom, poids, fichiers, poids de ses propres fichiers, date du plus récent],
    ou, pour un des plus gros fichiers, [dossier, nom, poids, date]."""
    if not isinstance(row, list):
        return False
    if len(row) == 6:
        parent = type(row[0]) is int and -1 <= row[0] < MAX_FOLDERS
        return (
            parent and _named(row[1], 255) and all(_count(n) for n in row[2:5]) and _dated(row[5])
        )
    return (
        len(row) == 4
        and _named(row[0], 1024)
        and _named(row[1], 255)
        and (_count(row[2]) and _dated(row[3]))
    )


def _dated(value: Any) -> bool:
    return type(value) is int and abs(value) < _LAST_TIME


def _folders(raw: dict) -> FolderSaid | None:
    if "f" not in raw:
        return None
    f = raw["f"]
    _require(isinstance(f, dict), "folders")
    scan = f.get("i")
    _require(isinstance(scan, str) and bool(_SCAN.match(scan)), "folders")
    if "x" in f:
        _require(isinstance(f["x"], str) and bool(_WHY.match(f["x"])), "folders")
        return FolderSaid(scan, why=f["x"])
    counts = [f.get(k) for k in ("n", "b", "d", "no", "t")]
    _require(all(_count(n) for n in counts), "folders")
    _require(f.get("c") in (0, 1), "folders")
    files, weight, folders, unread, seconds = counts
    of, part, rows = f.get("of"), f.get("k"), f.get("r", [])
    if of is not None:
        _require(type(of) is int and 0 < of <= MAX_PARTS, "folders")
    if part is not None:
        _require(of is not None and type(part) is int and 0 <= part < of, "folders")
        _require(isinstance(rows, list) and len(rows) <= MAX_FOLDERS + MAX_FILES, "folders")
        _require(all(_folder_row(r) for r in rows), "folders")
    return FolderSaid(
        scan,
        files=files,
        bytes=weight,
        folders=folders,
        unread=unread,
        cut=f["c"] == 1,
        seconds=seconds,
        of=of,
        part=part,
        rows=tuple(tuple(r) for r in rows) if part is not None else (),
    )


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
    return Survey(boot, seq, text, tuple(reads), _program(raw), _epoch(raw))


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
    outcomes = raw.get("o", [])
    _require(isinstance(outcomes, list) and len(outcomes) <= MAX_OUTCOMES, "outcomes")
    told = []
    for o in outcomes:
        _require(isinstance(o, list) and len(o) == 4, "outcome")
        oid, state, code, detail = o
        _require(isinstance(oid, str) and bool(_HEX64.match(oid)), "outcome id")
        _require(state in OUTCOME_STATES, "outcome state")
        _require(code is None or (type(code) is int and abs(code) < 2**31), "outcome code")
        _require(isinstance(detail, str) and bool(_DETAIL.match(detail)), "outcome detail")
        told.append((oid, state, code, detail))
    return Vitals(
        boot,
        seq,
        text,
        tuple(out),
        rest == 1,
        tuple(told),
        _program(raw),
        _refusal(raw),
        _epoch(raw),
        _rights(raw),
        _folders(raw),
    )


def parse(kind: str, raw: Any) -> Deposit:
    if kind == "survey":
        return parse_survey(raw)
    if kind == "vitals":
        return parse_vitals(raw)
    raise Invalid("Invalid deposit: kind")
