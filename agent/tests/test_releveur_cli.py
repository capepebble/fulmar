"""nas-agent releveur text | show | check."""

import hashlib
import re

from nas_agent.cli import main
from nas_agent.deposit.store import DepositStore
from nas_agent.releveur.text import program, program_fingerprint, text_fingerprint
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


def test_text_refuses_a_bad_member(tmp_path, capsys):
    cert, _key, _pin = _certificate(tmp_path)
    args = ["--data-dir", str(tmp_path), "releveur", "text", "--member", "../x"]
    assert main([*args, "--hub", "hub.example:8470", "--cert", str(cert)]) == 2
