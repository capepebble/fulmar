"""nas-agent releveur text | show | check : fabriquer, relire et vérifier le texte à coller."""

from __future__ import annotations

import argparse
import base64
import re
import sys
from pathlib import Path

from nas_agent.releveur.protocol import ACTS

_MEMBER = re.compile(r"^[0-9a-f]{8}$")


def add_parser(sub: argparse._SubParsersAction) -> None:
    releveur = sub.add_parser(
        "releveur", help="Task text that links a NAS without any password."
    ).add_subparsers(dest="action", required=True)
    text = releveur.add_parser(
        "text", help="Issue a one-time token and print the text to paste in DSM."
    )
    text.add_argument(
        "--member", required=True, help="NAS identifier on this hub: 8 lowercase hex characters."
    )
    text.add_argument(
        "--allow",
        action="append",
        default=[],
        choices=ACTS,
        help="Action the NAS accepts on a signed order; none: read only. access.open opens SSH "
        "for a limited time and needs access.close.",
    )
    text.add_argument(
        "--key",
        action="append",
        default=[],
        help='Passkey allowed to sign orders: "es256|ed25519 <origin> <raw key, base64url>".',
    )
    text.add_argument(
        "--folder-sizes",
        action="store_true",
        help="Let the NAS measure what takes up space in its shared folders (read only).",
    )
    text.add_argument("--hub", required=True, help="Deposit address seen by the NAS: host:port.")
    text.add_argument(
        "--cert",
        type=Path,
        action="append",
        required=True,
        help="Deposit certificate (PEM) to pin; twice during a renewal.",
    )
    releveur.add_parser(
        "show", help="Print the program the hub serves, whose SHA-256 is the text's R."
    )
    check = releveur.add_parser(
        "check", help="Whether a pasted text runs this version's program, and what it allows."
    )
    check.add_argument("file", type=Path, help="The text as pasted in DSM.")


def run(args: argparse.Namespace, data_dir: Path) -> int:
    from nas_agent.releveur.protocol import parse_keys
    from nas_agent.releveur.text import (
        FULMAR_RELAY,
        program,
        program_fingerprint,
        text_fingerprint,
        text_values,
    )

    if args.action == "show":
        sys.stdout.write(program().decode("utf-8"))
        return 0
    if args.action == "check":
        # Un texte mal copié (outil qui n'écrit pas en UTF-8, morceau manquant) ou un fichier
        # absent : une phrase et le code 2, pas une trace Python.
        text = ""
        try:
            text = args.file.read_text(encoding="utf-8")
            values = text_values(text)
        except UnicodeDecodeError:
            print("Unreadable text: not UTF-8. Copy it again from the console.", file=sys.stderr)
            return 2
        except (OSError, ValueError) as exc:
            hint = " A 0.3 text (line Z): replace it." if "\nZ='" in text else ""
            print(f"Unreadable text: {exc}. Is it the whole text?{hint}", file=sys.stderr)
            return 2
        same = values["R"] == program_fingerprint()
        print(f"fingerprint {text_fingerprint(text)}")
        print("program: identical to this version" if same else "program: DIFFERENT")
        print(f"deposit address: {values['H']}")
        # Par le relais, l'adresse est la même pour tous : clé et boîte disent quel hub reçoit.
        print(f"hub key: {values['M'][:16]}…")
        if values["B"]:
            print(f"relay box: {values['B']}")
            if values["H"] != FULMAR_RELAY:
                print("WARNING: not the Fulmar relay. Paste it only if this relay is yours.")
        print(f"allowed: {values['A'] or 'nothing, read only'}")
        for alg, origin, raw in parse_keys(values["K"]):
            print(f"key: {alg} {origin} {base64.urlsafe_b64encode(raw).decode()[:16]}…")
        return 0 if same else 1

    from nas_agent.deposit.cert import pin_of
    from nas_agent.deposit.store import TOKEN_TTL_S, DepositStore
    from nas_agent.releveur.text import build_text
    from nas_agent.update import hub_public_key

    if not _MEMBER.match(args.member):
        print("Invalid --member: 8 lowercase hexadecimal characters", file=sys.stderr)
        return 2
    pins = [pin_of(path) for path in args.cert]
    # Le texte vérifié avant d'émettre le jeton : une valeur refusée n'en laisse aucun.
    try:
        hub_key = hub_public_key(data_dir)
        build_text(
            args.hub,
            pins,
            "t" * 43,
            args.member,
            args.allow,
            args.key,
            hub_key=hub_key,
            folders=args.folder_sizes,
        )
    except ValueError as exc:
        print(f"Invalid text: {exc}", file=sys.stderr)
        return 2
    store = DepositStore(data_dir / "deposit.db")
    try:
        token = store.issue(args.member)
    finally:
        store.close()
    text = build_text(
        args.hub,
        pins,
        token,
        args.member,
        args.allow,
        args.key,
        hub_key=hub_key,
        folders=args.folder_sizes,
    )
    sys.stdout.write(text)
    print(
        f"fingerprint {text_fingerprint(text)} ({len(text)} characters); "
        f"paste it within {TOKEN_TTL_S // 3600} hours, its one-time token expires after that",
        file=sys.stderr,
    )
    return 0
