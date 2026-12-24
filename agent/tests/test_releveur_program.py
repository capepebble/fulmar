"""Le programme du releveur (plan 2026-12-06-releveur, tâche 2), essayé sur le Mac avec des
doubles : faux `synowebapi`, faux `/proc`, serveur TLS local."""

from __future__ import annotations

import ast
import datetime as dt
import gzip
import hashlib
import json
import os
import ssl
import stat
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from importlib.resources import files
from pathlib import Path

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

from nas_agent.catalog.model import Each
from nas_agent.catalog.ops import build_catalog
from nas_agent.dsm.gateway import DsmError, DsmUnsupported
from nas_agent.engine import _each_value_ok
from nas_agent.releveur import releveur as rv
from nas_agent.releveur.reads import encode, read_list
from tests.orders_signer import Signer
from tests.real_nas import nas_responses

SOURCE = Path(rv.__file__).read_text()


def _text(
    hub="127.0.0.1:1",
    pins="ab" * 32,
    token="t" * 43,
    reads=None,
    member="abcd1234",
    allow="",
    keys="",
) -> str:
    """Un texte de tâche réduit à ses valeurs de tête (texte 0.4.0) ; pose la liste des lectures
    dans le module, comme le fait le programme servi (`nas_agent.releveur.text`)."""
    rv.R = encode(read_list(build_catalog())) if reads is None else reads
    r = hashlib.sha256(json.dumps(rv.R).encode()).hexdigest()
    return (
        f"#!/bin/sh\nH='{hub}'\nP='{pins}'\nT='{token}'\nI='{member}'\nA='{allow}'\n"
        f"K='{keys}'\nR='{r}'\n"
    )


def fake_api(responses):
    """`api(a, m, v, p)` du releveur, nourri des réponses enregistrées du NAS d'essai."""
    calls = []

    def api(a, m, v, p, g=None):
        calls.append((a, m, v, dict(p)))
        value = responses.get(f"SYNO.{a}.{m}")
        if isinstance(value, DsmError):
            return 0, value.code
        if value is None or isinstance(value, BaseException):
            return 0, 102
        return 1, value(dict(p)) if callable(value) else value

    return api, calls


def info_for(responses) -> dict:
    return {
        "SYNO." + e[0]: {"maxVersion": e[2], "minVersion": 1}
        for e in encode(read_list(build_catalog()))
        if not isinstance(responses.get(f"SYNO.{e[0]}.{e[1]}"), DsmUnsupported)
    }


def _imports(tree: ast.AST) -> set[str]:
    names = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            names |= {a.name.split(".")[0] for a in node.names}
        elif isinstance(node, ast.ImportFrom):
            names.add((node.module or "").split(".")[0])
    return names


def test_python_38_syntax_and_standard_library_only():
    """Le programme libre : bibliothèque standard seule, plus `cryptography` (livrée avec DSM)
    pour vérifier une mise à jour et sceller ou ouvrir les enveloppes du relais, et seulement là
    (conceptions 2026-12-13-mise-a-jour-signee et 2026-12-13-depot-par-le-relais)."""
    tree = ast.parse(SOURCE, feature_version=(3, 8))
    names = _imports(tree)
    assert names and names - {"cryptography"} <= set(sys.stdlib_module_names)
    users = [
        f.name
        for f in ast.walk(tree)
        if isinstance(f, ast.FunctionDef) and "cryptography" in _imports(f)
    ]
    assert set(users) == {
        "check_update",
        "drop_kdf",
        "drop_raw",
        "drop_hub_key",
        "drop_seal",
        "drop_open_answer",
        "drop_private",
    }


def test_the_protocol_needs_cryptography_only_to_check_an_order():
    """Le protocole des ordres, que porte le programme des actions : `cryptography` (présente dans
    le Python de DSM) seulement dans la vérification d'un ordre signé."""
    source = (files("nas_agent.releveur") / "protocol.py").read_text(encoding="utf-8")
    tree = ast.parse(source, feature_version=(3, 8))
    verify = next(
        n for n in ast.walk(tree) if isinstance(n, ast.FunctionDef) and n.name == "check_order"
    )
    names = _imports(tree)
    assert names - {"cryptography"} <= set(sys.stdlib_module_names)
    outside = [n for n in tree.body if n is not verify]
    assert "cryptography" not in set().union(*(_imports(n) for n in outside))
    assert "cryptography" in _imports(verify)


def test_the_free_program_has_no_code_that_writes():
    """Conception 2026-12-12-actions-payantes, section 3 : un NAS relié par un texte libre n'a
    pas le code pour écrire, ni même pour lire un ordre."""
    for absent in ("def check_order", "def take_orders", "def run_", "synologset1", "LICENCE_KEYS"):
        assert absent not in SOURCE, absent
    assert SOURCE.count("\n#@actions\n") == 1


def test_load_reads_header_and_fingerprints_without_values():
    rv.load(_text(token="a" * 43))
    first = rv.F
    assert rv.C["H"] == "127.0.0.1:1" and rv.C["T"] == "a" * 43
    key = Signer().text_key()
    rv.load(
        _text(
            hub="hub.example:8470",
            pins="cd" * 32,
            token="b" * 43,
            member="ffff0000",
            allow="access.close",
            keys=key,
        )
    )
    assert rv.F == first
    rv.load(_text(reads=[["Core.System", "info", 3]]))
    assert rv.F != first


def test_load_reads_the_seven_head_values():
    key = Signer().text_key()
    rv.load(_text(allow="access.close,dsm.update", keys=key))
    assert set(rv.C) == set("HPTIAKR")
    assert rv.ME == "abcd1234" and rv.C["A"] == "access.close,dsm.update" and rv.C["K"] == key
    assert not hasattr(rv, "ALLOW")


def test_survey_reads_every_call_with_engine_params(monkeypatch):
    responses = nas_responses()
    rv.load(_text())
    api, calls = fake_api(responses)
    monkeypatch.setattr(rv, "api", api)
    out = rv.survey(info_for(responses), slow=True)
    reads = read_list(build_catalog())
    done = {(a, m) for a, m, *_ in out}
    assert done == {(r.api[5:], r.method) for r in reads}
    # Les appels répétés reçoivent la valeur comme le moteur la donne : nom de dossier en JSON.
    snap = [c for c in calls if c[0] == "Core.Share.Snapshot" and c[1] == "list"]
    assert {json.loads(c[3]["name"]) for c in snap} >= {"essai", "docker"}
    # Une API absente du NAS : version 0, jamais appelée.
    absent = [e for e in out if e[0].startswith("ActiveBackup.")]
    assert absent and all(e[2] == 0 and e[4] == 0 for e in absent)
    assert not [c for c in calls if c[0].startswith("ActiveBackup.")]


def test_survey_skips_slow_calls_between_slow_rounds(monkeypatch):
    responses = nas_responses()
    rv.load(_text())
    api, calls = fake_api(responses)
    monkeypatch.setattr(rv, "api", api)
    rv.survey(info_for(responses), slow=False)
    assert ("Upgrade.Server", "check") not in {(a.split("Core.")[-1], m) for a, m, *_ in calls}
    assert not [c for c in calls if c[1] == "get_health_info"]


@pytest.mark.parametrize(
    "value",
    ["sata1", "/dev/sata1", "/dev/nvme0n1", "a b", "../x", "x" * 65, True, 5, 5.0, None, "é"],
)
@pytest.mark.parametrize("as_json", [False, True])
def test_repeat_filter_is_the_engine_filter(value, as_json):
    each = Each(source="a.b", items="i", key="k", as_json=as_json)
    assert rv.good(value, as_json) == _each_value_ok(value, each)


def test_hostile_names_are_skipped(monkeypatch):
    rv.load(
        _text(
            reads=[
                ["Core.Share", "list", 1],
                ["Core.Share.Snapshot", "list", 1, {}, [0, "shares", "name", 3, 1]],
            ]
        )
    )
    shares = [{"name": n} for n in ("ok", "a\x00b", "x" * 300, "ok", 'q"uote', "two", "three")]

    def api(a, m, v, p, g=None):
        return (1, {"shares": shares}) if m == "list" and a == "Core.Share" else (1, p)

    monkeypatch.setattr(rv, "api", api)
    out = rv.survey(
        {"SYNO.Core.Share": {"maxVersion": 1}, "SYNO.Core.Share.Snapshot": {"maxVersion": 1}}, False
    )
    names = ["ok", 'q"uote', "two"]
    assert [e[3] for e in out[1:]] == [{"name": json.dumps(n)} for n in names]
    assert out[2][5] == {"name": json.dumps('q"uote')}


def test_api_builds_an_argument_list_never_a_shell(monkeypatch):
    seen = {}

    class Done:
        stdout = b'{"success": false, "error": {"code": 105}}'

    def run(cmd, **kw):
        seen["cmd"], seen["kw"] = cmd, kw
        return Done()

    monkeypatch.setattr(rv.subprocess, "run", run)
    assert rv.api("Core.Share", "list", 1, {"name": '"a b"', "limit": 5}) == (0, 105)
    assert seen["cmd"] == [
        rv.B,
        "--exec",
        "api=SYNO.Core.Share",
        "method=list",
        "version=1",
        'name="a b"',
        "limit=5",
    ]
    assert "shell" not in seen["kw"]


def _proc(root: Path, cpu, avail, rx, rd, ticks):
    (root / "net").mkdir(parents=True, exist_ok=True)
    (root / "stat").write_text("cpu  " + " ".join(map(str, cpu)) + " 0 0\ncpu0 1 2 3\n")
    (root / "meminfo").write_text(
        f"MemTotal:  1000 kB\nMemFree: {avail - 300} kB\nMemAvailable: {avail} kB\n"
        "Buffers: 100 kB\nCached: 200 kB\n"
        "SwapTotal: 200 kB\nSwapFree: 150 kB\n"
    )
    (root / "loadavg").write_text("0.05 0.10 0.20 1/123 4567\n")
    (root / "net/dev").write_text(
        "Inter-|   Receive\n face |bytes\n"
        f"  eth0: {rx} 0 0 0 0 0 0 0 {rx // 2} 0 0 0 0 0 0 0\n"
        "    lo: 999 0 0 0 0 0 0 0 999 0 0 0 0 0 0 0\n"
        "docker0: 5 0 0 0 0 0 0 0 5 0 0 0 0 0 0 0\n"
    )
    (root / "diskstats").write_text(
        f"   8 0 sata1 1 0 {rd} 0 1 0 {rd * 2} 0 0 {ticks} 0\n"
        f"   8 1 sata1p1 1 0 {rd} 0 1 0 {rd} 0 0 {ticks} 0\n"
    )


def test_vitals_from_proc(tmp_path, monkeypatch):
    clock = iter([100.0, 105.0])
    monkeypatch.setattr(rv.time, "monotonic", lambda: next(clock))
    monkeypatch.setattr(rv, "PROC", str(tmp_path) + "/")
    _proc(tmp_path, [10, 0, 10, 80, 0, 0, 0, 0], avail=750, rx=1000, rd=10, ticks=100)
    first, state = rv.vitals(None)
    assert {m for m, _s, _v in first} == {
        "memory_pct",
        "swap_pct",
        "load_1m",
        "load_5m",
        "load_15m",
    }
    _proc(tmp_path, [40, 0, 30, 110, 20, 0, 0, 0], avail=500, rx=6000, rd=20, ticks=2600)
    values, _ = rv.vitals(state)
    got = {(m, s): v for m, s, v in values}
    assert got[("cpu_pct", "")] == 50  # 50 actifs sur 100
    assert got[("memory_pct", "")] == 50
    assert got[("swap_pct", "")] == 25
    assert got[("load_1m", "")] == 0.05
    assert got[("network_rx_bps", "eth0")] == 1000
    assert got[("network_rx_bps", "")] == 1000
    assert got[("network_tx_bps", "eth0")] == 500
    assert got[("disk_read_bps", "sata1")] == 1024
    assert got[("disk_write_bps", "sata1")] == 2048
    assert got[("disk_util_pct", "sata1")] == 50
    assert not [k for k in got if k[1] in ("lo", "docker0", "sata1p1")]


def _certificate(tmp_path: Path) -> tuple[Path, Path, str]:
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "fulmar-depot")])
    now = dt.datetime.now(dt.UTC)
    cert = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(1)
        .not_valid_before(now - dt.timedelta(days=1))
        .not_valid_after(now + dt.timedelta(days=30))
        .sign(key, hashes.SHA256())
    )
    cert_path, key_path = tmp_path / "c.pem", tmp_path / "k.pem"
    cert_path.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    key_path.write_bytes(
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
    )
    pin = hashlib.sha256(cert.public_bytes(serialization.Encoding.DER)).hexdigest()
    return cert_path, key_path, pin


@pytest.fixture
def depot(tmp_path):
    cert, key, pin = _certificate(tmp_path)
    got: list[dict] = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            body = self.rfile.read(int(self.headers["Content-Length"]))
            got.append({"path": self.path, "headers": dict(self.headers), "body": body})
            self.send_response(204)
            self.end_headers()

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(cert, key)
    server.socket = ctx.wrap_socket(server.socket, server_side=True)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f"127.0.0.1:{server.server_address[1]}", pin, got
    server.shutdown()


def test_send_pins_the_certificate_and_keeps_the_token_in_a_header(depot):
    hub, pin, got = depot
    rv.BOOT = "boot-1"
    rv.load(_text(hub=hub, pins=f"{'00' * 32},{pin}", token="T" * 43))
    assert rv.send("vitals", {"s": []}, "s" * 64, 1) == (204, b"")
    req = got[-1]
    assert req["path"] == "/v1/vitals"
    assert req["headers"]["Authorization"] == "Fulmar " + "s" * 64
    assert req["headers"]["Fulmar-Enroll"] == "T" * 43
    body = json.loads(gzip.decompress(req["body"]))
    assert body["k"] == "vitals" and body["b"] == "boot-1" and body["h"] == rv.F
    assert "T" * 43 not in json.dumps(body)
    assert rv.send("vitals", {"s": []}, "s" * 64, 0) == (204, b"")
    assert "Fulmar-Enroll" not in got[-1]["headers"]


def test_send_requires_tls_13(tmp_path):
    cert, key, pin = _certificate(tmp_path)

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            self.send_response(204)
            self.end_headers()

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.maximum_version = ssl.TLSVersion.TLSv1_2
    ctx.load_cert_chain(cert, key)
    server.socket = ctx.wrap_socket(server.socket, server_side=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    rv.BOOT = "boot-1"
    rv.load(_text(hub=f"127.0.0.1:{server.server_address[1]}", pins=pin))
    try:
        assert rv.send("vitals", {"s": []}, "5e" * 32, False) == (0, b"")
    finally:
        server.shutdown()


def test_send_refuses_another_certificate(depot):
    hub, _pin, got = depot
    rv.BOOT = "boot-1"
    rv.load(_text(hub=hub, pins="00" * 32))
    assert rv.send("survey", {"r": []}, "s" * 64, 1) == (0, b"")
    assert got == []


def test_counter_grows_across_restarts_of_the_same_boot(depot, monkeypatch):
    hub, pin, got = depot
    rv.BOOT = "boot-1"
    rv.load(_text(hub=hub, pins=pin))
    for t in (50.0, 50.001, 900.0):
        monkeypatch.setattr(rv.time, "monotonic", lambda t=t: t)
        rv.send("vitals", {"s": []}, "s" * 64, 0)
    n = [json.loads(gzip.decompress(r["body"]))["n"] for r in got]
    assert n == sorted(n) and len(set(n)) == 3


def test_secret_is_born_on_the_nas_and_kept(tmp_path, monkeypatch):
    monkeypatch.setattr(rv, "K", str(tmp_path / "k") + "/")
    first = rv.secret()
    assert len(first) == 64 and int(first, 16) >= 0
    assert rv.secret() == first
    assert (tmp_path / "k" / "secret").stat().st_mode & 0o777 == 0o600
    assert (tmp_path / "k").stat().st_mode & 0o777 == 0o700


def _task(name, enable=True, operation=None):
    """Une entrée de `SYNO.Core.EventScheduler list`, telle que DSM 7.4.1 la rend (NAS d'essai,
    2026-12-07)."""
    return {
        "depend_on_task": "",
        "description": "",
        "enable": enable,
        "event": "bootup",
        "extra": {},
        "last_exit_info": {},
        "notify_enable": False,
        "notify_if_error": False,
        "notify_mail": "",
        "operation": operation,
        "operation_type": "script",
        "owner": {"0": "root"},
        "run_the_same_time": False,
        "status": {},
        "task_name": name,
    }


def test_mine_reads_its_task_in_the_task_list(tmp_path, monkeypatch):
    """Essai sur le NAS d'essai du 2026-12-07 : `get` ne rend rien avec le nom entre guillemets
    (ni pour une tâche absente) ; `list` rend chaque tâche avec son nom, `enable` et son texte,
    identique au texte collé. Le releveur ne lit que `list`."""
    monkeypatch.setattr(rv, "D", str(tmp_path) + "/")
    text = _text()
    rv.load(text)
    (tmp_path / "from").write_text("/run/esynoscheduler.script.4242.Fulmar\n")
    answers = {}

    def api(a, m, v, p):
        assert (a, m, v, p) == ("Core.EventScheduler", "list", 1, {})
        return answers["list"]

    monkeypatch.setattr(rv, "api", api)
    other = _task("Nightly", operation="#!/bin/sh\n# pas Fulmar\n")
    answers["list"] = (1, [other, _task("Fulmar", operation=text)])
    assert rv.mine() == 1
    answers["list"] = (1, [_task("Fulmar", operation=text + "\n")])
    assert rv.mine() == 1
    answers["list"] = (1, [_task("Fulmar", enable=False, operation=text)])
    assert rv.mine() == 0
    answers["list"] = (1, [_task("Fulmar", operation=text.replace("H='", "H='x"))])
    assert rv.mine() == 0
    (tmp_path / "from").write_text("/somewhere/else\n")
    assert rv.mine() == 0


def test_only_a_task_list_without_its_name_says_the_task_is_gone(tmp_path, monkeypatch):
    """Revue du 2026-12-07 (B3) : « pas de réponse » n'est pas « tâche supprimée ». Le nom se
    compare exactement : une autre tâche qui cite « Fulmar » ne compte pas."""
    monkeypatch.setattr(rv, "D", str(tmp_path) + "/")
    text = _text()
    rv.load(text)
    (tmp_path / "from").write_text("/run/esynoscheduler.script.4242.Fulmar\n")
    answers = {}
    monkeypatch.setattr(rv, "api", lambda a, m, v, p: answers["list"])
    look_alike = [
        _task("Fulmar 2", operation=text),
        _task("Nightly", operation='echo "Fulmar"\n'),
        _task("fulmar", operation=text),
    ]
    answers["list"] = (1, look_alike)
    assert rv.mine() == -1
    answers["list"] = (1, [])
    assert rv.mine() == -1
    # synowebapi ne répond pas (démarrage, mise à jour, NAS saturé), ou rend autre chose : on ne
    # sait pas, on ne touche à rien.
    for unknown in ((0, -1), (0, 4800), (1, None), (1, {"tasks": []}), (1, ["Fulmar"])):
        answers["list"] = unknown
        assert rv.mine() == 2, unknown


def _scheduler(path, *tasks):
    """La base du planificateur de DSM 7.4.1 (table `task`, colonnes lues sur le NAS d'essai le
    2026-12-09), avec les tâches données : (nom, enable, operation)."""
    import sqlite3

    c = sqlite3.connect(path)
    c.execute(
        "CREATE TABLE task (task_name TEXT PRIMARY KEY NOT NULL, description TEXT, "
        "event TEXT NOT NULL, enable INTEGER DEFAULT 1, owner INTEGER NOT NULL, "
        "operation TEXT, operation_type TEXT, status TEXT)"
    )
    for name, enable, operation in tasks:
        c.execute(
            "INSERT INTO task VALUES (?, '', 'bootup', ?, 0, ?, 'script', '{}')",
            (name, enable, operation),
        )
    c.commit()
    c.close()


def test_mine_reads_the_scheduler_database_and_never_asks_dsm(tmp_path, monkeypatch):
    """Mesure du 2026-12-09 (NAS d'essai) : `SYNO.Core.EventScheduler list` fait écrire DSM dans
    sa base du planificateur à chaque appel (302 écritures pour 12 appels), et le contrôle de
    chaque minute tenait le disque éveillé. La tâche lit sa ligne dans la base, en lecture seule,
    sans appeler DSM, et la base n'est pas modifiée."""
    monkeypatch.setattr(rv, "D", str(tmp_path) + "/")
    text = _text()
    rv.load(text)
    (tmp_path / "from").write_text("/run/esynoscheduler.script.4242.Fulmar\n")
    db = tmp_path / "esynoscheduler.db"
    monkeypatch.setattr(rv, "SCHED", str(db))

    def no_dsm(*_args, **_kw):
        raise AssertionError("DSM appelé")

    monkeypatch.setattr(rv, "api", no_dsm)
    cases = [
        ([("Nightly", 1, "#!/bin/sh\n"), ("Fulmar", 1, text)], 1),
        ([("Fulmar", 1, text + "\n")], 1),
        ([("Fulmar", 0, text)], 0),
        ([("Fulmar", 1, text.replace("H='", "H='x"))], 0),
        ([("Fulmar 2", 1, text), ("fulmar", 1, text), ("Nightly", 1, 'echo "Fulmar"')], -1),
        ([], -1),
    ]
    for tasks, expected in cases:
        db.unlink(missing_ok=True)
        _scheduler(db, *tasks)
        before = (db.read_bytes(), db.stat().st_mtime_ns)
        assert rv.mine() == expected, tasks
        assert (db.read_bytes(), db.stat().st_mtime_ns) == before


def test_mine_asks_dsm_only_when_the_database_is_not_the_one_it_knows(tmp_path, monkeypatch):
    """Une autre version de DSM (base absente, autre table) : retour à la liste des tâches par
    DSM. Une base verrouillée un instant : on ne sait pas, on ne touche à rien."""
    import sqlite3

    monkeypatch.setattr(rv, "D", str(tmp_path) + "/")
    text = _text()
    rv.load(text)
    (tmp_path / "from").write_text("/run/esynoscheduler.script.4242.Fulmar\n")
    asked = []
    monkeypatch.setattr(
        rv, "api", lambda *a: asked.append(a) or (1, [_task("Fulmar", operation=text)])
    )
    monkeypatch.setattr(rv, "SCHED", str(tmp_path / "absent.db"))
    assert rv.mine() == 1 and len(asked) == 1
    other = tmp_path / "other.db"
    c = sqlite3.connect(other)
    c.execute("CREATE TABLE jobs (name TEXT)")
    c.commit()
    c.close()
    monkeypatch.setattr(rv, "SCHED", str(other))
    assert rv.mine() == 1 and len(asked) == 2
    db = tmp_path / "locked.db"
    _scheduler(db, ("Fulmar", 1, text))
    holder = sqlite3.connect(db, isolation_level=None)
    holder.execute("BEGIN EXCLUSIVE")
    monkeypatch.setattr(rv, "SCHED", str(db))
    monkeypatch.setattr(rv, "SCHED_WAIT", 0.1)
    try:
        assert rv.mine() == 2 and len(asked) == 2
    finally:
        holder.execute("ROLLBACK")
        holder.close()


def test_stop_after_removal_erases_program_copy_and_order_memory(tmp_path, monkeypatch):
    d, k = tmp_path / "run", tmp_path / "root"
    d.mkdir()
    k.mkdir()
    monkeypatch.setattr(rv, "D", str(d) + "/")
    monkeypatch.setattr(rv, "K", str(k) + "/")
    ran = []
    monkeypatch.setattr(rv.subprocess, "run", lambda cmd, **kw: ran.append(cmd))
    for name in ("l.py", "task.sh", "from"):
        (d / name).write_text("x")
    for name in ("secret", "program", "orders", "dsm-order"):
        (k / name).write_text("s")
    rv.stop(False)
    assert not d.exists() and (k / "secret").exists() and (k / "program").exists()
    rv.stop(True)
    # Supprimer la tâche ne laisse rien sur le NAS, pas même un dossier vide (essai du 2026-12-07).
    assert not k.exists()
    assert ran == [["systemctl", "daemon-reload"]] * 2


class RunAway(BaseException):
    """Hors de portée du `except Exception` de la boucle : une boucle qui ne s'arrête plus
    fait échouer l'essai au lieu de le bloquer."""


@pytest.fixture
def loop(tmp_path, monkeypatch):
    """La boucle de `main` avec des doubles : chaque tour avance l'horloge d'une minute."""
    d, k, proc = tmp_path / "run", tmp_path / "root", tmp_path / "proc"
    for p in (d, k, proc / "sys/kernel/random"):
        p.mkdir(parents=True)
    (d / "task.sh").write_text(_text())
    (proc / "sys/kernel/random/boot_id").write_text("boot-1\n")
    monkeypatch.setattr(rv, "D", str(d) + "/")
    monkeypatch.setattr(rv, "K", str(k) + "/")
    monkeypatch.setattr(rv, "PROC", str(proc) + "/")
    clock = {"t": 0.0}

    def tick():
        clock["t"] += 61.0
        if clock["t"] > 10 * 86400:
            raise RunAway("main never stopped")
        return clock["t"]

    monkeypatch.setattr(rv.time, "monotonic", tick)
    monkeypatch.setattr(rv.time, "sleep", lambda s: None)
    monkeypatch.setattr(rv, "vitals", lambda prev: ([["load_1m", "", 0.1]], (clock["t"], {})))
    monkeypatch.setattr(rv, "api", lambda a, m, v, p: (1, {}))

    class Now:
        def __init__(self, target, daemon):
            self.target = target

        def start(self):
            self.target()

    monkeypatch.setattr(rv.threading, "Thread", Now)
    # Le fil qui regarde la tâche quand la boucle attend a ses propres essais.
    monkeypatch.setattr(rv, "guard", lambda: None, raising=False)
    stopped = []
    monkeypatch.setattr(rv, "stop", lambda gone: stopped.append(gone))
    return stopped


def test_main_stops_and_forgets_when_its_task_is_gone_three_times(loop, monkeypatch):
    answers = iter([1, -1, 1, -1, -1, -1])
    monkeypatch.setattr(rv, "mine", lambda: next(answers))
    monkeypatch.setattr(rv, "send", lambda k, body, sec, enroll: (204, b""))
    rv.main()
    assert loop == [True]


def test_a_refused_releveur_goes_quiet_and_never_uninstalls_itself(loop, monkeypatch):
    """Décision du 2026-12-07 (revue, B1) : le releveur n'obéit à rien, pas même à un refus du
    hub. Refusé, il ne lit plus rien, n'efface rien et redemande une fois par heure ; seule la
    suppression de sa tâche dans DSM le retire."""
    monkeypatch.setattr(rv, "mine", lambda: 1)
    monkeypatch.setattr(rv, "api", lambda a, m, v, p, g=None: (1, {"SYNO.X": {"maxVersion": 1}}))
    sent, reads = [], []
    monkeypatch.setattr(rv, "vitals", lambda prev: reads.append(1) or ([], (0.0, {})))
    state = {"accept": 2}

    def send(k, body, sec, enroll):
        sent.append((k, body.get("s"), enroll, len(reads)))
        if state["accept"]:
            state["accept"] -= 1
            return 204, b""
        return 403, b""

    monkeypatch.setattr(rv, "send", send)
    turns, naps = [], []
    monkeypatch.setattr(rv, "mine", lambda: turns.append(1) or 1)
    monkeypatch.setattr(rv.time, "sleep", naps.append)
    with pytest.raises(RunAway):
        rv.main()
    # Jamais arrêté, rien d'effacé : dix jours de refus.
    assert loop == []
    # Et il dort entre deux tours : refusé ne veut pas dire tourner à vide.
    assert len(naps) >= len(turns) - 1 and min(naps) >= 0.5
    refused = sent[3:]
    # Refusé, il ne lit plus ses constantes ni DSM : il redemande, à vide, une fois par heure.
    assert len({n for _k, _s, _e, n in refused}) == 1
    assert all((k, s) == ("vitals", []) for k, s, _e, _n in refused)
    hours = 10 * 24
    assert 0.4 * hours < len(refused) < 1.1 * hours


def test_a_releveur_accepted_again_resumes(loop, monkeypatch):
    """Une base du hub restaurée, un secret de nouveau connu : il reprend seul."""
    monkeypatch.setattr(rv, "mine", lambda: 1)
    monkeypatch.setattr(rv, "api", lambda a, m, v, p, g=None: (1, {"SYNO.X": {"maxVersion": 1}}))
    monkeypatch.setattr(
        rv, "vitals", lambda prev: ([["load_1m", "", 0.1]], (rv.time.monotonic(), {}))
    )
    sent = []
    state = {"full": 0, "refused": 0}

    def send(k, body, sec, enroll):
        ages = [age for age, _values in body.get("s") or []]
        sent.append((k, ages))
        if k == "vitals" and ages:
            state["full"] += 1
        # Le refus tombe sur un envoi de constantes : six relevés sont alors en attente.
        if state["full"] >= 2 and state["refused"] < 20:
            state["refused"] += 1
            return 403, b""
        return 204, b""

    monkeypatch.setattr(rv, "send", send)
    with pytest.raises(RunAway):
        rv.main()
    first = next(i for i, (k, ages) in enumerate(sent) if k == "vitals" and ages)
    usual = max(sent[first][1])
    after = sent[first + 21 :]
    assert [k for k, _ages in after].count("survey") > 100
    # Les constantes d'avant le refus ne repartent pas : le hub refuserait leur âge.
    resumed = next(ages for k, ages in after if k == "vitals" and ages)
    assert len(resumed) == 6 and max(resumed) <= usual * 1.5


def test_a_refused_releveur_asks_hourly_even_when_the_hub_is_down(loop, monkeypatch):
    monkeypatch.setattr(rv, "mine", lambda: 1)
    monkeypatch.setattr(rv, "api", lambda a, m, v, p, g=None: (1, {"SYNO.X": {"maxVersion": 1}}))
    sent = []

    def send(k, body, sec, enroll):
        sent.append(k)
        # Accepté, puis refusé une fois, puis plus de réponse du tout.
        return (204 if len(sent) == 1 else 403 if len(sent) == 2 else 0), b""

    monkeypatch.setattr(rv, "send", send)
    with pytest.raises(RunAway):
        rv.main()
    hours = 10 * 24
    assert 0.4 * hours < len(sent) < 1.1 * hours


def test_main_stops_but_keeps_its_secret_when_its_task_is_disabled(loop, monkeypatch):
    monkeypatch.setattr(rv, "mine", lambda: 0)
    monkeypatch.setattr(rv, "send", lambda k, body, sec, enroll: (204, b""))
    rv.main()
    assert loop == [False]


# --- Revue du 2026-12-07 ---


def test_first_gesture_is_to_enroll(loop, monkeypatch):
    """B5 : le jeton du texte sert avant toute lecture, pour ne servir qu'à ce NAS."""
    order = []
    monkeypatch.setattr(rv, "mine", lambda: order.append("mine") or 0)
    monkeypatch.setattr(rv, "vitals", lambda prev: order.append("vitals") or ([], (0.0, {})))
    monkeypatch.setattr(
        rv,
        "send",
        lambda k, body, sec, enroll: order.append((k, body.get("s"), enroll)) or (204, b""),
    )
    rv.main()
    assert order[0] == ("vitals", [], 1)


def test_no_survey_is_sent_without_the_api_table(loop, monkeypatch):
    """A4 : sans SYNO.API.Info, tout serait dit absent du NAS ; on réessaie, on ne dépose pas."""
    asked = []

    def api(a, m, v, p, g=None):
        asked.append(a)
        return (0, -1) if a == "API.Info" else (1, {})

    sent = []
    monkeypatch.setattr(rv, "api", api)
    monkeypatch.setattr(rv, "mine", lambda: 1)
    monkeypatch.setattr(rv, "send", lambda k, body, sec, enroll: sent.append(k) or (204, b""))
    with pytest.raises(RunAway):
        rv.main()
    assert "survey" not in sent
    # Réessayé à peu près chaque minute, pas toutes les dix.
    assert asked.count("API.Info") > 0.4 * len([k for k in sent if k == "vitals"])


def test_unreadable_vitals_do_not_stop_the_survey(loop, monkeypatch):
    """A5 : les constantes à part."""

    def broken(prev):
        raise KeyError("MemAvailable")

    sent, naps = [], []
    monkeypatch.setattr(rv, "vitals", broken)
    monkeypatch.setattr(rv, "mine", lambda: 1)
    monkeypatch.setattr(rv, "api", lambda a, m, v, p, g=None: (1, {"SYNO.X": {"maxVersion": 1}}))
    monkeypatch.setattr(rv, "send", lambda k, body, sec, enroll: sent.append(k) or (204, b""))
    monkeypatch.setattr(rv.time, "sleep", naps.append)
    with pytest.raises(RunAway):
        rv.main()
    assert sent.count("survey") > 100
    # Ni pause d'erreur : la boucle garde sa cadence (sa tâche reste vérifiée chaque minute).
    assert 25 not in naps


def test_not_knowing_never_stops_nor_forgets(loop, monkeypatch):
    """B3 : tant que DSM ne dit rien, le releveur continue et garde son secret."""
    monkeypatch.setattr(rv, "mine", lambda: 2)
    monkeypatch.setattr(rv, "send", lambda k, body, sec, enroll: (204, b""))
    with pytest.raises(RunAway):
        rv.main()
    assert loop == []


def test_three_times_gone_between_silences_stops(loop, monkeypatch):
    answers = iter([-1, 2, -1, 2, 2, -1])
    monkeypatch.setattr(rv, "mine", lambda: next(answers))
    monkeypatch.setattr(rv, "send", lambda k, body, sec, enroll: (204, b""))
    rv.main()
    assert loop == [True]


def test_a_secret_file_that_is_not_a_secret_is_replaced(tmp_path, monkeypatch):
    """B6 : une coupure juste après l'ajout peut laisser un fichier vide."""
    k = tmp_path / "k"
    k.mkdir()
    monkeypatch.setattr(rv, "K", str(k) + "/")
    for content in ("", "pas un secret\n", "5e" * 31):
        (k / "secret").write_text(content)
        (k / "new").write_text("reste d'une écriture interrompue")
        got = rv.secret()
        assert len(got) == 64 and int(got, 16) >= 0
        assert (k / "secret").read_text() == got and not (k / "new").exists()
        assert (k / "secret").stat().st_mode & 0o777 == 0o600
        assert rv.secret() == got


def test_an_answer_too_large_is_an_error_not_a_lost_survey(monkeypatch):
    """B7 : une lecture énorme est dite en erreur ; le reste du relevé part."""

    class Done:
        def __init__(self, n):
            self.stdout = b'{"success": true, "data": {"x": "' + b"y" * n + b'"}}'

    size = {"n": 10}
    monkeypatch.setattr(rv.subprocess, "run", lambda cmd, **kw: Done(size["n"]))
    assert rv.api("Core.Share", "list", 1, {}) == (1, {"x": "y" * 10})
    size["n"] = (1 << 20) + 1
    assert rv.api("Core.Share", "list", 1, {}) == (0, -2)
    # Le relevé a aussi un total : une fois dépassé, les lectures suivantes sont dites en erreur.
    size["n"] = 1000
    budget = [2500]
    assert [rv.api("Core.Share", "list", 1, {}, budget)[0] for _ in range(3)] == [1, 1, 0]
    assert rv.api("Core.Share", "list", 1, {}, budget) == (0, -2)


def test_survey_gives_each_read_the_budget(monkeypatch):
    rv.load(_text(reads=[["Core.Share", "list", 1], ["Core.System", "info", 1]]))
    budgets = []
    monkeypatch.setattr(rv, "api", lambda a, m, v, p, g=None: budgets.append(g) or (1, {}))
    info = {"SYNO.Core.Share": {"maxVersion": 1}, "SYNO.Core.System": {"maxVersion": 1}}
    rv.survey(info, False)
    assert budgets[0] is budgets[1] and budgets[0] == [3 << 20]


def test_windows_are_computed_on_the_nas_at_read_time(monkeypatch):
    """A1 : la fenêtre « depuis 24 heures » n'est pas une date écrite dans le texte."""
    rv.load(
        _text(
            reads=[
                [
                    "Core.SyslogClient.Log",
                    "list",
                    1,
                    {"logtype": "connection"},
                    0,
                    1,
                    0,
                    {"date_from": 86400},
                ],
                ["Core.System", "info", 1],
            ]
        )
    )
    monkeypatch.setattr(rv.time, "time", lambda: 1_800_000_125.7)
    monkeypatch.setattr(rv, "api", lambda a, m, v, p, g=None: (1, dict(p)))
    info = {"SYNO.Core.SyslogClient.Log": {"maxVersion": 1}, "SYNO.Core.System": {"maxVersion": 1}}
    out = rv.survey(info, False)
    start = 1_800_000_120 - 86400
    assert out[0] == [
        "Core.SyslogClient.Log",
        "list",
        1,
        {"logtype": "connection", "date_from": start},
        1,
        {"logtype": "connection", "date_from": start},
        {"date_from": 86400},
    ]
    assert len(out[1]) == 6
    # La liste du texte n'est pas modifiée d'un relevé à l'autre.
    assert rv.R[0][3] == {"logtype": "connection"}


def test_memory_is_counted_as_dsm_counts_it(tmp_path, monkeypatch):
    """Essai sur le NAS d'essai du 2026-12-07 (DS420+, DSM 7.4.1) : à la même seconde, DSM disait
    47 % (`real_usage`) et MemAvailable aurait donné 60 %. DSM compte la mémoire prise moins le
    libre, les tampons et le cache, arrondi par défaut ; la courbe ne saute pas au passage de
    l'agent au releveur."""
    monkeypatch.setattr(rv, "PROC", str(tmp_path) + "/")
    (tmp_path / "net").mkdir()
    (tmp_path / "stat").write_text("cpu  1 0 1 8 0 0 0 0 0 0\n")
    (tmp_path / "meminfo").write_text(
        "MemTotal: 1795352 kB\nMemFree: 114208 kB\nMemAvailable: 725152 kB\n"
        "Buffers: 23068 kB\nCached: 798904 kB\nSReclaimable: 56556 kB\n"
    )
    (tmp_path / "loadavg").write_text("0 0 0 1/1 1\n")
    (tmp_path / "net/dev").write_text("h\nh\n")
    (tmp_path / "diskstats").write_text("")
    values, _ = rv.vitals(None)
    assert ["memory_pct", "", 47] in values


def test_vitals_on_an_old_kernel_and_with_a_bond(tmp_path, monkeypatch):
    """A5 et D1 : pas de MemAvailable avant le noyau 3.14 ; un agrégat redit ses membres."""
    clock = iter([100.0, 101.0])
    monkeypatch.setattr(rv.time, "monotonic", lambda: next(clock))
    monkeypatch.setattr(rv, "PROC", str(tmp_path) + "/")
    (tmp_path / "net").mkdir()

    def write(rx):
        (tmp_path / "stat").write_text("cpu  1 0 1 8 0 0 0 0 0 0\n")
        (tmp_path / "meminfo").write_text(
            "MemTotal: 1000 kB\nMemFree: 100 kB\nBuffers: 50 kB\nCached: 250 kB\n"
        )
        (tmp_path / "loadavg").write_text("0 0 0 1/1 1\n")
        (tmp_path / "diskstats").write_text("")
        row = "%6s: %d 0 0 0 0 0 0 0 %d 0 0 0 0 0 0 0\n"
        (tmp_path / "net/dev").write_text(
            "h\nh\n"
            + row % ("bond0", rx, rx)
            + row % ("eth0", rx // 2, rx // 2)
            + row % ("eth1", rx // 2, rx // 2)
        )

    write(0)
    first, state = rv.vitals(None)
    assert ["memory_pct", "", 60] in first
    write(1000)
    got = {(m, s): v for m, s, v in rv.vitals(state)[0]}
    assert got[("network_rx_bps", "")] == 1000 and got[("network_tx_bps", "")] == 1000
    assert got[("network_rx_bps", "bond0")] == 1000 and got[("network_rx_bps", "eth0")] == 500


def test_an_unreachable_hub_does_not_make_the_releveur_read_more(loop, monkeypatch):
    """Essai du 2026-12-07 : un dépôt injoignable (le Mac en veille, le hub arrêté) ne doit pas
    faire relire tout DSM plus souvent. Avant, chaque relevé raté était refait trois minutes
    plus tard : trois fois plus de lectures de DSM tant que le hub ne répondait pas."""
    clock = {"t": 0.0}

    def sleep(seconds):
        clock["t"] += seconds
        if clock["t"] > 10 * 3600:
            raise RunAway("ten hours")

    monkeypatch.setattr(rv.time, "monotonic", lambda: clock["t"])
    monkeypatch.setattr(rv.time, "sleep", sleep)
    monkeypatch.setattr(rv, "mine", lambda: 1)
    monkeypatch.setattr(rv, "api", lambda a, m, v, p, g=None: (1, {"SYNO.X": {"maxVersion": 1}}))
    sent = []
    monkeypatch.setattr(rv, "send", lambda k, body, sec, enroll: sent.append(k) or (0, b""))
    with pytest.raises(RunAway):
        rv.main()
    # Dix heures, un relevé complet toutes les dix minutes : soixante, pas deux cents.
    assert 55 <= sent.count("survey") <= 62
    # Et il ne s'arrête ni n'efface rien : injoignable n'est pas refusé.
    assert loop == []


# La veille des disques (conception du 2026-12-09) : le relevé complet attend le réveil.


def test_rest_reads_the_hibernation_setting_of_dsm(tmp_path, monkeypatch):
    info = tmp_path / "synoinfo.conf"
    monkeypatch.setattr(rv, "SYNOINFO", str(info))
    assert rv.rest() == 0
    for text, expected in (
        ('standby_force="yes"\nstandbytimer="20"\n', 1200),
        ('standbytimer="0"\n', 0),
        ('usb_standbytimer="30"\n', 0),
        ("standbytimer=10\n", 600),
        ('standbytimer="vingt"\n', 0),
    ):
        info.write_text(text)
        assert rv.rest() == expected, text


def test_only_spinning_disks_count(tmp_path, monkeypatch):
    """Disques à plateaux dont DSM dit s'ils dorment (`syno_spindown`) ; sdq, à plateaux mais sans
    cet état, ne compte pas : le releveur ne saurait pas le laisser dormir."""
    disks = (("sata1", "1", True), ("sata2", "1", True), ("sdq", "1", False))
    for name, rotational, flag in (*disks, ("nvme0n1", "0", True), ("md0", "1", False)):
        q = tmp_path / name / "queue"
        q.mkdir(parents=True)
        (q / "rotational").write_text(rotational + "\n")
        (tmp_path / name / "device").mkdir()
        if flag:
            (tmp_path / name / "device" / "syno_spindown").write_text("0\n")
    (tmp_path / "loop0").mkdir()
    monkeypatch.setattr(rv, "SYS", str(tmp_path) + "/")
    assert rv.spinning() == {"sata1", "sata2"}
    assert rv.asleep("sata1") is False
    (tmp_path / "sata1" / "device" / "syno_spindown").write_text("1\n")
    assert rv.asleep("sata1") is True
    assert rv.asleep("sdq") is False
    # Sans /sys/block lisible : aucun disque, jamais d'arrêt de la tâche.
    monkeypatch.setattr(rv, "SYS", str(tmp_path / "absent") + "/")
    assert rv.spinning() == set()


def _resting_loop(
    monkeypatch, *, rest, busy, seen=None, disks=frozenset({"sata1"}), sleeping=lambda n: False
):
    """La boucle de `main` (fixture `loop` : une minute par tour), les disques à plateaux `disks`
    (sata1 par défaut) ;
    `busy(n)` dit si quelqu'un d'autre a touché le disque avant la n-ième lecture des constantes,
    `sleeping(n)` si DSM le dit endormi à ce moment (par défaut, jamais).
    Rend les relevés faits (le numéro de la dernière lecture des constantes avant chacun) et les
    `z` envoyés avec les constantes. `rest` : la veille réglée dans DSM, en secondes (vrai : 10
    minutes) ; `seen["t"]` : l'heure de la lecture en cours, pour `busy`."""
    standby = 600 if rest is True else 0 if rest is False else rest
    monkeypatch.setattr(rv, "rest", lambda: standby)
    monkeypatch.setattr(rv, "spinning", lambda: set(disks))
    monkeypatch.setattr(rv, "mine", lambda: 1)
    monkeypatch.setattr(rv, "api", lambda a, m, v, p, g=None: (1, {"SYNO.X": {"maxVersion": 1}}))
    io = {"n": 0, "count": 0}
    monkeypatch.setattr(rv, "asleep", lambda d: sleeping(io["n"]))

    def vitals(prev):
        io["n"] += 1
        t = rv.time.monotonic()
        if seen is not None:
            seen["t"] = t
        if busy(io["n"]):
            io["count"] += 1
        cur = {"dsata1": (io["count"] * 4096, 0, io["count"])}
        return [["load_1m", "", 0.1]], (t, cur)

    monkeypatch.setattr(rv, "vitals", vitals)
    surveys, rests = [], []

    def send(k, body, sec, enroll):
        if k == "survey":
            surveys.append(io["n"])
        elif "z" in body:
            rests.append(body["z"])
        return 204, b""

    monkeypatch.setattr(rv, "send", send)
    with pytest.raises(RunAway):
        rv.main()
    return surveys, rests


def test_left_alone_the_disks_sleep_and_the_survey_waits(loop, monkeypatch):
    """Veille réglée, personne d'autre sur le disque : un relevé au départ, puis au plus tard
    toutes les 6 heures, au lieu de toutes les 10 minutes ; les constantes disent « au repos »."""
    surveys, rests = _resting_loop(monkeypatch, rest=True, busy=lambda n: False)
    days = 10
    assert days * 4 - 4 <= len(surveys) <= days * 4 + 4
    assert rests and rests.count(1) > 0.9 * len(rests)


def test_someone_else_on_the_disk_brings_the_survey_back(loop, monkeypatch):
    """Le disque sert (accès, sauvegardes, tâches de DSM) : il est réveillé de toute façon, le
    relevé garde son heure, toutes les 10 minutes environ."""
    surveys, rests = _resting_loop(monkeypatch, rest=True, busy=lambda n: True)
    assert len(surveys) > 10 * 24 * 4
    assert rests.count(1) < 0.1 * len(rests)


def test_without_spinning_disks_the_standby_setting_changes_nothing(loop, monkeypatch):
    """NAS tout SSD (ou disques que le releveur ne reconnaît pas) avec une veille réglée dans
    DSM : aucun disque ne s'arrête, le relevé garde son heure, toutes les 10 minutes environ, et
    les constantes ne disent jamais « au repos »."""
    surveys, rests = _resting_loop(monkeypatch, rest=True, busy=lambda n: False, disks=set())
    assert len(surveys) > 10 * 24 * 4
    assert rests.count(1) == 0


def test_after_a_wake_from_elsewhere_the_survey_follows_at_once(loop, monkeypatch):
    """Essai du 2026-12-09 : réveillé par autre chose, le disque tourne de toute façon. Le relevé
    qui attendait son créneau de 10 minutes le tenait éveillé jusqu'à 10 minutes de plus ; au
    repos, il part au tour qui suit le réveil, quel que soit le moment du réveil."""
    wakes = list(range(40, 4000, 37))
    surveys, rests = _resting_loop(
        monkeypatch,
        rest=True,
        busy=set(wakes).__contains__,
        sleeping=lambda n: not any(w <= n < w + 2 for w in wakes),
    )
    lags = [min(s for s in surveys if s >= w) - w for w in wakes if any(s >= w for s in surveys)]
    assert len(lags) > 50
    assert max(lags) == 0
    assert rests.count(1) > 0.8 * len(rests)


def test_dsm_putting_the_disk_to_sleep_is_not_someone_else(loop, monkeypatch):
    """Essai du 2026-12-09 : vers 9 minutes sans accès (veille à 10), DSM écrit lui-même sur le
    disque, puis encore en le mettant en veille. Compté comme un accès d'autrui, il faisait partir
    un relevé qui réveillait le disque 12 secondes après sa mise en veille ; le disque ne dormait
    jamais. Horloge fine (2 secondes par lecture de l'heure), une journée."""
    clock = {"t": 0.0}

    def tick():
        clock["t"] += 2.0
        if clock["t"] > 86400:
            raise RunAway("one day")
        return clock["t"]

    monkeypatch.setattr(rv.time, "monotonic", tick)
    seen = {"t": 0.0}
    dsm = {"last": 0.0, "step": 0}

    def survey(info, slow):
        dsm.update(last=clock["t"], step=0)
        return []

    def busy(n):
        # DSM compte depuis le dernier accès qui n'est pas le sien : il synchronise vers
        # 9 minutes, met en veille à 10, puis ne touche plus au disque.
        idle = seen["t"] - dsm["last"]
        if dsm["step"] == 0 and idle >= 540:
            dsm["step"] = 1
            return True
        if dsm["step"] == 1 and idle >= 600:
            dsm["step"] = 2
            return True
        return False

    monkeypatch.setattr(rv, "survey", survey)
    surveys, rests = _resting_loop(
        monkeypatch, rest=600, busy=busy, seen=seen, sleeping=lambda n: dsm["step"] == 2
    )
    assert 1 <= len(surveys) <= 6
    assert rests.count(1) > 0.9 * len(rests)


@pytest.mark.parametrize("sync", [True, False])
def test_dsm_counts_its_sleep_from_the_last_access_whoever_made_it(loop, monkeypatch, sync):
    """Essai du 2026-12-10 : DSM compte la veille depuis le dernier accès, d'où qu'il vienne. Un
    accès d'autrui tombé là où le releveur attendait la mise en veille de DSM était pris pour elle
    et ignoré ; DSM mettait alors le disque en veille dix minutes après cet accès, et ce geste de
    DSM, pris cette fois pour un accès d'autrui, faisait partir un relevé : le disque restait
    éveillé dix minutes de plus, ou se réveillait aussitôt endormi (veille à 15 h 58 min 03,
    réveil à 15 h 58 min 16). Horloge fine (2 secondes par lecture de l'heure), une journée, des
    accès d'autrui à intervalles variés, dont certains tombent entre 7 min 30 s et 12 minutes
    après le relevé ; `sync` : DSM lit ou écrit aussi vers 9 minutes (pas toujours)."""
    clock = {"t": 0.0}

    def tick():
        clock["t"] += 2.0
        if clock["t"] > 86400:
            raise RunAway("one day")
        return clock["t"]

    monkeypatch.setattr(rv.time, "monotonic", tick)
    seen = {"t": 0.0}
    gaps = [1987.0, 503.0, 1500.0, 611.0, 2400.0, 700.0, 1300.0, 560.0]
    disk = {"last": 0.0, "step": 0, "asleep": False, "at": 0.0, "next": gaps[0]}
    foreign, unexplained, woken = [], [], []

    def survey(info, slow):
        t = clock["t"]
        if disk["asleep"] and t - disk["at"] < 120:
            woken.append(t)
        if not any(0 <= t - f <= 180 for f in foreign):
            unexplained.append(t)
        disk.update(last=t, step=0, asleep=False)
        return []

    def busy(n):
        t = seen["t"]
        if t >= disk["next"]:
            foreign.append(t)
            disk["next"] += gaps[len(foreign) % len(gaps)]
            disk.update(last=t, step=0, asleep=False)
            return True
        idle = t - disk["last"]
        if disk["step"] == 0 and idle >= 540:
            disk["step"] = 1
            if sync:
                return True
        if disk["step"] == 1 and idle >= 600:
            disk.update(step=2, asleep=True, at=t)
            return True
        return False

    monkeypatch.setattr(rv, "survey", survey)
    _resting_loop(monkeypatch, rest=600, busy=busy, seen=seen, sleeping=lambda n: disk["asleep"])
    assert len(foreign) > 40
    assert woken == []
    # Le premier relevé, puis au plus un toutes les 6 heures sans accès d'autrui juste avant.
    assert len(unexplained) <= 6


def test_without_hibernation_the_survey_keeps_its_ten_minutes(loop, monkeypatch):
    surveys, rests = _resting_loop(monkeypatch, rest=False, busy=lambda n: False)
    assert len(surveys) > 10 * 24 * 4
    assert set(rests) == {0}


def test_its_own_survey_does_not_count_as_someone_else(loop, monkeypatch):
    """DSM écrit pendant le relevé et juste après (jusqu'à 40 secondes mesurées) : ce n'est pas
    un réveil venu d'ailleurs, sinon le disque ne dormirait jamais."""
    marks = {"dirty": False}

    def survey(info, slow):
        marks["dirty"] = True
        return []

    def busy(n):
        moved, marks["dirty"] = marks["dirty"], False
        return moved

    monkeypatch.setattr(rv, "survey", survey)
    surveys, rests = _resting_loop(monkeypatch, rest=True, busy=busy)
    assert len(surveys) <= 10 * 4 + 4
    assert rests.count(1) > 0.9 * len(rests)


def test_a_command_to_the_disk_without_data_does_not_count(loop, monkeypatch):
    """Essai du 2026-12-09 : `hdparm -C` (état du disque) ou une lecture S.M.A.R.T. passent par
    le disque sans lire ni écrire de données ; seul le temps d'activité bouge. Ce n'est pas un
    réveil venu d'ailleurs."""
    monkeypatch.setattr(rv, "rest", lambda: True)
    monkeypatch.setattr(rv, "spinning", lambda: {"sata1"})
    monkeypatch.setattr(rv, "mine", lambda: 1)
    monkeypatch.setattr(rv, "api", lambda a, m, v, p, g=None: (1, {"SYNO.X": {"maxVersion": 1}}))
    ticks = {"n": 0}

    def vitals(prev):
        ticks["n"] += 1
        return [["load_1m", "", 0.1]], (rv.time.monotonic(), {"dsata1": (4096, 8192, ticks["n"])})

    monkeypatch.setattr(rv, "vitals", vitals)
    surveys = []
    monkeypatch.setattr(
        rv,
        "send",
        lambda k, body, sec, enroll: (surveys.append(1) if k == "survey" else None) or (204, b""),
    )
    with pytest.raises(RunAway):
        rv.main()
    assert len(surveys) <= 10 * 4 + 4


def test_the_run_number_only_grows_and_is_kept_private(tmp_path, monkeypatch):
    """Revue du 2026-12-16 : chaque marche du programme porte un numéro plus grand que la
    précédente, gardé sur le NAS, au moins l'heure ; le hub refuse un dépôt d'une marche passée."""
    k = tmp_path / "k"
    monkeypatch.setattr(rv, "K", str(k) + "/")
    monkeypatch.setattr(rv.time, "time", lambda: 1_800_000_000.4)
    first = rv.epoch()
    assert first == 1_800_000_000
    assert (k / "epoch").read_text() == str(first)
    assert (k / "epoch").stat().st_mode & 0o777 == 0o600
    # Relancé dans la même seconde, ou l'horloge revenue en arrière : il croît quand même.
    assert rv.epoch() == first + 1
    monkeypatch.setattr(rv.time, "time", lambda: 1_000.0)
    assert rv.epoch() == first + 2
    # L'horloge a avancé : au moins l'heure.
    monkeypatch.setattr(rv.time, "time", lambda: 1_900_000_000.0)
    assert rv.epoch() == 1_900_000_000
    # Fichier abîmé : il repart de l'heure.
    (k / "epoch").write_text("pas un nombre")
    assert rv.epoch() == 1_900_000_000


def test_the_run_number_survives_a_disk_that_refuses_to_write(tmp_path, monkeypatch):
    monkeypatch.setattr(rv, "K", str(tmp_path / "k") + "/")
    monkeypatch.setattr(rv.time, "time", lambda: 1_800_000_000.0)

    def full(path, data):
        raise OSError("disk full")

    monkeypatch.setattr(rv, "write_private", full)
    assert rv.epoch() == 1_800_000_000


def test_every_deposit_carries_the_run_number(depot, monkeypatch):
    hub, pin, got = depot
    monkeypatch.setattr(rv, "BOOT", "boot-1", raising=False)
    rv.load(_text(hub=hub, pins=pin, token="T" * 43))
    monkeypatch.setattr(rv, "EPOCH", 1_800_000_123)
    assert rv.send("vitals", {"s": []}, "s" * 64, 0) == (204, b"")
    assert json.loads(gzip.decompress(got[-1]["body"]))["e"] == 1_800_000_123
    # Hors de main() (essais, programme lancé à la main) : pas de numéro, pas de champ.
    monkeypatch.setattr(rv, "EPOCH", 0)
    assert rv.send("vitals", {"s": []}, "s" * 64, 0) == (204, b"")
    assert "e" not in json.loads(gzip.decompress(got[-1]["body"]))


def test_removing_the_task_also_erases_the_run_number(tmp_path, monkeypatch):
    k, d = tmp_path / "k", tmp_path / "d"
    k.mkdir()
    d.mkdir()
    (k / "epoch").write_text("12")
    monkeypatch.setattr(rv, "K", str(k) + "/")
    monkeypatch.setattr(rv, "D", str(d) + "/")
    monkeypatch.setattr(rv.subprocess, "run", lambda *a, **kw: None)
    rv.stop(1)
    assert not (k / "epoch").exists()


# « Revérifier maintenant » (2026-12-21) : le hub demande un relevé complet par sa réponse à un
# dépôt (« s »), ou le programme se le demande après un ordre exécuté ; le relevé part au tour
# suivant, au plus un toutes les deux minutes, même si un hub insiste.


def test_a_survey_is_asked_only_by_s_equal_one():
    assert rv.asked(b'{"o": [], "s": 1}') is True
    for data in (b'{"o": []}', b'{"s": true}', b'{"s": "1"}', b"not json", b"[1]"):
        assert rv.asked(data) is False


def test_an_asked_survey_starts_at_once_but_at_most_every_two_minutes(monkeypatch):
    monkeypatch.setattr(rv, "AGAIN", [0])
    st = {"run": 0, "last": 500.0, "ext": 0, "forced": -1e9}
    assert rv.force(st, 1000.0) is False
    rv.AGAIN[0] = 1
    assert rv.force(st, 1000.0) is True
    assert st["ext"] == 1 and st["last"] < 0 and rv.AGAIN[0] == 0
    # Redemandé une minute plus tard : gardé, parti à deux minutes.
    rv.AGAIN[0] = 1
    st.update(last=1000.0, ext=0)
    assert rv.force(st, 1060.0) is False and rv.AGAIN[0] == 1
    assert rv.force(st, 1121.0) is True
    # Pas pendant un relevé en cours.
    rv.AGAIN[0] = 1
    st["run"] = 1
    assert rv.force(st, 1500.0) is False


def test_a_survey_refused_for_coming_too_soon_is_done_again_once():
    """Un hub d'avant la 0.7.0 refuse deux relevés à moins d'une minute : celui qui suit un ordre
    se perdait, et le suivant attendait dix minutes, six heures quand les disques dorment."""
    st = {"last": 1000.0, "ext": 0, "late": 0}
    rv.too_soon(st, 429)
    # Le relevé part quand 600 secondes ont passé depuis `last` : ici, 65 secondes après l'autre.
    assert st["last"] + 600 == 1065.0 and st["ext"] == 1
    # Refusé encore : le rythme ordinaire reprend, un hub qui refuse toujours ne fait pas relire
    # DSM sans fin.
    st.update(last=1065.0, ext=0)
    rv.too_soon(st, 429)
    assert (st["last"], st["ext"]) == (1065.0, 0)
    # Accepté : la fois suivante aura droit à son nouvel essai.
    rv.too_soon(st, 204)
    rv.too_soon(st, 429)
    assert st["last"] + 600 == 1130.0 and st["ext"] == 1


# --- Revue complète du 2026-12-23 ---


def test_what_the_hub_cannot_read_does_not_leave_again(loop, monkeypatch):
    """Un dépôt refusé pour sa forme (400) repartait tel quel, refusé pour toujours : le NAS
    devenait muet pour un nom ou une date. Il est jeté, et le suivant repart neuf."""
    monkeypatch.setattr(rv, "mine", lambda: 1)
    monkeypatch.setattr(rv, "api", lambda a, m, v, p, g=None: (1, {"SYNO.X": {"maxVersion": 1}}))
    waiting = [["a" * 64, "done", None, "x"]]
    monkeypatch.setattr(rv, "outcomes", lambda: list(waiting))
    monkeypatch.setattr(rv, "settled", lambda told: [waiting.remove(o) for o in told])
    sizes = []

    def send(k, body, sec, enroll):
        if k != "vitals" or not body.get("s"):
            return 204, b""
        sizes.append(len(body["s"]))
        return (400 if body.get("o") else 204), b""

    monkeypatch.setattr(rv, "send", send)
    with pytest.raises(RunAway):
        rv.main()
    assert waiting == [] and set(sizes) == {6}


def test_a_nas_with_many_disks_still_deposits(tmp_path, monkeypatch):
    """Trois valeurs par disque : au-delà de 80 disques (châssis d'extension), le hub refusait."""
    from nas_agent.deposit.model import MAX_VALUES

    proc = tmp_path / "proc"
    (proc / "net").mkdir(parents=True)
    monkeypatch.setattr(rv, "PROC", str(proc) + "/")
    (proc / "meminfo").write_text("MemTotal: 100 kB\nMemFree: 50 kB\n")
    (proc / "loadavg").write_text("0.1 0.2 0.3 1/2 3\n")

    def turn(n):
        (proc / "stat").write_text(f"cpu {n} 0 0 {n} 0 0 0 0\n")
        (proc / "net/dev").write_text(f"a\nb\n eth0: {n} 0 0 0 0 0 0 0 {n} 0\n")
        (proc / "diskstats").write_text(
            "".join(f"8 {i} sata{i} 0 0 {n} 0 0 0 {n} 0 0 {n} 0\n" for i in range(1, 181))
        )

    turn(1)
    _, state = rv.vitals(None)
    turn(2)
    values, _ = rv.vitals((state[0] - 5, state[1]))
    names = {v[0] for v in values}
    assert len(values) <= MAX_VALUES
    assert {"cpu_pct", "network_rx_bps", "disk_util_pct"} <= names


class _Left(BaseException):
    pass


@pytest.mark.parametrize("seen, gone", [(0, False), (-1, True)])
def test_a_hub_that_never_ends_its_answer_does_not_hide_the_task(monkeypatch, seen, gone):
    """La boucle attend un hub qui répond octet par octet : un fil à part regarde quand même la
    tâche, et arrête tout quand elle est désactivée ou supprimée."""
    clock = {"t": 0.0}
    monkeypatch.setattr(rv.time, "monotonic", lambda: clock["t"])
    monkeypatch.setattr(rv.time, "sleep", lambda s: clock.update(t=clock["t"] + s))
    monkeypatch.setattr(rv, "mine", lambda: seen)
    offs, stopped = [], []
    monkeypatch.setattr(rv, "off", lambda: offs.append(clock["t"]))
    monkeypatch.setattr(rv, "stop", stopped.append)

    def leave(code):
        raise _Left(code)

    monkeypatch.setattr(rv.os, "_exit", leave)
    rv.WATCH.update(at=0.0, misses=0)
    with pytest.raises(_Left) as left:
        rv.guard()
    assert left.value.args == (0,) and stopped == [gone]
    # Un droit qui attend est oublié au premier regard, bien avant les cinq minutes que dit le
    # Journal de DSM.
    assert offs[0] <= 120 and clock["t"] <= 300


def test_the_guard_leaves_the_loop_alone_when_it_runs(monkeypatch):
    clock = {"t": 0.0}
    monkeypatch.setattr(rv.time, "monotonic", lambda: clock["t"])
    asked = []
    monkeypatch.setattr(rv, "mine", lambda: asked.append(1) or 1)

    def sleep(s):
        clock["t"] += s
        rv.WATCH["at"] = clock["t"] - 60
        if clock["t"] > 3600:
            raise _Left()

    monkeypatch.setattr(rv.time, "sleep", sleep)
    rv.WATCH.update(at=0.0, misses=0)
    with pytest.raises(_Left):
        rv.guard()
    assert asked == []


def test_a_private_file_survives_a_power_cut(tmp_path, monkeypatch):
    """Le fichier et le dossier synchronisés : sans le dossier, l'ancien nom peut revenir après
    une coupure (un droit retiré, un ordre déjà servi)."""
    monkeypatch.setattr(rv, "K", str(tmp_path) + "/")
    synced = []
    real = rv.os.fsync
    monkeypatch.setattr(
        rv.os, "fsync", lambda fd: synced.append(stat.S_ISDIR(os.fstat(fd).st_mode)) or real(fd)
    )
    rv.write_private(rv.K + "rights", b"x")
    assert synced == [False, True]
