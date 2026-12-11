"""Le texte à coller dans une tâche de démarrage de DSM (conception 2026-12-03, section 0).

Le programme et ses 70 lectures font environ 13 000 caractères : plus que les 8 192 qu'accepte
l'interface de DSM. Le texte porte donc en clair ce qui change d'un NAS à l'autre (adresse du
dépôt, empreintes épinglées, jeton à usage unique) et les gestes qu'il fait, puis le programme
compressé (`Z`), identique sur tous les NAS d'une même version, sans ses commentaires (un
millier de caractères, qui restent dans le dépôt) et avec une espace par niveau de retrait au
lieu de quatre (même code, vérifié par un test). `nas-agent releveur show` en donne la
version lisible et commentée ; l'empreinte du texte, sans ses trois valeurs de tête, est la
même partout et se vérifie hors du hub (conception, section 8, point 6).
"""

from __future__ import annotations

import base64
import hashlib
import re
import zlib
from functools import cache
from importlib.resources import files
from typing import Any

from nas_agent.catalog.ops import build_catalog
from nas_agent.releveur.reads import encode, read_list

MAX_TEXT_CHARS = 8192
VERSION = "1"

_HUB = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?:[0-9]{1,5}$")
_PIN = re.compile(r"^[0-9a-f]{64}$")
_TOKEN = re.compile(r"^[A-Za-z0-9_-]{32,64}$")
_HEAD = re.compile(r"^([HPT])='[^']*'$", re.MULTILINE)

# Les gestes du texte, en clair : tout ce que root exécute hors du programme. La copie du texte
# que DSM laisse lisible par tous les comptes du NAS (elle porte le jeton) est effacée dès qu'elle
# est recopiée, et à toute sortie, même sur une erreur.
_TEMPLATE = """#!/bin/sh
# Fulmar, releveur {version} : lit ce NAS et dépose au hub, sans mot de passe ; n'exécute rien de reçu.
# Version lisible : nas-agent releveur show. Retirer : supprimer cette tâche (arrêt dans la minute).
H='{hub}'
P='{pins}'
T='{token}'
Z='{blob}'
exec >/dev/null 2>&1
trap 'rm -f "$0"' EXIT
umask 077
mkdir -p /run/fulmar && chmod 700 /run/fulmar || exit 1
cp "$0" /run/fulmar/task.sh && echo "$0" >/run/fulmar/from && rm -f "$0" || exit 1
/usr/bin/python3 -I -c 'import base64,sys,zlib;open("/run/fulmar/r.py","wb").write(zlib.decompress(base64.b64decode(sys.argv[1])))' "$Z" || exit 1
printf '[Service]\\nExecStart=/usr/bin/python3 -I /run/fulmar/r.py\\nRestart=on-failure\\nRestartSec=30\\n' >/run/systemd/system/fulmar.service
systemctl daemon-reload
systemctl restart fulmar
"""


def valid_deposit_address(value: str) -> bool:
    """`hôte:port` tel que le NAS doit le joindre, sans rien qui sorte de ses guillemets."""
    return bool(_HUB.match(value)) and 1 <= int(value.rsplit(":", 1)[1]) <= 65535


class TextTooLong(Exception):
    def __init__(self, length: int):
        super().__init__(f"Task text is {length} characters, DSM accepts {MAX_TEXT_CHARS}")
        self.length = length


def program(reads: list[list[Any]] | None = None, *, commented: bool = False) -> str:
    """Le programme tel qu'il tourne sur le NAS : `releveur.py`, sa liste de lectures écrite,
    ses lignes de commentaire retirées (elles ne tiendraient pas dans le texte). `commented` :
    la version à relire, au même code."""
    source = (files("nas_agent.releveur") / "releveur.py").read_text(encoding="utf-8")
    if source.count("\nR=[]\n") != 1:
        raise RuntimeError("releveur.py must hold exactly one empty R list")
    listed = encode(read_list(build_catalog())) if reads is None else reads
    source = source.replace("\nR=[]\n", f"\nR={listed!r}\n")
    if commented:
        return source
    # Une espace par niveau de retrait au lieu de quatre : même code, et le texte tient dans
    # les 8 192 caractères (le programme n'a ni chaîne sur plusieurs lignes ni retrait hors des
    # multiples de quatre ; un test vérifie que le code reste le même).
    lines = [
        " " * ((len(line) - len(line.lstrip(" "))) // 4) + line.lstrip(" ")
        for line in source.split("\n")
        if not line.lstrip().startswith("#")
    ]
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines))


def build_text(hub: str, pins: list[str], token: str, reads: list[list[Any]] | None = None) -> str:
    if not _HUB.match(hub):
        raise ValueError("Deposit address must be host:port")
    if not 1 <= len(pins) <= 2 or not all(_PIN.match(p) for p in pins):
        raise ValueError("One or two SHA-256 pins, in lowercase hexadecimal")
    if not _TOKEN.match(token):
        raise ValueError("Token must be 32 to 64 URL-safe characters")
    blob = base64.b64encode(zlib.compress(program(reads).encode("utf-8"), 9)).decode("ascii")
    text = _TEMPLATE.format(version=VERSION, hub=hub, pins=",".join(pins), token=token, blob=blob)
    if len(text) > MAX_TEXT_CHARS:
        raise TextTooLong(len(text))
    return text


def text_fingerprint(text: str) -> str:
    """Empreinte du texte sans ses trois valeurs de tête : la même sur tous les NAS d'une version.
    Le releveur calcule la même (variable `F`) et la joint à chaque dépôt."""
    return hashlib.sha256(_HEAD.sub(r"\1=''", text).encode("utf-8")).hexdigest()


@cache
def current_text_fingerprint() -> str:
    """L'empreinte des textes de cette version du releveur : la même sur tous les NAS, quelles
    que soient leurs trois valeurs de tête."""
    return text_fingerprint(build_text("hub.invalid:1", ["00" * 32], "t" * 43))


def decode_program(text: str) -> str:
    """Le programme que porte un texte collé, pour le relire ou le comparer à la version publiée."""
    match = re.search(r"^Z='([A-Za-z0-9+/=]+)'$", text, re.MULTILINE)
    if match is None:
        raise ValueError("No program in this text")
    return zlib.decompress(base64.b64decode(match.group(1))).decode("utf-8")
