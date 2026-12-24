"""Le texte à coller dans une tâche de démarrage de DSM (conception 2026-12-03, section 0 ; texte
0.4.0 : conception 2026-12-11-ecritures-ordre-signe, section 5).

Depuis la 0.4.0, le texte ne porte plus le programme, seulement son empreinte `R` : un chargeur
d'une vingtaine de lignes, en clair, prend la copie gardée dans `/root/.fulmar/` ou demande le
programme au hub (certificat épinglé), et n'exécute que des octets dont le SHA-256 est `R`. Le
texte porte aussi, en clair, les valeurs propres au NAS : adresse du dépôt (`H`), empreintes du
certificat (`P`), jeton à usage unique (`T`), identifiant du NAS dans le hub (`I`), actions
permises sur ordre signé (`A`, vide : lecture seule) et clés d'accès admises (`K`). Il tient à 42 % des 8 192 caractères qu'accepte DSM (3 420 mesurés le 2026-12-13 avec les clés de
publication, la clé du hub et la boîte du relais, 4 311 au pire, soit 53 %), et
le programme peut grandir sans rien coûter au texte. L'empreinte du texte, sans ses six valeurs
propres au NAS, est la même partout et se vérifie hors du hub (page « Vérifier un texte »).
"""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Mapping
from functools import cache
from importlib.resources import files
from typing import Any

from nas_agent import __version__
from nas_agent.catalog.ops import build_catalog
from nas_agent.releveur.protocol import ACTS
from nas_agent.releveur.reads import encode, read_list
from nas_agent.releveur.signing import RELEASE_KEYS, release_keys, version_number

MAX_TEXT_CHARS = 8192
VERSION = "2"
# Les actions que peut permettre la ligne `A` : celles du protocole, dans son ordre.
WRITE_ACTS = ACTS
MAX_KEYS = 4

_HUB = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?:[0-9]{1,5}$")
_PIN = re.compile(r"^[0-9a-f]{64}$")
_TOKEN = re.compile(r"^[A-Za-z0-9_-]{32,64}$")
_MEMBER = re.compile(r"^[0-9a-f]{8}$")
_HEAD = re.compile(r"^([HPTIAKMB])='[^']*'$", re.MULTILINE)
_VALUE = re.compile(r"^([HPTIAKMBRS])='([^']*)'$", re.MULTILINE)
_BOX = re.compile(r"^[0-9a-f]{32}$")
_B64KEY = re.compile(r"^[A-Za-z0-9_-]{43}$")
_VALUES = {"T": _TOKEN, "I": _MEMBER, "M": _B64KEY, "R": _PIN}
# Le relais de Fulmar, dont l'adresse est la même pour tous ; un autre se signale à qui vérifie.
FULMAR_RELAY = "api.nasrelay.com:443"
_RELEASE_ID = re.compile(r"^P[0-9]$")

# Le chargeur, écrit tel quel sur le NAS et lancé par le service : il ne fait rien d'autre que
# choisir le programme (R, ou la mise à jour acceptée sur ce NAS et signée par Cape Pebble), le
# vérifier et le lancer (essayé sur le NAS d'essai le 2026-12-12 ; mise à jour : conception
# 2026-12-13-mise-a-jour-signee, section 4). Jamais de signe pour cent dans le texte : DSM refuse
# une tâche qui en porte (erreur 117, sonde du 2026-12-13) ; d'où le bourrage base64 en trop,
# ignoré au décodage, et le message signé écrit par concaténation.
_LOADER = """# Fulmar: runs the program of fingerprint R, or a newer version signed by Cape Pebble and accepted on this NAS.
import base64,hashlib,http.client,json,os,re,ssl,sys
C=dict(re.findall(r"^([HPMBR])='([^']*)'$",open("/run/fulmar/task.sh").read(),re.M))
KEEP="/root/.fulmar/"
F=KEEP+"program"
# Cape Pebble's release keys (Ed25519): P1 in service, P2 in reserve.
PUB=@KEYS@
def want():
    # The update accepted under this text (its R, b) and by its hub (its key M, h), signed with a
    # release key; otherwise R.
    try:
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey as E
        u=json.load(open(KEEP+"update"))
        n,r=u["n"],u["r"]
        if u["b"]==C["R"] and u["h"]==C["M"] and type(n) is int and re.fullmatch("[0-9a-f]{64}",r):
            d=lambda s:base64.urlsafe_b64decode(s+"==")
            E.from_public_bytes(d(PUB[u["k"]])).verify(d(u["s"]),b"fulmar-program\\n"+str(n).encode()+b"\\n"+r.encode())
            return r
    except Exception:
        pass
    return C["R"]
W=want()
def good(b):
    return hashlib.sha256(b).hexdigest()==W
try:
    b=open(F,"rb").read()
except OSError:
    b=b""
if not good(b):
    h,_,p=C["H"].rpartition(":")
    # P: the hub's certificate, pinned. Empty (through the relay): checked by DSM's authorities.
    if C["P"]:
        x=ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        x.check_hostname=False
        x.verify_mode=ssl.CERT_NONE
    else:
        x=ssl.create_default_context()
    x.minimum_version=ssl.TLSVersion.TLSv1_3
    s=http.client.HTTPSConnection(h,int(p),context=x,timeout=30)
    s.connect()
    if C["P"] and hashlib.sha256(s.sock.getpeercert(True)).hexdigest() not in C["P"].split(","):
        sys.exit(1)
    # The relay box (B): the relay serves the actions program to subscribers only.
    s.request("GET","/v1/program/"+W,headers={"Fulmar-Box":C.get("B","")})
    b=s.getresponse().read(1<<21)
    if not good(b):
        sys.exit(1)
    os.makedirs(KEEP,0o700,exist_ok=True)
    open(F+".new","wb").write(b)
    os.replace(F+".new",F)
exec(compile(b,"releveur","exec"),{"__name__":"__main__","RUN":W,"PUB":PUB})
"""


def loader(keys: Mapping[str, str]) -> str:
    """Le chargeur, avec les clés publiques de publication qu'il admet (`P1`, `P2`)."""
    if not keys or not all(_RELEASE_ID.match(k) and _B64KEY.match(v) for k, v in keys.items()):
        raise ValueError("Release keys must be P<n> and 43 base64url characters")
    return _LOADER.replace("@KEYS@", json.dumps(dict(sorted(keys.items())), separators=(",", ":")))


LOADER = loader(RELEASE_KEYS)

# Les gestes du texte, en clair : tout ce que root exécute hors du programme. Commentaires en
# anglais, comme le code (retour d'essai du 2026-12-21 : un texte à coller dans DSM n'a pas à
# parler français) ; le chargeur aussi. La copie du texte
# que DSM laisse lisible par tous les comptes du NAS (elle porte le jeton) est effacée dès qu'elle
# est recopiée, et à toute sortie, même sur une erreur.
_TEMPLATE = """#!/bin/sh
# Fulmar releveur {version}: reads this NAS and deposits to the hub, with no password. Runs the program of fingerprint R, or a newer version signed by Cape Pebble and accepted by you (hub key M, or a key in K).
# Check this text before pasting it: https://fulmar.watch/en/verify
# Writes: only the actions in A, signed by a key in K; A empty means read only. To remove: delete this task (stops within three minutes).
H='{hub}'
P='{pins}'
T='{token}'
I='{member}'
A='{allow}'
K='{keys}'
M='{hub_key}'
B='{box}'
R='{program}'
exec >/dev/null 2>&1
trap 'rm -f "$0"' EXIT
umask 077
mkdir -p /run/fulmar && chmod 700 /run/fulmar || exit 1
cp "$0" /run/fulmar/task.sh && echo "$0" >/run/fulmar/from && rm -f "$0" || exit 1
cat >/run/fulmar/l.py <<'FULMAR'
{loader}FULMAR
printf '[Service]\\nExecStart=/usr/bin/python3 -I /run/fulmar/l.py\\nRestart=on-failure\\nRestartSec=30\\n' >/run/systemd/system/fulmar.service
systemctl daemon-reload
systemctl restart fulmar
"""


# La permission de lire le poids des dossiers (conception 2026-12-23-pour-la-0.7.0, section 8) :
# une ligne de plus, absente par défaut. Elle ne compte pas dans l'empreinte : un texte sans elle
# est celui des versions d'avant, et aucun NAS n'est à recoller pour une permission qu'il n'a pas.
FOLDERS_LINE = "S='folder-sizes'\n"
# Retirée du calcul seulement à sa place : ailleurs, elle change l'empreinte.
_FOLDERS_LINE = re.compile("^" + FOLDERS_LINE + "(?=exec >/dev/null)", re.MULTILINE)


def valid_deposit_address(value: str) -> bool:
    """`hôte:port` tel que le NAS doit le joindre, sans rien qui sorte de ses guillemets."""
    return bool(_HUB.match(value)) and 1 <= int(value.rsplit(":", 1)[1]) <= 65535


class TextTooLong(Exception):
    def __init__(self, length: int):
        super().__init__(f"Task text is {length} characters, DSM accepts {MAX_TEXT_CHARS}")
        self.length = length


def program(reads: list[list[Any]] | None = None) -> bytes:
    """Le programme tel que le hub le sert et que le NAS l'exécute : `releveur.py`, commentaires
    compris, avec sa liste de lectures écrite. Son SHA-256 est la valeur `R` du texte."""
    source = (files("nas_agent.releveur") / "releveur.py").read_text(encoding="utf-8")
    if source.count("\nR=[]\n") != 1:
        raise RuntimeError("releveur.py must hold exactly one empty R list")
    if source.count("\nN=0\n") != 1:
        raise RuntimeError("releveur.py must hold exactly one N=0 line")
    listed = encode(read_list(build_catalog())) if reads is None else reads
    number = version_number(__version__)
    source = source.replace("\nN=0\n", f"\nN={number}\n")
    return source.replace("\nR=[]\n", f"\nR={listed!r}\n").encode("utf-8")


@cache
def program_fingerprint() -> str:
    """L'empreinte du programme de cette version : la valeur `R` de ses textes."""
    return hashlib.sha256(program()).hexdigest()


def _valid_key(key: str) -> bool:
    from nas_agent.releveur.protocol import parse_keys

    return "," not in key and "'" not in key and len(parse_keys(key)) == 1


def build_text(
    hub: str,
    pins: list[str],
    token: str,
    member: str,
    allow: list[str] | tuple[str, ...] = (),
    keys: list[str] | tuple[str, ...] = (),
    reads: list[list[Any]] | None = None,
    program_sha: str | None = None,
    *,
    hub_key: str = "",
    box: str = "",
    folders: bool = False,
) -> str:
    """`program_sha` : l'empreinte d'un programme des actions signé (conception
    2026-12-12-actions-payantes, section 3) ; sans elle, celle du programme libre. `hub_key` : la
    clé publique Ed25519 du hub (ligne `M`), qui signe son accord aux mises à jour (conception
    2026-12-13-mise-a-jour-signee)."""
    if not _HUB.match(hub):
        raise ValueError("Deposit address must be host:port")
    # En direct, le certificat du dépôt épinglé ; par le relais (conception
    # 2026-12-13-depot-par-le-relais), aucune empreinte, et la boîte du relais.
    if box:
        if pins or not _BOX.match(box):
            raise ValueError("A relay text has no pin and a box of 32 hexadecimal characters")
    elif not 1 <= len(pins) <= 2 or not all(_PIN.match(p) for p in pins):
        raise ValueError("One or two SHA-256 pins, in lowercase hexadecimal")
    if not _TOKEN.match(token):
        raise ValueError("Token must be 32 to 64 URL-safe characters")
    if not _MEMBER.match(member):
        raise ValueError("NAS identifier must be 8 lowercase hexadecimal characters")
    if len(set(allow)) != len(allow) or not set(allow) <= set(WRITE_ACTS):
        raise ValueError(f"Allowed actions are among {', '.join(WRITE_ACTS)}")
    if len(keys) > MAX_KEYS or len(set(keys)) != len(keys) or not all(map(_valid_key, keys)):
        raise ValueError(f"At most {MAX_KEYS} passkeys, ES256 or Ed25519, on an HTTPS console")
    if allow and not keys:
        raise ValueError("Allowing an action needs at least one passkey")
    if keys and not allow:
        raise ValueError("Passkeys only come with allowed actions")
    if "access.open" in allow and "access.close" not in allow:
        # Pouvoir ouvrir sans pouvoir refermer n'a pas de sens (conception 2026-12-22-ouvrir-ssh).
        raise ValueError("Opening SSH (access.open) comes with closing it (access.close)")
    if program_sha is not None and not _PIN.match(program_sha):
        raise ValueError("Program fingerprint must be a SHA-256 in lowercase hexadecimal")
    if not _B64KEY.match(hub_key):
        raise ValueError("Hub key must be an Ed25519 public key, 43 base64url characters")
    text = _TEMPLATE.format(
        version=VERSION,
        hub=hub,
        pins=",".join(pins),
        token=token,
        member=member,
        allow=",".join(a for a in WRITE_ACTS if a in allow),
        keys=",".join(keys),
        hub_key=hub_key,
        box=box,
        program=program_sha
        or (
            hashlib.sha256(program(reads)).hexdigest()
            if reads is not None
            else program_fingerprint()
        ),
        loader=loader(release_keys()),
    )
    if folders:
        text = text.replace("exec >/dev/null", FOLDERS_LINE + "exec >/dev/null", 1)
    if len(text) > MAX_TEXT_CHARS:
        raise TextTooLong(len(text))
    return text


def text_values(text: str) -> dict[str, str]:
    """Les valeurs de tête d'un texte collé, lues strictement : une ligne et une seule par lettre,
    sinon `ValueError` ; `S` (le poids des dossiers) seule est facultative."""
    found: dict[str, str] = {}
    for letter, value in _VALUE.findall(text):
        if letter in found:
            raise ValueError(f"Line {letter} appears twice")
        found[letter] = value
    missing = [letter for letter in "HPTIAKMBR" if letter not in found]
    if missing:
        raise ValueError(f"Missing line {', '.join(missing)}")
    if wrong := [letter for letter in found if not _well_formed(letter, found)]:
        raise ValueError(f"Line {', '.join(wrong)} is malformed")
    return found


def _well_formed(letter: str, values: dict[str, str]) -> bool:
    """Une valeur telle que le hub l'écrit, et rien d'autre : un texte trafiqué ne doit rien
    pouvoir écrire dans le terminal de qui le vérifie. Mêmes règles que la page du site."""
    value = values[letter]
    if letter == "H":
        return _HUB.fullmatch(value) is not None and 1 <= int(value.rpartition(":")[2]) <= 65535
    if letter == "P":
        # Par le relais (ligne B), aucun certificat épinglé ; en direct, un ou deux.
        pins = value.split(",") if value else []
        return not pins if values["B"] else 1 <= len(pins) <= 2 and all(map(_PIN.fullmatch, pins))
    if letter == "A":
        allow = value.split(",") if value else []
        return len(set(allow)) == len(allow) and set(allow) <= set(WRITE_ACTS)
    if letter == "K":
        keys = value.split(",") if value else []
        return (
            bool(keys) == bool(values["A"]) and len(keys) <= MAX_KEYS and all(map(_valid_key, keys))
        )
    if letter == "B":
        return not value or _BOX.fullmatch(value) is not None
    if letter == "S":
        return f"S='{value}'\n" == FOLDERS_LINE
    return _VALUES[letter].fullmatch(value) is not None


def text_fingerprint(text: str) -> str:
    """Empreinte du texte sans ses huit valeurs propres au NAS ou au hub, ni sa ligne `S` : la
    même sur tous les NAS d'une version. Le releveur calcule la même (variable `F`) et la joint à chaque dépôt."""
    text = _FOLDERS_LINE.sub("", text, count=1)
    return hashlib.sha256(_HEAD.sub(r"\1=''", text).encode("utf-8")).hexdigest()


def current_text_fingerprint(program_sha: str | None = None) -> str:
    """L'empreinte des textes de cette version du releveur : la même sur tous les NAS, quelles
    que soient leurs valeurs propres. Avec `program_sha` : celle des textes qui épinglent ce
    programme des actions. Elle dépend des clés de publication que porte le chargeur."""
    return _fingerprint(program_sha, tuple(sorted(release_keys().items())))


def _generic(program_sha: str | None) -> str:
    return build_text(
        "hub.invalid:1",
        ["00" * 32],
        "t" * 43,
        "00000000",
        program_sha=program_sha,
        hub_key="A" * 43,
    )


@cache
def _fingerprint(program_sha: str | None, _keys: tuple) -> str:
    return text_fingerprint(_generic(program_sha))


def pasted_text_fingerprints(program_sha: str | None = None) -> frozenset[str]:
    """Les empreintes que peut donner un NAS pour le texte de cette version : le texte tel que le
    hub l'écrit, et le même texte avec un saut de ligne final en moins ou en plus. Le releveur
    calcule l'empreinte de ce que DSM a gardé, et un collage perd facilement la dernière ligne
    vide (vu le 2026-12-16 : un texte bon, dit « d'une version précédente » pour toujours)."""
    return _pasted(program_sha, tuple(sorted(release_keys().items())))


@cache
def _pasted(program_sha: str | None, _keys: tuple) -> frozenset[str]:
    text = _generic(program_sha).rstrip("\n")
    return frozenset(text_fingerprint(text + "\n" * n) for n in range(3))
