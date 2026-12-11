"""nas-agent releveur text | show | check : fabriquer, relire et vérifier le texte à coller."""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

_MEMBER = re.compile(r"^[a-z0-9-]{1,32}$")


def add_parser(sub: argparse._SubParsersAction) -> None:
    releveur = sub.add_parser(
        "releveur", help="Task text that links a NAS without any password."
    ).add_subparsers(dest="action", required=True)
    text = releveur.add_parser(
        "text", help="Issue a one-time token and print the text to paste in DSM."
    )
    text.add_argument("--member", required=True, help="NAS identifier on this hub.")
    text.add_argument("--hub", required=True, help="Deposit address seen by the NAS: host:port.")
    text.add_argument(
        "--cert",
        type=Path,
        action="append",
        required=True,
        help="Deposit certificate (PEM) to pin; twice during a renewal.",
    )
    releveur.add_parser(
        "show", help="Print the program carried by the text, with its comments (not shipped)."
    )
    check = releveur.add_parser(
        "check", help="Fingerprint of a pasted text, and whether its program is this version's."
    )
    check.add_argument("file", type=Path, help="The text as pasted in DSM.")


def run(args: argparse.Namespace, data_dir: Path) -> int:
    from nas_agent.releveur.text import decode_program, program, text_fingerprint

    if args.action == "show":
        sys.stdout.write(program(commented=True))
        return 0
    if args.action == "check":
        text = args.file.read_text(encoding="utf-8")
        same = decode_program(text) == program()
        print(f"fingerprint {text_fingerprint(text)}")
        print("program: identical to this version" if same else "program: DIFFERENT")
        return 0 if same else 1

    from nas_agent.deposit.cert import pin_of
    from nas_agent.deposit.store import TOKEN_TTL_S, DepositStore
    from nas_agent.releveur.text import build_text

    if not _MEMBER.match(args.member):
        print("Invalid --member: lowercase letters, digits and dashes", file=sys.stderr)
        return 2
    pins = [pin_of(path) for path in args.cert]
    store = DepositStore(data_dir / "deposit.db")
    try:
        token = store.issue(args.member)
    finally:
        store.close()
    text = build_text(args.hub, pins, token)
    sys.stdout.write(text)
    print(
        f"fingerprint {text_fingerprint(text)} ({len(text)} characters); "
        f"paste it within {TOKEN_TTL_S // 3600} hours, its one-time token expires after that",
        file=sys.stderr,
    )
    return 0
