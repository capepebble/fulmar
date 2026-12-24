"""Redémarrer un conteneur, vu du hub (conception 2026-12-23-pour-la-0.7.0, section 6) : le hub
nomme celui du dernier relevé, jamais ceux de Fulmar, sur un seul NAS."""

from __future__ import annotations

import json
from typing import get_args

import pytest

from nas_agent.fleet import WriteAct
from nas_agent.orders import ACT_NAMES, outcome_event
from nas_agent.releveur.protocol import ACTS
from nas_agent.releveur.text import WRITE_ACTS
from tests.orders_signer import Signer
from tests.test_hub import client_of, survey_body
from tests.test_orders_hub import hub, licensed, prepare, submit, writer  # noqa: F401

RESTART = ("containers.restart",)


def container_id(name: str) -> str:
    for entry in survey_body()["r"]:
        if entry[:2] == ["Docker.Container", "list"]:
            return next(c["id"] for c in entry[5]["containers"] if c["name"] == name)
    raise AssertionError(name)


def test_every_part_of_the_hub_knows_the_same_actions():
    assert set(get_args(WriteAct)) == set(ACTS) == set(WRITE_ACTS) == set(ACT_NAMES)


def test_prepare_names_the_container_of_the_last_reading(hub):  # noqa: F811
    project, _pin = hub
    signer = Signer()
    runtime = licensed(project)
    with client_of(runtime) as c:
        nas = writer(c, runtime, project, signer, RESTART)
        got = prepare(c, project, act="containers.restart", nas=[nas], container="beszel-agent")
        order = json.loads(got.json()["order"])
        assert order["args"] == {nas: [container_id("beszel-agent"), "beszel-agent"]}
        sent = submit(c, project, got.json()["order"], signer.sign(got.json()["order"].encode()))
        assert sent.json()["queued"] == [nas]


@pytest.mark.parametrize(
    ("name", "reason"), [("nas-agent", "own_container"), ("disparu", "container_gone")]
)
def test_prepare_refuses_fulmar_itself_and_a_container_not_read(hub, name, reason):  # noqa: F811
    project, _pin = hub
    runtime = licensed(project)
    with client_of(runtime) as c:
        nas = writer(c, runtime, project, Signer(), RESTART)
        got = prepare(c, project, act="containers.restart", nas=[nas], container=name).json()
        assert got["order"] is None and got["refused"] == [{"nas": nas, "reason": reason}]


@pytest.mark.parametrize("extra", [{}, {"container": "a b"}, {"container": "../x"}])
def test_prepare_needs_a_container_name(hub, extra):  # noqa: F811
    project, _pin = hub
    with client_of(licensed(project)) as c:
        got = prepare(c, project, act="containers.restart", nas=["abcd1234"], **extra)
        assert got.status_code in (400, 422)


def test_one_signature_restarts_on_a_single_nas(hub):  # noqa: F811
    project, _pin = hub
    with client_of(licensed(project)) as c:
        two = ["abcd1234", "abcd1235"]
        got = prepare(c, project, act="containers.restart", nas=two, container="web")
        assert got.status_code == 400


def test_a_container_that_does_not_come_back_rings():
    event = outcome_event("containers.restart", "failed", None, "not_running", "fr")
    assert event["title"] == "Ordre signé : le redémarrage d'un conteneur a échoué"
    assert "ne tourne pas" in event["observed"]
