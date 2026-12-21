"""Le texte à coller (plan 2026-12-06-releveur, tâche 3 ; texte 0.4.0 : plan
2026-12-12-ecritures-ordre-signe, tâche 2)."""

import ast
import hashlib
import json
import re
import ssl
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from nas_agent.catalog.ops import build_catalog
from nas_agent.releveur import releveur as rv
from nas_agent.releveur import signing
from nas_agent.releveur import text as tx
from nas_agent.releveur.reads import encode, read_list
from nas_agent.releveur.text import (
    LOADER,
    MAX_TEXT_CHARS,
    TextTooLong,
    build_text,
    program,
    program_fingerprint,
    text_fingerprint,
    text_values,
)
from tests.orders_signer import Signer
from tests.test_releveur_program import _certificate


def flip(sig: str) -> str:
    """La signature au premier caractère changé : six bits réels, jamais ignorés au décodage."""
    return ("B" if sig[0] == "A" else "A") + sig[1:]


PIN_A, PIN_B = "a" * 64, "b" * 64
HUB_KEY = "M" * 43
TOKEN = "Tok_" + "x" * 39
ME = "abcd1234"
ALL = ["access.close", "packages.update", "dsm.update"]


def text(**kw) -> str:
    args = {
        "hub": "hub.example:8470",
        "pins": [PIN_A],
        "token": TOKEN,
        "member": ME,
        "hub_key": HUB_KEY,
    }
    args.update(kw)
    return build_text(**args)


def test_text_holds_the_program_fingerprint_not_the_program():
    t = text()
    assert "Z='" not in t
    assert f"R='{program_fingerprint()}'" in t.splitlines()
    assert program_fingerprint() == hashlib.sha256(program()).hexdigest()


def test_worst_case_text_stays_under_4400():
    host = "h" * 101 + ".x:3420"
    assert len(host) == 108
    keys = [Signer(origin="https://" + "c" * 60 + ".example:3410").text_key() for _ in range(4)]
    t = text(hub=host, pins=[PIN_A, PIN_B], allow=ALL, keys=keys)
    # 53 % des 8 192 au pire, mesuré le 2026-12-13 avec la mise à jour signée et le relais.
    assert len(t) < 4400
    assert len(text(hub="h" * 250 + ".io:65535", pins=[PIN_A, PIN_B], allow=ALL, keys=keys)) <= (
        MAX_TEXT_CHARS
    )


def test_read_only_text_has_empty_allow_and_keys():
    lines = text().splitlines()
    assert "A=''" in lines and "K=''" in lines


def test_allowed_actions_are_written_in_a_fixed_order():
    key = Signer().text_key()
    t = text(allow=["dsm.update", "access.close"], keys=[key])
    assert "A='access.close,dsm.update'" in t.splitlines()
    assert f"K='{key}'" in t.splitlines()


@pytest.mark.parametrize(
    ("allow", "keys"),
    [
        (["access.close"], []),
        (["reboot"], ["K"]),
        (["access.close", "access.close"], ["K"]),
        ([], ["K"]),
        (["access.close"], ["K"] * 5),
        (["access.close"], ["rs256 https://console.test:3410 AAAA"]),
        (["access.close"], ["es256 http://console.test:3410 " + "A" * 86]),
        (["access.close"], ["K,K"]),
        (["access.close"], ["K'"]),
    ],
)
def test_allow_and_keys_keep_their_shape(allow, keys):
    key = Signer().text_key()
    keys = [k.replace("K", key) if k.startswith("K") else k for k in keys]
    with pytest.raises(ValueError):
        text(allow=allow, keys=keys)


def test_fingerprint_is_the_same_for_every_nas():
    one = text()
    two = build_text(
        "10.0.0.2:9000",
        [PIN_A, PIN_B],
        "Other_" + "y" * 40,
        "ffff0000",
        allow=["access.close"],
        keys=[Signer().text_key()],
        hub_key="K" * 43,
    )
    assert one != two
    assert text_fingerprint(one) == text_fingerprint(two)
    other = text(reads=[["Core.System", "info", 3]])
    assert text_fingerprint(other) != text_fingerprint(one)


def test_the_releveur_computes_the_same_fingerprint():
    key = Signer().text_key()
    t = text(allow=["access.close"], keys=[key])
    rv.load(t)
    assert rv.F == text_fingerprint(t)


def test_text_values_are_read_strictly():
    key = Signer().text_key()
    t = text(allow=["access.close"], keys=[key])
    assert text_values(t) == {
        "H": "hub.example:8470",
        "P": PIN_A,
        "T": TOKEN,
        "I": ME,
        "A": "access.close",
        "K": key,
        "M": HUB_KEY,
        "B": "",
        "R": program_fingerprint(),
    }
    with pytest.raises(ValueError):
        text_values(t.replace(f"I='{ME}'\n", ""))
    with pytest.raises(ValueError):
        text_values(t.replace(f"M='{HUB_KEY}'\n", ""))
    with pytest.raises(ValueError):
        text_values(t + "R='" + "0" * 64 + "'\n")


@pytest.mark.parametrize(
    ("hub", "pins", "token", "member"),
    [
        ("hub.example", [PIN_A], TOKEN, ME),
        ("hub'; reboot; '.example:1", [PIN_A], TOKEN, ME),
        ("hub.example:1", [], TOKEN, ME),
        ("hub.example:1", [PIN_A, PIN_B, PIN_A], TOKEN, ME),
        ("hub.example:1", ["A" * 64], TOKEN, ME),
        ("hub.example:1", [PIN_A], "short", ME),
        ("hub.example:1", [PIN_A], "x" * 40 + "'", ME),
        ("hub.example:1", [PIN_A], TOKEN, "nas00001"),
        ("hub.example:1", [PIN_A], TOKEN, "abcd123'"),
    ],
)
def test_header_values_keep_their_shape(hub, pins, token, member):
    with pytest.raises(ValueError):
        build_text(hub, pins, token, member, hub_key=HUB_KEY)


@pytest.mark.parametrize("key", ["", "M" * 42, "M" * 44, "M" * 42 + "'", "M" * 42 + "="])
def test_hub_key_keeps_its_shape(key):
    with pytest.raises(ValueError):
        text(hub_key=key)


def test_text_carries_the_hub_key_and_the_release_keys():
    t = text()
    assert f"M='{HUB_KEY}'" in t.splitlines()
    assert text_values(t)["M"] == HUB_KEY
    for key in signing.RELEASE_KEYS.values():
        assert key in t
    assert "signed by Cape Pebble" in t.splitlines()[1]


def test_program_carries_the_read_list_and_stays_python_38():
    tree = ast.parse(program().decode(), feature_version=(3, 8))
    listed = [
        node.value
        for node in tree.body
        if isinstance(node, ast.Assign) and [t.id for t in node.targets] == ["R"]
    ]
    assert len(listed) == 1
    assert ast.literal_eval(listed[0]) == encode(read_list(build_catalog()))
    assert program().decode().startswith("# Fulmar")


# Ce qui trahirait un commentaire en français dans le texte (retour d'essai du 2026-12-21 : le
# texte se colle dans DSM et se relit sur la page de vérification ; il est en anglais, comme le
# code, la ligne de commande et les journaux de l'agent).
FRENCH = re.compile(
    r"\b(le|la|les|du|des|une|ce|cette|et|ou|sur|par|avec|au|aux|est|dans|qui|que|plus)\b", re.I
)


def test_the_text_is_ascii_and_its_comments_are_english():
    t = text()
    assert t.isascii()
    comments = [
        line.strip()
        for line in t.splitlines()
        if line.lstrip().startswith("#") and not line.startswith("#!")
    ]
    assert len(comments) >= 6
    assert [line for line in comments if FRENCH.search(line)] == []
    assert "https://fulmar.watch/en/verify" in t


def test_loader_is_python_38_syntax_and_standard_library():
    tree = ast.parse(LOADER, feature_version=(3, 8))
    names = {a.name for n in ast.walk(tree) if isinstance(n, ast.Import) for a in n.names}
    assert names == {"base64", "hashlib", "http.client", "json", "os", "re", "ssl", "sys"}
    # Hors bibliothèque standard, seule la vérification Ed25519 de cryptography, livrée avec DSM.
    froms = {n.module for n in ast.walk(tree) if isinstance(n, ast.ImportFrom)}
    assert froms == {"cryptography.hazmat.primitives.asymmetric.ed25519"}
    assert LOADER in text()


def test_token_appears_once_and_only_in_its_line():
    t = text()
    assert t.count(TOKEN) == 1
    assert f"T='{TOKEN}'" in t.splitlines()


def test_shell_part_is_valid_and_quiet():
    t = text()
    check = subprocess.run(["sh", "-n"], input=t.encode(), check=False)  # noqa: S607
    assert check.returncode == 0
    lines = t.splitlines()
    # Toute sortie part dans /dev/null dès après les valeurs : DSM la garderait lisible.
    assert lines.index("exec >/dev/null 2>&1") == lines.index(f"R='{program_fingerprint()}'") + 1
    shared = ("/tmp", "/volume")  # noqa: S108 - ce qu'on vérifie absent
    assert not [line for line in lines if line.startswith(shared) or any(d in line for d in shared)]


def test_too_long_is_refused(monkeypatch):
    monkeypatch.setattr(tx, "MAX_TEXT_CHARS", 1000)
    with pytest.raises(TextTooLong):
        text()


def test_shell_gestures_in_a_sandbox(tmp_path):
    """Le texte joué tel quel, `/run` et `/usr/bin/python3` redirigés, `systemctl` simulé."""
    t = text()
    run = tmp_path / "run"
    (run / "systemd/system").mkdir(parents=True)
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    (bin_dir / "systemctl").write_text(f'#!/bin/sh\necho "$@" >> {tmp_path}/systemctl.log\n')
    (bin_dir / "systemctl").chmod(0o755)
    played = t.replace("/run/", f"{run}/").replace("/usr/bin/python3", sys.executable)
    copy = run / "esynoscheduler.script.4242.Fulmar"
    copy.write_text(played)
    env = {"PATH": f"{bin_dir}:/usr/bin:/bin"}
    subprocess.run(["sh", str(copy)], env=env, check=True)  # noqa: S603, S607
    assert (run / "fulmar/l.py").read_text() == LOADER.replace("/run/", f"{run}/")
    assert (run / "fulmar/task.sh").read_text() == played
    assert (run / "fulmar/from").read_text().strip() == str(copy)
    assert (run / "fulmar").stat().st_mode & 0o777 == 0o700
    assert (run / "fulmar/task.sh").stat().st_mode & 0o077 == 0
    unit = (run / "systemd/system/fulmar.service").read_text()
    assert unit == (
        "[Service]\nExecStart=/usr/bin/python3 -I /run/fulmar/l.py\n"
        "Restart=on-failure\nRestartSec=30\n"
    ).replace("/run/", f"{run}/").replace("/usr/bin/python3", sys.executable)
    assert (tmp_path / "systemctl.log").read_text() == "daemon-reload\nrestart fulmar\n"
    # La copie lisible par tous que DSM laisse dans /run est effacée.
    assert not copy.exists()


def test_the_readable_copy_is_removed_even_when_the_install_fails(tmp_path):
    """Revue du 2026-12-07 (B5) : la copie que DSM laisse lisible par tous porte le jeton. Elle
    disparaît dès qu'elle est recopiée, et à toute sortie, même sur une erreur."""
    t = text()
    lines = t.splitlines()
    trap = lines.index("""trap 'rm -f "$0"' EXIT""")
    assert trap == lines.index("exec >/dev/null 2>&1") + 1
    copied = next(i for i, line in enumerate(lines) if line.startswith('cp "$0"'))
    assert 'rm -f "$0"' in lines[copied]
    assert copied < next(i for i, line in enumerate(lines) if line.startswith("cat >"))
    for broken in ("cat >/run/fulmar/l.py", "mkdir -p /run/fulmar"):
        run = tmp_path / broken.replace("/", "_").replace(" ", "_").replace(">", "")
        (run / "systemd/system").mkdir(parents=True)
        played = t.replace("/run/", f"{run}/").replace(
            broken.replace("/run/", f"{run}/"), "/nonexistent/command"
        )
        copy = run / "esynoscheduler.script.4242.Fulmar"
        copy.write_text(played)
        done = subprocess.run(["sh", str(copy)], env={"PATH": "/usr/bin:/bin"}, check=False)  # noqa: S603, S607
        assert not copy.exists()
        if broken.startswith("mkdir"):
            assert done.returncode != 0


# Le chargeur, joué tel quel sous Python, contre un dépôt TLS local qui sert un programme.


def _loader_in(tmp_path, hub: str, pins: str, program_bytes: bytes, keys=None):
    """Le chargeur du texte, chemins redirigés dans `tmp_path`, et son texte de tâche."""
    task = tmp_path / "task.sh"
    keep = tmp_path / "keep/"
    task.write_text(
        f"H='{hub}'\nP='{pins}'\nM='{HUB_KEY}'\nR='{hashlib.sha256(program_bytes).hexdigest()}'\n"
    )
    source = LOADER if keys is None else tx.loader(keys)
    loader = source.replace("/run/fulmar/task.sh", str(task)).replace(
        '"/root/.fulmar/"', f'"{keep}/"'
    )
    (tmp_path / "l.py").write_text(loader)
    return keep / "program"


def _run_loader(tmp_path) -> subprocess.CompletedProcess:
    return subprocess.run(  # noqa: S603
        [sys.executable, "-I", str(tmp_path / "l.py")],
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )


@pytest.fixture
def served(tmp_path):
    """Un dépôt TLS local qui sert `state["body"]` sous `/v1/program/<empreinte>`."""
    cert, key, pin = _certificate(tmp_path)
    state = {"body": b"", "sha": "", "hits": 0}

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            state["hits"] += 1
            if self.path == "/v1/program/" + state["sha"]:
                self.send_response(200)
                self.send_header("Content-Length", str(len(state["body"])))
                self.end_headers()
                self.wfile.write(state["body"])
            else:
                self.send_response(404)
                self.end_headers()

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(cert, key)
    server.socket = ctx.wrap_socket(server.socket, server_side=True)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f"127.0.0.1:{server.server_address[1]}", pin, state
    server.shutdown()


GOOD = b'print("PROGRAMME LANCE", __name__)\n'


def test_loader_runs_only_bytes_of_fingerprint_r(tmp_path, served):
    hub, pin, state = served
    state["sha"] = hashlib.sha256(GOOD).hexdigest()
    kept = _loader_in(tmp_path, hub, pin, GOOD)

    state["body"] = GOOD + b"#x"  # le hub sert d'autres octets
    done = _run_loader(tmp_path)
    assert done.returncode == 1 and "PROGRAMME" not in done.stdout and not kept.exists()

    state["body"] = GOOD
    done = _run_loader(tmp_path)
    assert done.returncode == 0 and "PROGRAMME LANCE __main__" in done.stdout
    assert kept.read_bytes() == GOOD


def test_loader_runs_its_kept_copy_without_the_hub(tmp_path, served):
    hub, pin, state = served
    state["sha"], state["body"] = hashlib.sha256(GOOD).hexdigest(), GOOD
    _loader_in(tmp_path, hub, pin, GOOD)
    assert _run_loader(tmp_path).returncode == 0
    hits = state["hits"]
    done = _run_loader(tmp_path)
    assert done.returncode == 0 and "PROGRAMME LANCE" in done.stdout
    assert state["hits"] == hits


def test_loader_takes_a_fresh_copy_when_the_kept_one_is_altered(tmp_path, served):
    hub, pin, state = served
    state["sha"], state["body"] = hashlib.sha256(GOOD).hexdigest(), GOOD
    kept = _loader_in(tmp_path, hub, pin, GOOD)
    kept.parent.mkdir()
    kept.write_bytes(b'print("ALTERE")\n')
    done = _run_loader(tmp_path)
    assert done.returncode == 0 and "ALTERE" not in done.stdout and kept.read_bytes() == GOOD


def test_loader_refuses_another_certificate(tmp_path, served):
    hub, _pin, state = served
    state["sha"], state["body"] = hashlib.sha256(GOOD).hexdigest(), GOOD
    kept = _loader_in(tmp_path, hub, "0" * 64, GOOD)
    done = _run_loader(tmp_path)
    assert done.returncode == 1 and "PROGRAMME" not in done.stdout and not kept.exists()
    assert state["hits"] == 0


def test_loader_without_hub_nor_copy_fails_and_retries_later(tmp_path):
    _loader_in(tmp_path, "127.0.0.1:1", "0" * 64, GOOD)
    assert _run_loader(tmp_path).returncode == 1


def test_loader_reads_at_most_two_megabytes(tmp_path, served):
    hub, pin, state = served
    big = b"#" * (1 << 21) + b"\n"
    state["sha"], state["body"] = hashlib.sha256(big).hexdigest(), big
    kept = _loader_in(tmp_path, hub, pin, big)
    assert _run_loader(tmp_path).returncode == 1 and not kept.exists()


def test_loader_head_values_are_the_text_ones():
    """Le chargeur lit H, P, M, B et R dans la copie du texte, comme le programme."""
    assert re.search(r"\[HPMBR\]", LOADER)
    assert '"/run/fulmar/task.sh"' in LOADER and "TLSv1_3" in LOADER


# La mise à jour signée (conception 2026-12-13-mise-a-jour-signee, section 4).

NEW = b'print("NOUVELLE VERSION", RUN)\n'


def _signed_update(tmp_path, number=4001, body=NEW, base=GOOD, key=None, key_id="P1"):
    """Une clé de publication d'essai, et le fichier `update` qu'écrit le releveur."""
    key = key or Ed25519PrivateKey.generate()
    sha = hashlib.sha256(body).hexdigest()
    update = {
        "n": number,
        "r": sha,
        "k": key_id,
        "s": signing.sign_update(number, sha, key),
        "b": hashlib.sha256(base).hexdigest(),
        "h": HUB_KEY,
    }
    keep = tmp_path / "keep"
    keep.mkdir(exist_ok=True)
    (keep / "update").write_text(json.dumps(update))
    return {"P1": signing.public_key(key)}, update


def test_loader_runs_an_accepted_update_signed_by_cape_pebble(tmp_path, served):
    hub, pin, state = served
    keys, update = _signed_update(tmp_path)
    state["sha"], state["body"] = update["r"], NEW
    kept = _loader_in(tmp_path, hub, pin, GOOD, keys=keys)
    done = _run_loader(tmp_path)
    assert done.returncode == 0, done.stderr
    assert f"NOUVELLE VERSION {update['r']}" in done.stdout
    assert kept.read_bytes() == NEW


@pytest.mark.parametrize(
    "spoil",
    [
        lambda u: u.update(s=flip(u["s"])),
        lambda u: u.update(n=u["n"] + 1),
        lambda u: u.update(b="0" * 64),
        lambda u: u.update(k="P2"),
        lambda u: u.update(r=u["r"] + "\n"),
        lambda u: u.update(n=True),
        lambda u: u.pop("b"),
        lambda u: u.update(h="Z" * 43),
        lambda u: u.pop("h"),
    ],
)
def test_loader_falls_back_to_r_when_the_update_is_not_right(tmp_path, served, spoil):
    hub, pin, state = served
    keys, update = _signed_update(tmp_path)
    spoil(update)
    (tmp_path / "keep" / "update").write_text(json.dumps(update))
    state["sha"], state["body"] = hashlib.sha256(GOOD).hexdigest(), GOOD
    _loader_in(tmp_path, hub, pin, GOOD, keys=keys)
    done = _run_loader(tmp_path)
    assert done.returncode == 0 and "PROGRAMME LANCE" in done.stdout
    assert "NOUVELLE" not in done.stdout


def test_loader_without_cryptography_stays_on_r(tmp_path, served):
    hub, pin, state = served
    keys, _update = _signed_update(tmp_path)
    state["sha"], state["body"] = hashlib.sha256(GOOD).hexdigest(), GOOD
    _loader_in(tmp_path, hub, pin, GOOD, keys=keys)
    loader = tmp_path / "l.py"
    loader.write_text(loader.read_text().replace("from cryptography.", "from nocryptography."))
    done = _run_loader(tmp_path)
    assert done.returncode == 0 and "PROGRAMME LANCE" in done.stdout


def test_loader_refuses_hub_bytes_that_are_not_the_update(tmp_path, served):
    hub, pin, state = served
    keys, update = _signed_update(tmp_path)
    state["sha"], state["body"] = update["r"], NEW + b"#autre"
    _loader_in(tmp_path, hub, pin, GOOD, keys=keys)
    done = _run_loader(tmp_path)
    assert done.returncode == 1 and "NOUVELLE" not in done.stdout


def test_loader_carries_the_release_keys():
    for key_id, key in signing.RELEASE_KEYS.items():
        assert f'"{key_id}":"{key}"' in LOADER


def test_test_release_keys_reach_the_loader_and_the_fingerprint(monkeypatch):
    """`FULMAR_RELEASE_KEYS` (essais seulement) : les textes de ce hub admettent la clé d'essai,
    et leur empreinte n'est plus celle des textes publiés."""
    official = tx.current_text_fingerprint()
    test_key = signing.public_key(Ed25519PrivateKey.generate())
    monkeypatch.setenv("FULMAR_RELEASE_KEYS", f"P1:{test_key}")
    t = text()
    assert f'"P1":"{test_key}"' in t
    assert signing.RELEASE_KEYS["P1"] not in t
    assert tx.current_text_fingerprint() == text_fingerprint(t) != official


def test_the_text_has_no_percent_sign():
    """DSM refuse une tâche dont le texte porte « % » (erreur 117, sonde du 2026-12-13 sur le NAS
    d'essai) : ni le chargeur ni le gabarit n'en ont."""
    assert "%" not in text(allow=ALL, keys=[Signer().text_key()])


# Le texte « par le relais » (conception 2026-12-13-depot-par-le-relais, section 6) : sans
# épinglage, le certificat vérifié par les autorités de DSM ; la boîte du relais, ligne B.

BOX = "b0" * 16


def test_a_relay_text_has_no_pin_and_names_its_box():
    t = text(hub="api.nasrelay.com:443", pins=[], box=BOX)
    values = text_values(t)
    assert values["P"] == "" and values["B"] == BOX
    assert text_values(text())["B"] == ""
    # La boîte, propre au NAS, ne compte pas dans l'empreinte, comme H, P et T.
    assert text_fingerprint(t) == text_fingerprint(text())


@pytest.mark.parametrize(
    "kw",
    [
        {"pins": [], "box": ""},  # ni épinglage ni boîte : refusé
        {"pins": [PIN_A], "box": BOX},  # épinglage et boîte : l'un ou l'autre
        {"pins": [], "box": "short"},
        {"pins": [], "box": "b0" * 15 + "b'"},
        {"pins": [], "box": "B0" * 16},
    ],
)
def test_relay_values_keep_their_shape(kw):
    with pytest.raises(ValueError):
        text(hub="api.nasrelay.com:443", **kw)


def test_loader_without_pin_checks_the_certificate_authorities():
    """Sans `P`, le chargeur vérifie le certificat et le nom de l'hôte par les autorités du
    système, au lieu d'épingler."""
    assert "create_default_context()" in LOADER
    assert 'if C["P"]' in LOADER


def test_loader_without_pin_refuses_an_unknown_certificate(tmp_path, served):
    hub, _pin, state = served
    state["sha"], state["body"] = hashlib.sha256(GOOD).hexdigest(), GOOD
    kept = _loader_in(tmp_path, hub, "", GOOD)
    done = _run_loader(tmp_path)
    assert done.returncode == 1 and "PROGRAMME" not in done.stdout and not kept.exists()
    assert state["hits"] == 0
