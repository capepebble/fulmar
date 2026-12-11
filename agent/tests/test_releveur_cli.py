"""nas-agent releveur text | show | check."""

import ast
import base64
import re
import zlib

from nas_agent.cli import main
from nas_agent.deposit.store import DepositStore
from nas_agent.releveur.text import program, text_fingerprint
from tests.test_releveur_program import _certificate


def test_text_show_and_check(tmp_path, capsys):
    cert, _key, pin = _certificate(tmp_path)
    data = tmp_path / "data"
    args = ["--data-dir", str(data), "releveur", "text", "--member", "nas00001"]
    assert main([*args, "--hub", "hub.example:8470", "--cert", str(cert)]) == 0
    out = capsys.readouterr()
    text = out.out
    assert f"P='{pin}'" in text.splitlines()
    assert out.err.startswith(f"fingerprint {text_fingerprint(text)} (")
    # Le jeton du texte enrôle bien ce NAS, et seulement lui.
    token = re.search(r"^T='([^']+)'$", text, re.MULTILINE).group(1)
    store = DepositStore(data / "deposit.db")
    assert store.authenticate("5e" * 32, token) == ("nas00001", 204)
    store.close()

    pasted = tmp_path / "pasted.txt"
    pasted.write_text(text)
    assert main(["releveur", "check", str(pasted)]) == 0
    assert "identical" in capsys.readouterr().out
    tampered = program().replace("timeout=90", "timeout=91")
    blob = base64.b64encode(zlib.compress(tampered.encode(), 9)).decode()
    pasted.write_text(re.sub(r"^Z='[^']+'$", f"Z='{blob}'", text, flags=re.MULTILINE))
    assert main(["releveur", "check", str(pasted)]) == 1
    assert "DIFFERENT" in capsys.readouterr().out

    # « show » rend la version commentée ; le texte porte le même code, sans les commentaires.
    assert main(["releveur", "show"]) == 0
    shown = capsys.readouterr().out
    assert shown == program(commented=True) and shown.startswith("# Fulmar")
    assert "#" not in "".join(line.lstrip()[:1] for line in program().splitlines())
    assert ast.dump(ast.parse(shown)) == ast.dump(ast.parse(program()))


def test_text_refuses_a_bad_member(tmp_path, capsys):
    cert, _key, _pin = _certificate(tmp_path)
    args = ["--data-dir", str(tmp_path), "releveur", "text", "--member", "../x"]
    assert main([*args, "--hub", "hub.example:8470", "--cert", str(cert)]) == 2
