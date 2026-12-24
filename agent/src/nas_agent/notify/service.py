"""La boucle des alertes du moteur : un tour par minute, sur l'état du module relay.

Mémoire propre (`notify` dans agent.db) : ne dépend pas de l'inscription au relais. Un message
par tour et par canal ; ce qui ne part pas attend dans la file du canal (QUEUE_MAX), dans
l'ordre, et repart au tour suivant ; au-delà de MAX_AGE, abandonné et noté.

Le relais lui-même est surveillé (revue « avant de continuer » du 2026-11-29) : quand le NAS
est inscrit et que le relais ne répond plus, ou refuse ses dépôts, depuis RELAY_DOWN_AFTER, les
canaux du moteur le disent une fois, puis une fois quand il répond de nouveau. Les téléphones
ne recevant plus rien par le relais, ces canaux sont alors les seuls à prévenir.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Protocol

from nas_agent.audit import AuditLog, Channel
from nas_agent.config import ConfigError, Settings
from nas_agent.i18n import Lang, say
from nas_agent.notify import channels as ch
from nas_agent.notify.messages import Message, compose, trial_message
from nas_agent.relay import alerts as alert_rules
from nas_agent.relay.state import BuiltState
from nas_agent.relay.store import RelayStore

log = logging.getLogger(__name__)

CYCLE_S = 60
QUEUE_MAX = 20
MAX_AGE = timedelta(hours=24)
MEMORY_KEY = "notify"
QUEUE_KEY = "notify_queue"
# Dernier nom connu du NAS : DSM muet, l'état n'en a plus, l'alerte le garde.
NAME_KEY = "notify_nas_name"
# Le relais : depuis quand il échoue, et si on l'a dit. Les clés `last_error` et
# `last_deposit_at` sont celles qu'écrit le module relay (même base).
RELAY_KEY = "notify_relay"
RELAY_DOWN_AFTER = timedelta(minutes=30)
# La santé de chaque canal : dernier envoi réussi, et depuis quand il échoue. Un mot de passe
# d'appli révoqué coupait les alertes sans que rien ne le dise (revue du 2026-12-24).
HEALTH_KEY = "notify_health"


class Sender(Protocol):
    name: str

    async def send(self, m: Message) -> None: ...


def _secret(settings: Settings, path: Path | None) -> str | None:
    if path is None:
        return None
    full = path if path.is_absolute() else settings.data_dir / path
    try:
        value = full.read_text().strip()
    except OSError as exc:
        raise ConfigError(f"[notify]: cannot read the secret file: {path}") from exc
    if not value:
        raise ConfigError(f"[notify] : fichier secret vide : {path}")
    return value


def build_channels(
    settings: Settings, secret: Callable[[Settings, Path | None], str | None] | None = None
) -> list[Sender]:
    """Les canaux réglés, dans l'ordre ntfy, courriel, webhook ; secrets lus dans leurs fichiers
    (`secret` : le lire ailleurs, pour essayer un canal avant de l'enregistrer)."""
    read = secret or _secret
    n = settings.notify
    out: list[Sender] = []
    if n.ntfy is not None:
        out.append(ch.NtfyChannel(n.ntfy.url, token=read(settings, n.ntfy.token_file)))
    if n.email is not None:
        e = n.email
        out.append(
            ch.EmailChannel(
                host=e.host,
                port=e.port,
                security=e.security,
                sender=e.sender,
                to=e.to,
                username=e.username,
                password=read(settings, e.password_file),
            )
        )
    if n.webhook is not None:
        key = read(settings, n.webhook.secret_file)
        out.append(ch.WebhookChannel(n.webhook.url, secret=key.encode() if key else None))
    return out


class NotifyService:
    def __init__(
        self,
        store: RelayStore,
        audit: AuditLog,
        state_source: Callable[[], Awaitable[BuiltState]],
        channels: list[Sender],
        *,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
        lang: Lang = "en",
        relay_joined: Callable[[], bool] | None = None,
    ):
        self.store = store
        self._audit = audit
        self._source = state_source
        self.lang = lang
        self.channels = channels
        self._clock = clock
        self._relay_joined = relay_joined
        # Les événements poussés hors des contrôles (issues des ordres signés), sonnés au tour
        # suivant ; en mémoire seulement : les ordres et leurs issues restent dans la console.
        self._pushed: list[dict[str, Any]] = []

    def set_channels(self, channels: list[Sender], lang: Lang | None = None) -> None:
        """Les canaux changés depuis la console, sans redémarrer. Le premier canal posé repart d'un
        état neuf : ce qui a changé quand personne n'écoutait ne sonne pas d'un coup."""
        if channels and not self.channels:
            self.store.set(MEMORY_KEY, None)
            self.store.set(QUEUE_KEY, None)
        self.channels = channels
        if lang is not None:
            self.lang = lang

    def add_event(self, event: dict[str, Any]) -> None:
        if not self.channels:
            return
        self._pushed.append(event)
        del self._pushed[:-QUEUE_MAX]

    # Boucle -----------------------------------------------------------------------------------

    async def run(self) -> None:
        while True:
            try:
                # Sans canal, rien à lire ni à retenir.
                if self.channels:
                    await self.tick()
            except Exception:  # dernier filet : la boucle ne s'arrête jamais sur une erreur
                log.exception("Alerts: this round failed")
            await asyncio.sleep(CYCLE_S)

    async def tick(self) -> None:
        now = self._clock()
        built = await self._source()
        memory = alert_rules.Memory.load(self.store.get(MEMORY_KEY))
        events = alert_rules.detect(built, memory, now, self.lang)
        self.store.set(MEMORY_KEY, memory.dump())
        events += self._relay_events(now)
        events += self._pushed
        self._pushed = []
        name = built.content.get("nas", {}).get("name")
        if name:
            if self.store.get(NAME_KEY) != name:
                self.store.set(NAME_KEY, name)
        else:
            name = self.store.get(NAME_KEY)
        message = compose(events, name, now, self.lang)
        queues = self._queues()
        if message is not None:
            for c in self.channels:
                queue = queues.setdefault(c.name, [])
                queue.append(message.dump())
                del queue[:-QUEUE_MAX]
        await self._flush(queues, now)

    def _relay_events(self, now: datetime) -> list[dict[str, Any]]:
        """L'événement du relais à ce tour : en panne depuis RELAY_DOWN_AFTER, ou de retour."""
        if self._relay_joined is None or not self._relay_joined():
            if self.store.get(RELAY_KEY) is not None:
                self.store.set(RELAY_KEY, None)
            return []
        error = self.store.get("last_error")
        memory = self.store.get(RELAY_KEY) or {}
        lang = self.lang
        if not error:
            if memory:
                self.store.set(RELAY_KEY, None)
            if not memory.get("down"):
                return []
            title = say(lang, fr="Le relais répond de nouveau", en="The relay is answering again")
            return [self._relay_event(title, "warning", "ok", "recovered")]
        # Une erreur de l'agent lui-même ne dit rien du relais : rien ne change.
        if error.get("code") == "internal":
            return []
        since = memory.get("since") or now.isoformat()
        if memory.get("down") or now - datetime.fromisoformat(since) < RELAY_DOWN_AFTER:
            if not memory:
                self.store.set(RELAY_KEY, {"since": since, "down": False})
            return []
        self.store.set(RELAY_KEY, {"since": since, "down": True})
        status = int(error.get("status") or 0)
        code = str(error.get("code") or "?")[:40]
        minutes = int(RELAY_DOWN_AFTER.total_seconds() // 60)
        if status == 0 or status >= 500:
            title = say(
                lang,
                fr=f"Le relais ne répond plus depuis {minutes} minutes",
                en=f"The relay has not answered for {minutes} minutes",
            )
        else:
            title = say(
                lang,
                fr=f"Le relais refuse les dépôts de ce NAS depuis {minutes} minutes",
                en=f"The relay has refused this NAS’s deposits for {minutes} minutes",
            )
        last = self.store.get("last_deposit_at")
        when = (
            datetime.fromisoformat(last).astimezone(UTC).strftime("%Y-%m-%d %H:%M UTC")
            if last
            else say(lang, fr="aucun", en="none")
        )
        reason = code if status == 0 else f"{code} ({status})"
        observed = say(
            lang,
            fr=f"Dernier dépôt réussi : {when}. Erreur : {reason}.",
            en=f"Last successful deposit: {when}. Error: {reason}.",
        )
        advice = say(
            lang,
            fr="Les téléphones ne reçoivent plus les alertes de ce NAS par le relais ; ce canal-ci"
            " continue. Vérifiez la connexion Internet du NAS ; si elle fonctionne, la panne est"
            " chez le relais et se résout sans vous.",
            en="Phones no longer get this NAS’s alerts through the relay; this channel still does."
            " Check the NAS’s Internet connection; if it works, the outage is at the relay and"
            " clears without you.",
        )
        return [self._relay_event(title, "ok", "warning", "warning", observed, advice)]

    @staticmethod
    def _relay_event(
        title: str,
        frm: str,
        to: str,
        level: str,
        observed: str | None = None,
        advice: str | None = None,
    ) -> dict[str, Any]:
        return {
            "key": "relay",
            "kind": "relay",
            "id": "relay",
            "title": title,
            "from": frm,
            "to": to,
            "level": level,
            "ring": True,
            "observed": observed,
            "advice": advice,
        }

    def _queues(self) -> dict[str, list[dict[str, Any]]]:
        raw = self.store.get(QUEUE_KEY) or {}
        return {c.name: list(raw.get(c.name) or []) for c in self.channels}

    async def _flush(self, queues: dict[str, list[dict[str, Any]]], now: datetime) -> None:
        for c in self.channels:
            queue = queues.get(c.name, [])
            while queue:
                m = Message.load(queue[0])
                if now - m.at > MAX_AGE:
                    queue.pop(0)
                    self._journal(
                        "notify.drop", "error", code="expired", params={"channel": c.name}
                    )
                    continue
                try:
                    await c.send(m)
                except ch.NotifyError as exc:
                    if self._note(c.name, now, exc.code):
                        self._journal(
                            "notify.send", "error", code=c.name, params={"error": exc.code}
                        )
                        log.warning("Alerts: %s refuses the message (%s)", c.name, exc.code)
                    break
                except Exception:
                    if self._note(c.name, now, "unexpected"):
                        self._journal(
                            "notify.send", "error", code=c.name, params={"error": "unexpected"}
                        )
                        log.exception("Alerts: sending failed on %s", c.name)
                    break
                queue.pop(0)
                self._note(c.name, now, None)
                self._journal("notify.send", "ok", code=c.name, params={"level": m.level})
        self.store.set(QUEUE_KEY, queues)

    # Santé ------------------------------------------------------------------------------------

    def _note(self, name: str, now: datetime, error: str | None) -> bool:
        """Retient l'état du canal. Vrai si cet échec est nouveau : une panne qui dure se réessaie
        chaque minute, elle ne s'écrit pas chaque minute."""
        health = self.health()
        before = health.get(name) or {}
        if error is None:
            health[name] = {"ok_at": now.isoformat()}
        else:
            health[name] = {
                "ok_at": before.get("ok_at"),
                "error": error,
                "since": before.get("since") or now.isoformat(),
            }
        self.store.set(HEALTH_KEY, health)
        return error is not None and before.get("error") != error

    def health(self) -> dict[str, dict[str, Any]]:
        """Canal par canal : `ok_at`, et `error` depuis `since` si le dernier envoi a échoué."""
        raw = self.store.get(HEALTH_KEY)
        return dict(raw) if isinstance(raw, dict) else {}

    def forgive(self, name: str) -> None:
        """Un essai vient de passer, ou le canal a changé : son échec d'avant ne vaut plus."""
        health = self.health()
        if name in health:
            health[name] = {"ok_at": health[name].get("ok_at")}
            self.store.set(HEALTH_KEY, health)

    # Essai et état ----------------------------------------------------------------------------

    async def test(self, only: str | None = None, nas_name: str | None = None) -> dict[str, str]:
        """Un message d'essai sur chaque canal (ou le seul `only`) : « ok » ou le code d'erreur."""
        m = trial_message(nas_name, self._clock(), self.lang)
        out: dict[str, str] = {}
        for c in self.channels:
            if only is not None and c.name != only:
                continue
            try:
                await c.send(m)
                out[c.name] = "ok"
            except ch.NotifyError as exc:
                out[c.name] = exc.code
            self._journal("notify.test", "ok" if out[c.name] == "ok" else "error", code=c.name)
        return out

    def status(self) -> dict[str, Any]:
        queues = self._queues()
        return {
            "channels": [c.name for c in self.channels],
            "queues": {c.name: len(queues.get(c.name, [])) for c in self.channels},
        }

    def _journal(self, op: str, outcome, channel: Channel = "internal", **fields) -> None:
        try:
            self._audit.record(
                channel=channel, op=op, token_id=None, client_ip=None, outcome=outcome, **fields
            )
        except Exception:  # base verrouillée ou pleine : le module continue
            log.exception("Cannot write the call log (alerts)")
