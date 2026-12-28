"""Les alertes réglées depuis la console (revue du 2026-12-24) : avant, il fallait écrire un fichier
à la main dans un volume de Docker, et aucun guide public ne le disait. Un canal ne s'enregistre
qu'une fois un message d'essai parti ; un secret ne ressort jamais ; tout s'applique sans
redémarrer."""

from __future__ import annotations

import json
import smtplib
import stat
from dataclasses import replace
from pathlib import Path

import pytest

from nas_agent.app_factory import build_runtime
from nas_agent.config import NotifySettings, NtfySettings
from nas_agent.notify import channels as ch
from tests.test_hub import CIDR, add, client_of, headers, hub, member_headers  # noqa: F401

EMAIL = {
    "host": "smtp.example.org",
    "port": 587,
    "security": "starttls",
    "username": "nas@example.org",
    "sender": "nas@example.org",
    "to": ["moi@example.org"],
    "secret": "un-mot-de-passe-d-appli",
}


@pytest.fixture
def sent(monkeypatch):
    """Ce qui part, canal par canal, sans réseau ; `refuse` : le code que rend le prochain envoi."""
    out: dict = {"messages": [], "refuse": None}

    def fake(name):
        async def send(self, m):
            if out["refuse"]:
                raise ch.NotifyError(out["refuse"])
            out["messages"].append((name, self, m))

        return send

    for cls in (ch.EmailChannel, ch.NtfyChannel, ch.WebhookChannel):
        monkeypatch.setattr(cls, "send", fake(cls.name))
    return out


def test_a_channel_is_saved_once_a_trial_message_left(hub, sent):  # noqa: F811
    project, _pin = hub
    with client_of(rt := build_runtime(project)) as c:
        h = headers(project)
        member_id = add(c, project).json()["nas"]["id"]
        before = c.get("/v1/fleet/notify", headers=h).json()
        assert before == {"language": project.language, "channels": {}, "phones": 0, "ringing": 0}

        sent["refuse"] = "smtp_auth"
        r = c.put("/v1/fleet/notify/email", json=EMAIL, headers=h)
        assert r.status_code == 200 and r.json()["error"] == "smtp_auth"
        assert r.json()["channels"] == {}
        assert not (project.data_dir / "notify").exists()

        sent["refuse"] = None
        r = c.put("/v1/fleet/notify/email", json=EMAIL, headers=h)
        body = r.json()
        assert body["error"] is None
        email = body["channels"]["email"]
        assert email["host"] == "smtp.example.org" and email["to"] == ["moi@example.org"]
        assert email["secret"] is True and email["fixed"] is False
        # Le secret ne ressort jamais, ni par l'API ni dans le journal.
        assert EMAIL["secret"] not in r.text
        assert EMAIL["secret"] not in c.get("/v1/fleet/notify", headers=h).text
        name, _channel, message = sent["messages"][-1]
        assert name == "email" and "Fulmar" in message.title

        # Le NAS qui tourne l'emploie tout de suite, sans redémarrer.
        runtime = rt.fleet.runtimes()[member_id]
        assert [x.name for x in runtime.notify.channels] == ["email"]
        assert runtime.notify.channels[0].password == EMAIL["secret"]
        # Ses alertes portent le nom donné à l'ajout, celui de la console.
        state = c.portal.call(runtime.notify._source)
        assert state.content["nas"]["name"] == rt.fleet.members[member_id].name
        # Et l'écran « Accès » de ce NAS dit que le hub parle à ce serveur.
        access = c.get(
            f"/nas/{member_id}/v1/agent/access", headers=member_headers(project, member_id)
        ).json()["data"]
        assert {"to": "smtp.example.org", "why": "alert_email"} in access["outbound"]

    for path in (project.data_dir / "notify").iterdir():
        assert stat.S_IMODE(path.stat().st_mode) == 0o600
    # Redémarré, le hub et ses NAS gardent le réglage.
    with client_of(rt := build_runtime(project)) as c:
        got = c.get("/v1/fleet/notify", headers=headers(project)).json()
        assert got["channels"]["email"]["host"] == "smtp.example.org"
        runtime = rt.fleet.runtimes()[member_id]
        assert runtime.notify.channels[0].password == EMAIL["secret"]


def test_the_kept_secret_never_goes_to_another_server(hub, sent):  # noqa: F811
    project, _pin = hub
    with client_of(build_runtime(project)) as c:
        h = headers(project)
        assert c.put("/v1/fleet/notify/email", json=EMAIL, headers=h).json()["error"] is None
        same = {**EMAIL, "to": ["autre@example.org"], "secret": None}
        assert c.put("/v1/fleet/notify/email", json=same, headers=h).json()["error"] is None
        assert sent["messages"][-1][1].password == EMAIL["secret"]
        count = len(sent["messages"])
        elsewhere = {**same, "host": "smtp.ailleurs.example"}
        r = c.put("/v1/fleet/notify/email", json=elsewhere, headers=h)
        assert r.status_code == 200 and r.json()["error"] == "secret_required"
        assert len(sent["messages"]) == count
        assert r.json()["channels"]["email"]["host"] == "smtp.example.org"


def test_ntfy_and_webhook(hub, sent):  # noqa: F811
    project, _pin = hub
    with client_of(build_runtime(project)) as c:
        h = headers(project)
        r = c.put("/v1/fleet/notify/ntfy", json={"url": "https://ntfy.sh/fulmar-x"}, headers=h)
        assert r.json()["channels"]["ntfy"] == {
            "url": "https://ntfy.sh/fulmar-x",
            "secret": False,
            "fixed": False,
            "last_sent_at": None,
            "failing": None,
        }
        hook = {"url": "http://192.168.1.9:5678/webhook/nas", "secret": "abc"}
        assert c.put("/v1/fleet/notify/webhook", json=hook, headers=h).json()["error"] is None
        for bad in (
            "http://exemple.org/x",
            "ftp://ntfy.sh/a",
            "https://ntfy.sh",
            "https://ntfy.sh/",
        ):
            r = c.put("/v1/fleet/notify/ntfy", json={"url": bad}, headers=h)
            assert r.status_code == 422, bad
        # Ôter un canal l'ôte des NAS, avec son secret.
        assert c.delete("/v1/fleet/notify/webhook", headers=h).json()["channels"].keys() == {"ntfy"}
        assert not (project.data_dir / "notify" / "webhook.secret").exists()


def test_a_relative_data_folder_still_finds_the_secret(hub, sent, monkeypatch):  # noqa: F811
    """Lancé à la main avec un dossier de données relatif, le hub cherchait le secret sous le
    dossier de chaque NAS : 500 après l'enregistrement (essai réel du 2026-12-24)."""
    monkeypatch.chdir(hub[0].data_dir.parent)
    project = replace(hub[0], data_dir=Path(hub[0].data_dir.name))
    with client_of(rt := build_runtime(project)) as c:
        member_id = add(c, project).json()["nas"]["id"]
        hook = {"url": "http://192.168.1.9:5678/webhook/nas", "secret": "cle"}
        r = c.put("/v1/fleet/notify/webhook", json=hook, headers=headers(project))
        assert r.status_code == 200 and r.json()["error"] is None
        assert rt.fleet.runtimes()[member_id].notify.channels[0].secret == b"cle"


def test_bad_addresses_are_refused(hub, sent):  # noqa: F811
    project, _pin = hub
    with client_of(build_runtime(project)) as c:
        h = headers(project)
        for change in (
            {"to": []},
            {"to": ["a@b.c\nBcc: x@y.z"]},
            {"sender": "pas une adresse"},
            {"port": 0},
            {"security": "none"},
            {"host": "smtp example"},
        ):
            r = c.put("/v1/fleet/notify/email", json={**EMAIL, **change}, headers=h)
            assert r.status_code == 422, change
        assert sent["messages"] == []


def test_only_the_console_sets_the_alerts(hub, sent):  # noqa: F811
    project, _pin = hub
    runtime = build_runtime(project)
    _, raw = runtime.tokens.create("gestion", ["fleet:manage"], cidrs=[CIDR])
    with client_of(runtime) as c:
        h = {"Authorization": f"Bearer {raw}"}
        assert c.put("/v1/fleet/notify/email", json=EMAIL, headers=h).status_code == 403
        assert c.delete("/v1/fleet/notify/email", headers=h).status_code == 403
        assert c.get("/v1/fleet/notify").status_code == 401


def test_a_channel_of_config_toml_stays_and_says_so(hub, sent):  # noqa: F811
    project, _pin = hub
    fixed = replace(project, notify=NotifySettings(ntfy=NtfySettings(url="https://ntfy.sh/a")))
    with client_of(build_runtime(fixed)) as c:
        h = headers(fixed)
        got = c.get("/v1/fleet/notify", headers=h).json()["channels"]["ntfy"]
        assert got["fixed"] is True
        r = c.put("/v1/fleet/notify/ntfy", json={"url": "https://ntfy.sh/b"}, headers=h)
        assert r.status_code == 409 and r.json()["code"] == "set_in_file"
        assert c.put("/v1/fleet/notify/email", json=EMAIL, headers=h).json()["error"] is None
        assert c.get("/v1/fleet/notify", headers=h).json()["channels"].keys() == {"email", "ntfy"}


def test_the_language_of_the_alerts_follows_the_console(hub, sent):  # noqa: F811
    project = replace(hub[0], language="en")
    with client_of(rt := build_runtime(project)) as c:
        h = headers(project)
        member_id = add(c, project).json()["nas"]["id"]
        r = c.put("/v1/fleet/notify/language", json={"language": "fr"}, headers=h)
        assert r.json()["language"] == "fr"
        runtime = rt.fleet.runtimes()[member_id]
        assert runtime.notify.lang == "fr" and runtime.engine.settings.language == "fr"
        c.put("/v1/fleet/notify/email", json=EMAIL, headers=h)
        assert "essai" in sent["messages"][-1][2].title
        r = c.put("/v1/fleet/notify/language", json={"language": "xx"}, headers=h)
        assert r.status_code == 422
    with client_of(rt := build_runtime(project)) as c:
        assert c.get("/v1/fleet/notify", headers=headers(project)).json()["language"] == "fr"
        assert rt.fleet.runtimes()[member_id].notify.lang == "fr"


def test_a_damaged_file_never_stops_the_hub(hub, sent):  # noqa: F811
    project, _pin = hub
    with client_of(build_runtime(project)) as c:
        member_id = add(c, project).json()["nas"]["id"]
        c.put("/v1/fleet/notify/email", json=EMAIL, headers=headers(project))
    (project.data_dir / "notify" / "email.secret").unlink()
    with client_of(build_runtime(project)) as c:
        h = headers(project)
        assert c.get("/v1/fleet", headers=h).json()["nas"][0]["running"] is True
        assert c.get("/v1/fleet/notify", headers=h).json()["channels"] == {}
    (project.data_dir / "notify" / "channels.json").write_text("{")
    with client_of(rt := build_runtime(project)) as c:
        h = headers(project)
        assert c.get("/v1/fleet/notify", headers=h).json()["channels"] == {}
        assert rt.fleet.runtimes()[member_id].notify.channels == []


def test_a_channel_that_no_longer_leaves_is_told(hub, sent):  # noqa: F811
    """Un mot de passe d'appli révoqué : les alertes ne partaient plus, et rien ne le disait."""
    project, _pin = hub
    with client_of(rt := build_runtime(project)) as c:
        h = headers(project)
        member_id = add(c, project).json()["nas"]["id"]
        c.put("/v1/fleet/notify/email", json=EMAIL, headers=h)
        notify = rt.fleet.runtimes()[member_id].notify
        sent["refuse"] = "smtp_auth"
        notify.add_event(
            {
                "key": "x",
                "kind": "order",
                "id": "x",
                "title": "Essai",
                "to": "failed",
                "level": "critical",
                "ring": True,
            }
        )
        c.portal.call(notify.tick)
        failing = c.get("/v1/fleet/notify", headers=h).json()["channels"]["email"]["failing"]
        assert failing["error"] == "smtp_auth" and failing["since"]
        # Un essai réussi efface la panne.
        sent["refuse"] = None
        assert c.post("/v1/fleet/notify/email/test", headers=h).json()["error"] is None
        email = c.get("/v1/fleet/notify", headers=h).json()["channels"]["email"]
        assert email["failing"] is None
        c.portal.call(notify.tick)
        email = c.get("/v1/fleet/notify", headers=h).json()["channels"]["email"]
        assert email["last_sent_at"] is not None


def test_the_command_line_sees_the_console_channels(hub, sent, capsys, monkeypatch):  # noqa: F811
    from nas_agent import cli

    project, _pin = hub
    with client_of(build_runtime(project)) as c:
        c.put("/v1/fleet/notify/email", json=EMAIL, headers=headers(project))
    assert cli.main(["--data-dir", str(project.data_dir), "notify", "test"]) == 0
    assert "email: ok" in capsys.readouterr().out
    raw = json.loads((project.data_dir / "notify" / "channels.json").read_text())
    assert "secret" not in raw["channels"]["email"]


# Le courriel : une fin de connexion ratée n'est pas un envoi raté --------------------------------


class Closing:
    """Un serveur qui accepte le message, puis coupe avant la réponse à QUIT."""

    refused = False

    def __init__(self, *_a, **_k):
        self.sent = 0

    def starttls(self, context=None):
        pass

    def login(self, user, password):
        if type(self).refused:
            raise smtplib.SMTPAuthenticationError(535, b"no")

    def send_message(self, msg):
        self.sent += 1

    def quit(self):
        raise smtplib.SMTPServerDisconnected("closed")


async def test_a_message_accepted_is_sent_even_if_the_server_hangs_up():
    from datetime import UTC, datetime

    from nas_agent.notify.messages import trial_message

    channel = ch.EmailChannel(
        host="smtp.example.org",
        port=587,
        security="starttls",
        sender="a@b.c",
        to=["d@e.f"],
        username="a@b.c",
        password="x",
        smtp=Closing,
    )
    m = trial_message(None, datetime(2026, 12, 24, tzinfo=UTC))
    await channel.send(m)

    class Refusing(Closing):
        refused = True

    channel._smtp = Refusing
    with pytest.raises(ch.NotifyError) as err:
        await channel.send(m)
    assert err.value.code == "smtp_auth"
