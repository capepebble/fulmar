"""De bout en bout, sur le Mac : le texte joué dans un bac à sable, le vrai programme lancé tel
qu'il le pose, un vrai dépôt TLS épinglé, puis le moteur qui lit ce dépôt (plan 2026-12-06,
tâche 6). Seuls DSM (`synowebapi`), `/proc` et `systemctl` sont simulés."""

from __future__ import annotations

import asyncio
import json
import shlex
import socket
import subprocess
import sys
import threading
import time

import uvicorn

from nas_agent.catalog.ops import build_catalog
from nas_agent.deposit.caller import DepositCaller
from nas_agent.deposit.server import deposit_app
from nas_agent.deposit.store import DepositStore
from nas_agent.engine import Engine
from nas_agent.history import HistoryStore
from nas_agent.releveur import releveur as rv
from nas_agent.releveur.reads import encode, read_list
from nas_agent.releveur.text import build_text, program, text_fingerprint
from nas_agent.update import hub_public_key
from tests.conftest import FakeDsm, principal
from tests.real_nas import SynologyPages, nas_responses
from tests.test_releveur_program import _certificate, _proc, info_for


def _dsm_answers(monkeypatch) -> dict[str, str]:
    """Ce que répondrait `synowebapi`, ligne de commande par ligne de commande : le relevé du
    releveur joué une fois ici, sur les réponses enregistrées du NAS d'essai."""
    responses = nas_responses()
    answers: dict[str, str] = {}

    class Done:
        def __init__(self, out: str):
            self.stdout = out.encode()

    def run(cmd, **_kw):
        args = dict(a.split("=", 1) for a in cmd[2:])
        value = responses.get(f"{args.pop('api')}.{args.pop('method')}")
        args.pop("version")
        if callable(value):
            value = value(args)
        out = json.dumps(
            {"success": True, "data": value}
            if isinstance(value, dict)
            else {"success": False, "error": {"code": 102}}
        )
        # Les journaux se lisent « depuis 24 heures » : la date change à chaque minute, la réponse
        # enregistrée est la même.
        answers[" ".join(a for a in cmd[1:] if not a.startswith("date_from="))] = out
        return Done(out)

    rv.R = encode(read_list(build_catalog()))
    monkeypatch.setattr(rv.subprocess, "run", run)
    rv.survey(info_for(responses), slow=True)
    monkeypatch.undo()
    answers["--exec api=SYNO.API.Info method=query version=1 query=all"] = json.dumps(
        {"success": True, "data": info_for(responses)}
    )
    answers['--exec api=SYNO.Core.EventScheduler method=get version=1 task_name="Fulmar"'] = (
        json.dumps({"success": True, "data": {"enable": True}})
    )
    return answers


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


async def _verdicts(dsm, audit, settings):
    engine = Engine(build_catalog(), dsm, audit, settings)
    engine.synology = SynologyPages()
    env = await engine.run(
        "audit.checks", {}, principal("audit:checks"), channel="rest", client_ip=None
    )
    return {c["id"]: (c["status"], c.get("detail")) for c in env.data["checks"]}


def test_text_to_verdicts_end_to_end(tmp_path, monkeypatch, audit, settings):
    answers = _dsm_answers(monkeypatch)
    (tmp_path / "answers.json").write_text(json.dumps(answers))
    webapi = tmp_path / "synowebapi"
    webapi.write_text(
        f"#!{sys.executable}\nimport json,sys\n"
        f"a=json.load(open({str(tmp_path / 'answers.json')!r}))\n"
        "k=' '.join(x for x in sys.argv[1:] if not x.startswith('date_from='))\n"
        'print(a.get(k,\'{"success":false,"error":{"code":102}}\'))\n'
    )
    webapi.chmod(0o755)

    # Le dépôt : vrai serveur TLS, certificat propre, épinglé dans le texte.
    cert, key, pin = _certificate(tmp_path)
    store = DepositStore(tmp_path / "hub/deposit.db")
    history = HistoryStore(tmp_path / "hub/history.db")
    port = _free_port()
    server = uvicorn.Server(
        uvicorn.Config(
            deposit_app(store, lambda m: history if m == "a0000001" else None),
            host="127.0.0.1",
            port=port,
            ssl_certfile=str(cert),
            ssl_keyfile=str(key),
            log_level="warning",
        )
    )
    threading.Thread(target=server.run, daemon=True).start()
    while not server.started:
        time.sleep(0.05)

    text = build_text(
        f"127.0.0.1:{port}",
        [pin],
        store.issue("a0000001"),
        "a0000001",
        hub_key=hub_public_key(tmp_path),
    )

    # Le texte joué tel quel, `/run` et python redirigés, `systemctl` simulé.
    run = tmp_path / "run"
    (run / "systemd/system").mkdir(parents=True)
    (tmp_path / "bin").mkdir()
    (tmp_path / "bin/systemctl").write_text("#!/bin/sh\nexit 0\n")
    (tmp_path / "bin/systemctl").chmod(0o755)
    played = text.replace("/run/", f"{run}/").replace("/usr/bin/python3", sys.executable)
    copy = run / "esynoscheduler.script.4242.Fulmar"
    copy.write_text(played)
    env = {"PATH": f"{tmp_path / 'bin'}:/usr/bin:/bin"}
    subprocess.run(["sh", str(copy)], env=env, check=True)  # noqa: S603, S607

    # Le programme posé, ses chemins de NAS redirigés vers le bac à sable.
    proc = tmp_path / "proc"
    _proc(proc, [10, 0, 10, 80, 0, 0, 0, 0], avail=750, rx=1000, rd=10, ticks=100)
    (proc / "sys/kernel/random").mkdir(parents=True)
    (proc / "sys/kernel/random/boot_id").write_text("5d0c3e0a-0000-4000-8000-000000000001\n")
    # Le chargeur est essayé à part (test_releveur_text) ; ici, le programme servi, lancé tel quel.
    source = program().decode()
    for name, value in {
        "D": f"{run}/fulmar/",
        "K": f"{tmp_path}/root/.fulmar/",
        "B": str(webapi),
        "PROC": f"{proc}/",
    }.items():
        line = next(x for x in source.splitlines() if x.startswith(f"{name}="))
        source = source.replace(line, f"{name}={value!r}", 1)
    source = source.replace("time.sleep(max(0.5,5-(time.monotonic()-now)))", "time.sleep(0.2)")
    (run / "fulmar/r.py").write_text(source)

    releveur = subprocess.Popen(  # noqa: S603
        [sys.executable, "-I", str(run / "fulmar/r.py")],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    try:
        deadline = time.monotonic() + 90
        while time.monotonic() < deadline:
            got = store.latest_survey("a0000001")
            seen = history.latest()
            if got and seen:
                break
            time.sleep(0.2)
        else:
            raise AssertionError("no deposit within 90 s: " + shlex.join(["see", str(run)]))
    finally:
        releveur.terminate()
        out, err = releveur.communicate(timeout=10)
        server.should_exit = True

    # Rien sur la sortie : DSM la garderait lisible.
    assert out == b"" and err == b""
    # Le releveur s'est relié par son jeton : un secret réservé à root, né sur le NAS.
    secret = tmp_path / "root/.fulmar/secret"
    assert secret.stat().st_mode & 0o777 == 0o600
    assert store.authenticate(secret.read_text(), None) == ("a0000001", 204)
    # Il dépose l'empreinte du texte qui tourne, celle que calcule le hub (ici le texte joué, aux
    # chemins redirigés ; sur un NAS, la copie que DSM lance : à vérifier sur le NAS d'essai).
    assert store.text_of("a0000001") == text_fingerprint(played)
    assert text_fingerprint(played) != text_fingerprint(text)
    # Constantes arrivées dans l'historique de ce NAS.
    assert ("memory_pct", "") in history.latest()
    # Et le moteur, sur ce dépôt, rend les verdicts de l'appel direct.
    from_deposit = asyncio.run(_verdicts(DepositCaller(lambda: got), audit, settings))
    direct = asyncio.run(_verdicts(FakeDsm(nas_responses()), audit, settings))
    assert from_deposit == direct
    store.close()
    history.close()
