"""Les canaux d'alerte réglés depuis la console (revue du 2026-12-24).

Avant, ils se réglaient seulement par la section [notify] de config.toml, un fichier qu'il fallait
écrire à la main dans un volume de Docker. Ici, le hub les garde dans son dossier : `notify/` avec
`channels.json` (sans aucun secret) et un fichier par secret, en mode 600. Un canal écrit dans
config.toml l'emporte et ne se change pas depuis la console.

Un canal ne s'enregistre qu'une fois un message d'essai parti par lui. Le secret gardé ne sert
qu'au serveur pour lequel il a été donné : changer d'adresse le redemande, sinon qui tient la
console se ferait envoyer le mot de passe de la boîte sur son propre serveur.
"""

from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, field_validator

from nas_agent.config import (
    ConfigError,
    EmailSettings,
    NotifySettings,
    NtfySettings,
    Settings,
    WebhookSettings,
    validate_notify,
)
from nas_agent.i18n import LANGS
from nas_agent.setup import write_private

log = logging.getLogger(__name__)

DIR = "notify"
FILE = "channels.json"
ChannelName = Literal["email", "ntfy", "webhook"]
CHANNELS: tuple[ChannelName, ...] = ("email", "ntfy", "webhook")
# Une adresse de courriel, sans blanc ni caractère de contrôle : elle va dans un en-tête.
_ADDRESS = r"^[^\s@<>,;\"\x00-\x1f\x7f]{1,64}@[^\s@<>,;\"\x00-\x1f\x7f]{1,190}$"


class _Body(BaseModel):
    model_config = ConfigDict(extra="forbid")
    # None : garder celui qui est connu, s'il va au même serveur ; vide : aucun.
    secret: str | None = Field(None, max_length=500)

    @field_validator("secret")
    @classmethod
    def _printable(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip()
        if any(ord(ch) < 32 or ord(ch) == 127 for ch in value):
            raise ValueError("no control characters")
        return value


class EmailBody(_Body):
    host: str = Field(pattern=r"^[A-Za-z0-9._:\-]{1,190}$")
    port: int = Field(ge=1, le=65535)
    security: Literal["tls", "starttls"]
    username: str | None = Field(None, max_length=190, pattern=r"^[^\s\x00-\x1f\x7f]+$")
    sender: str = Field(pattern=_ADDRESS)
    to: list[str] = Field(min_length=1, max_length=5)

    @field_validator("to")
    @classmethod
    def _addresses(cls, value: list[str]) -> list[str]:
        if not all(re.fullmatch(_ADDRESS, a) for a in value):
            raise ValueError("not an email address")
        return value


class NtfyBody(_Body):
    url: str = Field(min_length=1, max_length=500)


class WebhookBody(_Body):
    url: str = Field(min_length=1, max_length=500)


class LanguageBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    language: Literal["en", "fr"]


class Refused(Exception):
    """Réglage refusé avant tout envoi : `code` court, traduit par la console."""

    def __init__(self, code: str, status: int = 422):
        super().__init__(code)
        self.code, self.status = code, status


@dataclass(frozen=True)
class Candidate:
    """Un canal proposé par la console, prêt à être essayé puis gardé."""

    name: ChannelName
    fields: dict[str, Any]
    settings: NotifySettings
    secret: str


def _target(name: str, fields: dict[str, Any]) -> tuple[Any, ...]:
    """Le serveur auquel va le secret : lui seul peut le recevoir de nouveau."""
    if name == "email":
        return fields["host"], fields["port"], fields["security"], fields.get("username")
    parts = urlsplit(str(fields["url"]))
    return parts.scheme, parts.netloc


def _channel_settings(name: str, fields: dict[str, Any], secret: Path | None) -> NotifySettings:
    if name == "email":
        return NotifySettings(email=EmailSettings(**fields, password_file=secret))
    if name == "ntfy":
        return NotifySettings(ntfy=NtfySettings(url=fields["url"], token_file=secret))
    return NotifySettings(webhook=WebhookSettings(url=fields["url"], secret_file=secret))


class ConsoleChannels:
    """Ce que la console a réglé, dans le dossier du hub."""

    def __init__(self, hub: Settings):
        self.hub = hub
        # En absolu : chaque NAS lit ces secrets depuis son propre dossier.
        self.data_dir = hub.data_dir.absolute()
        self.dir = self.data_dir / DIR

    def _secret_path(self, name: str) -> Path:
        return self.dir / f"{name}.secret"

    def _read(self) -> dict[str, Any]:
        try:
            raw = json.loads((self.dir / FILE).read_text())
            if not isinstance(raw, dict) or not isinstance(raw.get("channels", {}), dict):
                raise ValueError("not a channel file")
        except FileNotFoundError:
            return {}
        except (OSError, ValueError) as exc:
            log.warning("Alert channels of the console ignored (%s).", type(exc).__name__)
            return {}
        return raw

    def _write(self, raw: dict[str, Any]) -> None:
        self.dir.mkdir(mode=0o700, exist_ok=True)
        write_private(self.dir / FILE, json.dumps(raw, indent=2) + "\n")

    def _secret_of(self, name: str, fields: dict[str, Any]) -> Path | None:
        """Le fichier du secret, s'il en faut un ; lève si le canal en attend un et ne l'a plus."""
        path = self._secret_path(name)
        if not fields.get("has_secret"):
            return None
        if not path.read_text().strip():
            raise ValueError("empty secret")
        return path

    def _own(self) -> NotifySettings:
        """Un canal abîmé (fichier effacé, valeur inconnue) est écarté et noté : il n'arrête ni le
        hub ni ses NAS."""
        out = NotifySettings()
        for name, stored in self._read().get("channels", {}).items():
            if name not in CHANNELS:
                continue
            try:
                fields = {k: v for k, v in stored.items() if k != "has_secret"}
                one = _channel_settings(name, fields, self._secret_of(name, stored))
                validate_notify(one)
            except (OSError, ValueError, TypeError, KeyError, AttributeError, ConfigError) as exc:
                log.warning("Alert channel %s ignored (%s).", name, type(exc).__name__)
                continue
            out = replace(out, **{name: getattr(one, name)})
        return out

    def settings(self) -> NotifySettings:
        """Les canaux en service : ceux de config.toml d'abord, secrets ancrés dans le dossier du
        hub (un chemin relatif se lirait sinon depuis le dossier de chaque NAS)."""

        def anchor(path: Path | None) -> Path | None:
            return path if path is None or path.is_absolute() else self.data_dir / path

        own, n = self._own(), self.hub.notify
        ntfy, email, hook = n.ntfy, n.email, n.webhook
        return NotifySettings(
            ntfy=replace(ntfy, token_file=anchor(ntfy.token_file)) if ntfy else own.ntfy,
            email=replace(email, password_file=anchor(email.password_file)) if email else own.email,
            webhook=replace(hook, secret_file=anchor(hook.secret_file)) if hook else own.webhook,
        )

    def language(self) -> str:
        """La langue des alertes : celle que la console a choisie, sinon celle du projet."""
        lang = self._read().get("language")
        return lang if lang in LANGS else self.hub.language

    def fixed(self, name: str) -> bool:
        return getattr(self.hub.notify, name) is not None

    def view(self) -> dict[str, dict[str, Any]]:
        """Ce que la console montre de chaque canal : jamais un secret, seulement s'il y en a un."""
        n = self.settings()
        out: dict[str, dict[str, Any]] = {}
        if n.email is not None:
            e = n.email
            out["email"] = {
                "host": e.host,
                "port": e.port,
                "security": e.security,
                "username": e.username,
                "sender": e.sender,
                "to": list(e.to),
                "secret": e.password_file is not None,
            }
        if n.ntfy is not None:
            out["ntfy"] = {"url": n.ntfy.url, "secret": n.ntfy.token_file is not None}
        if n.webhook is not None:
            out["webhook"] = {"url": n.webhook.url, "secret": n.webhook.secret_file is not None}
        for name, channel in out.items():
            channel["fixed"] = self.fixed(name)
        return out

    def candidate(self, name: ChannelName, body: _Body) -> Candidate:
        """Le canal proposé, vérifié, avec son secret (nouveau, ou celui qu'on garde)."""
        if self.fixed(name):
            raise Refused("set_in_file", 409)
        fields = body.model_dump(exclude={"secret"})
        try:
            validate_notify(_channel_settings(name, fields, Path("-") if fields else None))
        except ConfigError as exc:
            raise Refused("invalid") from exc
        secret = body.secret
        if secret is None:
            secret = ""
            stored = self._read().get("channels", {}).get(name)
            if isinstance(stored, dict) and stored.get("has_secret"):
                try:
                    same = _target(name, stored) == _target(name, fields)
                    secret = self._secret_path(name).read_text().strip() if same else ""
                except (OSError, KeyError):
                    secret = ""
                if not secret:
                    raise Refused("secret_required")
        if name == "email" and fields.get("username") and not secret:
            raise Refused("secret_required")
        settings = _channel_settings(name, fields, Path("-") if secret else None)
        return Candidate(name, fields, settings, secret)

    def save(self, c: Candidate) -> None:
        raw = self._read()
        path = self._secret_path(c.name)
        self.dir.mkdir(mode=0o700, exist_ok=True)
        # Le secret d'abord : une coupure entre les deux écritures laisse l'ancien canal lisible.
        if c.secret:
            write_private(path, c.secret + "\n")
        channels = {**raw.get("channels", {}), c.name: {**c.fields, "has_secret": bool(c.secret)}}
        self._write({**raw, "channels": channels})
        if not c.secret:
            path.unlink(missing_ok=True)

    def remove(self, name: ChannelName) -> None:
        if self.fixed(name):
            raise Refused("set_in_file", 409)
        raw = self._read()
        channels = {k: v for k, v in raw.get("channels", {}).items() if k != name}
        self._write({**raw, "channels": channels})
        self._secret_path(name).unlink(missing_ok=True)

    def set_language(self, language: str) -> None:
        self._write({**self._read(), "language": language})
