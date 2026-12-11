"""Le texte à coller (plan 2026-12-06-releveur, tâche 3)."""

import ast
import secrets
import subprocess
import sys

import pytest

from nas_agent.catalog.ops import build_catalog
from nas_agent.releveur import releveur as rv
from nas_agent.releveur.reads import encode, read_list
from nas_agent.releveur.text import (
    MAX_TEXT_CHARS,
    TextTooLong,
    build_text,
    decode_program,
    program,
    text_fingerprint,
)

PIN_A, PIN_B = "a" * 64, "b" * 64
TOKEN = "Tok_" + "x" * 39


def test_fits_in_dsm_with_the_longest_header_values():
    host = "h" * 250 + ".io"
    text = build_text(f"{host}:65535", [PIN_A, PIN_B], "t" * 64)
    assert len(text) <= MAX_TEXT_CHARS


def test_same_fingerprint_on_every_nas_of_a_version():
    one = build_text("hub.example:8470", [PIN_A], TOKEN)
    two = build_text("10.0.0.2:9000", [PIN_A, PIN_B], "Other_" + "y" * 40)
    assert one != two
    assert text_fingerprint(one) == text_fingerprint(two)
    other = build_text("hub.example:8470", [PIN_A], TOKEN, reads=[["Core.System", "info", 3]])
    assert text_fingerprint(other) != text_fingerprint(one)


def test_the_releveur_computes_the_same_fingerprint():
    text = build_text("hub.example:8470", [PIN_A], TOKEN)
    rv.load(text)
    assert rv.F == text_fingerprint(text)
    assert rv.C == {"H": "hub.example:8470", "P": PIN_A, "T": TOKEN}


@pytest.mark.parametrize(
    ("hub", "pins", "token"),
    [
        ("hub.example", [PIN_A], TOKEN),
        ("hub'; reboot; '.example:1", [PIN_A], TOKEN),
        ("hub.example:1", [], TOKEN),
        ("hub.example:1", [PIN_A, PIN_B, PIN_A], TOKEN),
        ("hub.example:1", ["A" * 64], TOKEN),
        ("hub.example:1", [PIN_A], "short"),
        ("hub.example:1", [PIN_A], "x" * 40 + "'"),
    ],
)
def test_header_values_keep_their_shape(hub, pins, token):
    with pytest.raises(ValueError):
        build_text(hub, pins, token)


def test_program_carries_the_read_list_and_stays_python_38():
    text = build_text("hub.example:8470", [PIN_A], TOKEN)
    source = decode_program(text)
    assert source == program()
    tree = ast.parse(source, feature_version=(3, 8))
    listed = [
        node.value
        for node in tree.body
        if isinstance(node, ast.Assign) and [t.id for t in node.targets] == ["R"]
    ]
    assert len(listed) == 1
    assert ast.literal_eval(listed[0]) == encode(read_list(build_catalog()))


def test_program_in_the_text_is_the_source_code_with_one_space_per_level():
    """Sans commentaires et avec une espace par niveau de retrait au lieu de quatre (pour tenir
    dans les 8 192 caractères), le programme du texte reste le même code que la source."""
    shipped, source = program(), program(commented=True)
    assert ast.dump(ast.parse(shipped)) == ast.dump(ast.parse(source))

    def depths(text):
        lines = [x for x in text.split("\n") if x.strip() and not x.lstrip().startswith("#")]
        return {len(x) - len(x.lstrip(" ")) for x in lines}

    assert depths(shipped) == {d // 4 for d in depths(source)}
    assert max(depths(shipped)) >= 5


def test_token_appears_once_and_only_in_its_line():
    text = build_text("hub.example:8470", [PIN_A], TOKEN)
    assert text.count(TOKEN) == 1
    assert f"T='{TOKEN}'" in text.splitlines()


def test_shell_part_is_valid_and_quiet():
    text = build_text("hub.example:8470", [PIN_A], TOKEN)
    check = subprocess.run(["sh", "-n"], input=text.encode(), check=False)  # noqa: S607
    assert check.returncode == 0
    lines = text.splitlines()
    # Toute sortie part dans /dev/null dès après les valeurs : DSM la garderait lisible.
    assert lines.index("exec >/dev/null 2>&1") == 7
    shared = ("/tmp", "/volume")  # noqa: S108 - ce qu'on vérifie absent
    assert not [line for line in lines if line.startswith(shared) or any(d in line for d in shared)]


def test_too_long_is_refused():
    # Du hasard ne se compresse pas : la limite tombe.
    reads = [["Core.Share", "list", 1, {"x": secrets.token_hex(3000)}]]
    with pytest.raises(TextTooLong):
        build_text("hub.example:8470", [PIN_A], TOKEN, reads=reads)


def test_shell_gestures_in_a_sandbox(tmp_path):
    """Le texte joué tel quel, `/run` et `/usr/bin/python3` redirigés, `systemctl` simulé."""
    text = build_text("hub.example:8470", [PIN_A], TOKEN)
    run = tmp_path / "run"
    (run / "systemd/system").mkdir(parents=True)
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    (bin_dir / "systemctl").write_text(f'#!/bin/sh\necho "$@" >> {tmp_path}/systemctl.log\n')
    (bin_dir / "systemctl").chmod(0o755)
    played = text.replace("/run/", f"{run}/").replace("/usr/bin/python3", sys.executable)
    copy = run / "esynoscheduler.script.4242.Fulmar"
    copy.write_text(played)
    env = {"PATH": f"{bin_dir}:/usr/bin:/bin"}
    subprocess.run(["sh", str(copy)], env=env, check=True)  # noqa: S603, S607
    assert (run / "fulmar/r.py").read_text() == program()
    assert (run / "fulmar/task.sh").read_text() == played
    assert (run / "fulmar/from").read_text().strip() == str(copy)
    assert (run / "fulmar").stat().st_mode & 0o777 == 0o700
    assert (run / "fulmar/task.sh").stat().st_mode & 0o077 == 0
    unit = (run / "systemd/system/fulmar.service").read_text()
    assert unit == (
        "[Service]\nExecStart=/usr/bin/python3 -I /run/fulmar/r.py\n"
        "Restart=on-failure\nRestartSec=30\n"
    ).replace("/run/", f"{run}/").replace("/usr/bin/python3", sys.executable)
    assert (tmp_path / "systemctl.log").read_text() == "daemon-reload\nrestart fulmar\n"
    # La copie lisible par tous que DSM laisse dans /run est effacée.
    assert not copy.exists()


def test_the_readable_copy_is_removed_even_when_the_install_fails(tmp_path):
    """Revue du 2026-12-07 (B5) : la copie que DSM laisse lisible par tous porte le jeton. Elle
    disparaît dès qu'elle est recopiée, et à toute sortie, même sur une erreur."""
    text = build_text("hub.example:8470", [PIN_A], TOKEN)
    lines = text.splitlines()
    assert lines[8] == """trap 'rm -f "$0"' EXIT"""
    copied = next(i for i, line in enumerate(lines) if line.startswith('cp "$0"'))
    assert 'rm -f "$0"' in lines[copied]
    assert copied < next(i for i, line in enumerate(lines) if "python3" in line)
    for broken in ("/usr/bin/python3", "mkdir -p /run/fulmar"):
        run = tmp_path / broken.replace("/", "_").replace(" ", "_")
        (run / "systemd/system").mkdir(parents=True)
        played = text.replace("/run/", f"{run}/").replace(
            broken.replace("/run/", f"{run}/"), "/nonexistent/command"
        )
        copy = run / "esynoscheduler.script.4242.Fulmar"
        copy.write_text(played)
        done = subprocess.run(["sh", str(copy)], env={"PATH": "/usr/bin:/bin"}, check=False)  # noqa: S603, S607
        assert done.returncode != 0
        assert not copy.exists()
        assert not (run / "systemd/system/fulmar.service").exists()
