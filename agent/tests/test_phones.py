"""Les téléphones du hub sur un moteur sans le module du relais : il le dit, et rien ne casse."""

from __future__ import annotations

from nas_agent import relay as relay_module
from nas_agent.app_factory import build_runtime
from tests.test_hub import client_of, headers, hub  # noqa: F401  (fixture)


def test_an_engine_without_phones_says_so(hub, monkeypatch):  # noqa: F811
    monkeypatch.setattr(relay_module, "available", lambda: False)
    project, _pin = hub
    runtime = build_runtime(project)
    with client_of(runtime) as client:
        said = client.get("/v1/fleet/phones", headers=headers(project))
        assert said.json() == {"available": False, "nas": 0, "pairing": None, "phones": []}
        pair = client.post("/v1/fleet/phones/pair", headers=headers(project))
        assert (pair.status_code, pair.json()["code"]) == (501, "unsupported")


def test_only_the_console_reads_the_phones(hub):  # noqa: F811
    project, _pin = hub
    with client_of(build_runtime(project)) as client:
        assert client.get("/v1/fleet/phones").status_code == 401
        assert client.post("/v1/fleet/phones/pair").status_code == 401
        assert client.delete(f"/v1/fleet/phones/{'a' * 32}").status_code == 401
