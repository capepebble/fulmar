"""nas-agent releveur text | show | check."""

import hashlib
import re
from urllib.parse import urlsplit

import pytest

from nas_agent.cli import main
from nas_agent.config import Settings
from nas_agent.deposit.store import DepositStore
from nas_agent.releveur.text import (
    FULMAR_RELAY,
    program,
    program_fingerprint,
    text_fingerprint,
)
from tests.orders_signer import Signer
from tests.test_releveur_program import _certificate


def test_text_show_and_check(tmp_path, capsys):
    cert, _key, pin = _certificate(tmp_path)
    data = tmp_path / "data"
    key = Signer().text_key()
    args = ["--data-dir", str(data), "releveur", "text", "--member", "a0000001"]
    args += ["--allow", "access.close", "--key", key]
    assert main([*args, "--hub", "hub.example:8470", "--cert", str(cert)]) == 0
    out = capsys.readouterr()
    text = out.out
    assert f"P='{pin}'" in text.splitlines()
    assert "A='access.close'" in text.splitlines() and f"K='{key}'" in text.splitlines()
    assert out.err.startswith(f"fingerprint {text_fingerprint(text)} (")
    # Le jeton du texte enrôle bien ce NAS, et seulement lui.
    token = re.search(r"^T='([^']+)'$", text, re.MULTILINE).group(1)
    store = DepositStore(data / "deposit.db")
    assert store.authenticate("5e" * 32, token) == ("a0000001", 204)
    store.close()

    pasted = tmp_path / "pasted.txt"
    pasted.write_text(text)
    assert main(["releveur", "check", str(pasted)]) == 0
    shown = capsys.readouterr().out
    assert "identical" in shown and "allowed: access.close" in shown
    assert (
        "deposit address: hub.example:8470" in shown and "key: es256 https://console.test" in shown
    )
    # Le hub qui reçoit : sa clé, comme sur la page de vérification et dans la console.
    hub = re.search(r"^M='([^']+)'$", text, re.MULTILINE).group(1)
    assert f"hub key: {hub[:16]}…" in shown and "relay box" not in shown
    relay = re.sub(r"^P='[^']+'$", "P=''", text, flags=re.MULTILINE)
    relay = re.sub(r"^B=''$", "B='" + "b" * 32 + "'", relay, flags=re.MULTILINE)
    # Un autre relais que celui de Fulmar se dit : l'adresse, elle, n'est pas « la même pour tous ».
    pasted.write_text(relay)
    assert main(["releveur", "check", str(pasted)]) == 0
    shown = capsys.readouterr().out
    assert f"relay box: {'b' * 32}" in shown and "WARNING: not the Fulmar relay" in shown
    pasted.write_text(relay.replace("H='hub.example:8470'", "H='api.nasrelay.com:443'"))
    assert main(["releveur", "check", str(pasted)]) == 0
    assert "WARNING" not in capsys.readouterr().out
    pasted.write_text(re.sub(r"^R='[^']+'$", "R='" + "0" * 64 + "'", text, flags=re.MULTILINE))
    assert main(["releveur", "check", str(pasted)]) == 1
    assert "DIFFERENT" in capsys.readouterr().out

    # « show » rend le programme servi, celui dont le SHA-256 est R.
    assert main(["releveur", "show"]) == 0
    shown = capsys.readouterr().out
    assert shown.encode() == program() and shown.startswith("# Fulmar")
    assert hashlib.sha256(shown.encode()).hexdigest() == program_fingerprint()


def test_text_with_a_refused_value_issues_no_token(tmp_path, capsys):
    cert, _key, _pin = _certificate(tmp_path)
    data = tmp_path / "data"
    args = ["--data-dir", str(data), "releveur", "text", "--member", "a0000001"]
    assert (
        main([*args, "--allow", "access.close", "--hub", "h.example:1", "--cert", str(cert)]) == 2
    )
    assert "passkey" in capsys.readouterr().err
    assert not (data / "deposit.db").exists()


def test_check_says_a_03_text_must_be_replaced(tmp_path, capsys):
    old = tmp_path / "old.txt"
    old.write_text("#!/bin/sh\nH='h:1'\nP='" + "a" * 64 + "'\nT='" + "t" * 43 + "'\nZ='eJw='\n")
    assert main(["releveur", "check", str(old)]) == 2
    assert "A 0.3 text" in capsys.readouterr().err


def test_check_explains_a_text_it_cannot_read(tmp_path, capsys):
    # Copié par un outil qui n'écrit pas en UTF-8 (pbpaste sans LANG : MacRoman), sans programme,
    # programme tronqué, fichier absent : une phrase et le code 2, jamais une trace Python.
    pasted = tmp_path / "pasted.txt"
    cases = [
        "# Fulmar, releveur 1 : lit ce NAS et dépose au hub".encode("mac_roman"),
        b"#!/bin/sh\necho bonjour\n",
        b"#!/bin/sh\nZ='eNrLSM3JyVcozy/KSQEAGgQEXQ=='\n"[:-6] + b"'\n",
    ]
    for index, content in enumerate(cases):
        pasted.write_bytes(content)
        assert main(["releveur", "check", str(pasted)]) == 2
        out = capsys.readouterr()
        assert out.out == ""
        assert out.err.startswith("Unreadable text: ") and "Traceback" not in out.err
        assert ("not UTF-8" in out.err) == (index == 0)
    assert main(["releveur", "check", str(tmp_path / "missing.txt")]) == 2
    assert capsys.readouterr().err.startswith("Unreadable text: ")


@pytest.mark.parametrize(
    ("line", "value"),
    [
        ("M", "\x1b[2Kfaux" + "A" * 40),
        ("M", "A" * 42),
        ("B", "\x1b]0;x\x07"),
        ("B", "b" * 32),
        ("H", "hub.example"),
        ("H", "hub.example:8470\nprogram: identical"),
        ("P", ""),
        ("P", "zz"),
        ("T", "court"),
        ("I", "../x"),
        ("A", "rm"),
        ("K", "es256 https://x"),
        ("R", "0"),
        ("S", "tout"),
    ],
)
def test_check_never_prints_a_malformed_value(tmp_path, capsys, line, value):
    # Un texte trafiqué ne doit pas pouvoir écrire dans le terminal de qui le vérifie.
    cert, _key, _pin = _certificate(tmp_path)
    args = ["--data-dir", str(tmp_path / "d"), "releveur", "text", "--member", "a0000001"]
    assert main([*args, "--hub", "hub.example:8470", "--cert", str(cert)]) == 0
    text = capsys.readouterr().out
    if line == "S":
        bad = text.replace("exec >/dev/null", f"S='{value}'\nexec >/dev/null", 1)
    else:
        bad = re.sub(rf"^{line}='[^']*'$", lambda _m: f"{line}='{value}'", text, flags=re.MULTILINE)
    assert bad != text
    pasted = tmp_path / "pasted.txt"
    pasted.write_text(bad)
    assert main(["releveur", "check", str(pasted)]) == 2
    out = capsys.readouterr()
    assert out.out == "" and "\x1b" not in out.err
    assert out.err.startswith("Unreadable text: ") and "malformed" in out.err


def test_the_relay_named_by_the_check_is_the_default_one():
    host = urlsplit(Settings.licence_url).hostname
    assert f"{host}:443" == FULMAR_RELAY


def test_text_refuses_a_bad_member(tmp_path, capsys):
    cert, _key, _pin = _certificate(tmp_path)
    args = ["--data-dir", str(tmp_path), "releveur", "text", "--member", "../x"]
    assert main([*args, "--hub", "hub.example:8470", "--cert", str(cert)]) == 2


def test_text_offers_every_action_and_the_folder_sizes(tmp_path, capsys):
    """La ligne de commande avait deux actions de retard sur la console, et ne savait pas permettre
    le poids des dossiers."""
    from nas_agent.releveur.protocol import ACTS

    cert, _key, _pin = _certificate(tmp_path)
    args = ["--data-dir", str(tmp_path / "data"), "releveur", "text", "--member", "a0000001"]
    args += ["--key", Signer().text_key(), "--hub", "hub.example:8470", "--cert", str(cert)]
    allowed = [x for act in ACTS for x in ("--allow", act)]
    assert main([*args, *allowed, "--folder-sizes"]) == 0
    lines = capsys.readouterr().out.splitlines()
    listed = next(x for x in lines if x.startswith("A='"))
    assert set(listed[3:-1].split(",")) == set(ACTS)
    assert "S='folder-sizes'" in lines
