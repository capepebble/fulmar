"""Empreinte du certificat de l'adresse de dépôt, telle que le releveur la vérifie.

Le certificat est propre au dépôt, auto-signé, gardé des années : il ne change pas avec celui du
hub (Tailscale, Let's Encrypt). Il se fabrique une fois, avec `openssl` (ECDSA P-256, dix ans) ;
l'agent n'en lit que le fichier, sans bibliothèque de plus. Le releveur compare le SHA-256 du
certificat entier (DER), seule forme que la bibliothèque standard de DSM sait calculer.
"""

from __future__ import annotations

import hashlib
import ssl
from pathlib import Path


def pin_of(cert: Path) -> str:
    return hashlib.sha256(ssl.PEM_cert_to_DER_cert(cert.read_text())).hexdigest()
