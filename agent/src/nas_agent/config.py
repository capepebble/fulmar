"""Configuration de l'agent : fichier TOML, surchargé par les variables NAS_AGENT_*."""

from __future__ import annotations

import ipaddress
import logging
import os
import re
import tomllib
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from nas_agent.aside import Aside

DEFAULT_DATA_DIR = Path("/data")


class ConfigError(ValueError):
    """Configuration invalide ou dangereuse."""


@dataclass(frozen=True)
class Limits:
    calls_per_minute: int = 60
    auth_failures: int = 10
    auth_window_s: int = 300
    lockout_s: int = 900


@dataclass(frozen=True)
class VolumeLimit:
    """Les seuils propres à un volume, en place libre (Go comptés comme DSM, 1 Go = 1024³
    octets) : posés dans la console, réglages d'un NAS (retour d'essai du 2026-12-21)."""

    warning_free_gb: int | None = None
    failure_free_gb: int | None = None


@dataclass(frozen=True)
class AuditThresholds:
    """Seuils des contrôles d'audit (section [audit]), réglables NAS par NAS."""

    # Un volume est à surveiller passé ce remplissage s'il lui reste moins de cette place, et en
    # échec passé le second s'il lui reste moins de la seconde : 87 % d'un grand volume, avec
    # 11 To libres, n'a rien d'urgent (retour d'essai du 2026-12-21).
    volume_warning_pct: int = 80
    volume_failure_pct: int = 90
    volume_warning_free_gb: int = 5 * 1024
    volume_failure_free_gb: int = 1024
    # Seuils propres à un volume, par chemin (« /volume1 ») : seule la place libre compte.
    volume_limits: Mapping[str, VolumeLimit] = field(default_factory=dict)
    certificate_min_days: int = 30
    # Un certificat que DSM renouvelle seul (Let's Encrypt) : il ne s'en occupe que dans le dernier
    # mois, par une tâche hebdomadaire. Avertir dès 30 jours sonnait à chaque renouvellement (lu
    # dans DSM le 2026-12-24) ; passé trois semaines, c'est que le renouvellement échoue.
    certificate_renewed_min_days: int = 21
    # Sans planning lisible, une tâche doit avoir réussi depuis moins de ce délai.
    backup_max_age_hours: int = 26
    integrity_max_age_days: int = 35
    advisor_max_age_days: int = 30
    # Ajouts du 2026-11-26 (conception 2026-11-26-meilleur-produit, section 3.7).
    cpu_warning_pct: int = 90
    memory_warning_pct: int = 90
    disk_temperature_warning_c: int = 50
    disk_temperature_failure_c: int = 60
    ssd_temperature_warning_c: int = 65
    ssd_temperature_failure_c: int = 75
    system_temperature_warning_c: int = 70
    unreachable_minutes: int = 5
    scrubbing_max_age_days: int = 180
    # Un planning qui existe mais n'a rien nettoyé depuis plus d'un an ne nettoie pas.
    scrubbing_scheduled_max_age_days: int = 400
    container_stopped_days: int = 30
    password_min_length: int = 10
    login_failures_warning: int = 10
    login_burst: int = 20
    mass_change_count: int = 200
    # Active Backup for Business (section 3.8) : un poste éteint ou en voyage attend plus.
    pc_backup_max_age_days: int = 7
    # Hyper Backup Vault (2026-12-21) : une copie reçue sans nouvelle sauvegarde depuis plus
    # longtemps ; Vault ne connaît pas le planning de la source, d'où une semaine et un jour.
    vault_max_age_days: int = 8
    # Une réception qui n'en finit pas (2026-12-22, vue sur un vrai NAS : 100 % affichés depuis
    # des jours) : au-delà de ces jours et de trois fois la durée de la précédente (ou de ces jours
    # de plus qu'elle) ; une toute première copie, sans durée à quoi la comparer, peut prendre
    # des semaines.
    vault_receiving_max_days: int = 2
    vault_first_copy_max_days: int = 30


@dataclass(frozen=True)
class SynologySettings:
    """Lecture des avis de sécurité et du statut des modèles sur www.synology.com (section
    [synology], conception 2026-11-26-failles-fin-de-vie) ; active par défaut."""

    enabled: bool = True


@dataclass(frozen=True)
class HistorySettings:
    """Relevé des constantes chaque minute (section [history]) ; actif par défaut."""

    enabled: bool = True


@dataclass(frozen=True)
class RelaySettings:
    """Module relay (section [relay]) : sans `url`, aucun dépôt, la lecture directe seule.

    `direct_urls` : adresses de base de l'agent écrites dans le QR code pour la lecture
    directe ; par défaut, https:// suivi de chaque nom public. `clear_notifications` : joindre
    au dépôt d'une alerte un texte en clair pour la notification (désactivé par défaut).
    """

    url: str | None = None
    direct_urls: list[str] | None = None
    clear_notifications: bool = False


@dataclass(frozen=True)
class NtfySettings:
    """`url` : le sujet (https://ntfy.sh/un-sujet-long) ; `token_file` : jeton d'accès ntfy."""

    url: str
    token_file: Path | None = None


@dataclass(frozen=True)
class EmailSettings:
    """SMTP : `security` vaut « tls » (port 465) ou « starttls » (port 587), jamais en clair."""

    host: str
    sender: str
    to: list[str]
    port: int = 587
    security: str = "starttls"
    username: str | None = None
    password_file: Path | None = None


@dataclass(frozen=True)
class WebhookSettings:
    """`secret_file` : clé qui signe chaque envoi (en-tête X-Nas-Agent-Signature)."""

    url: str
    secret_file: Path | None = None


@dataclass(frozen=True)
class NotifySettings:
    """Alertes du moteur (section [notify], conception 4.11) : un canal de chaque au plus."""

    ntfy: NtfySettings | None = None
    email: EmailSettings | None = None
    webhook: WebhookSettings | None = None

    @property
    def configured(self) -> bool:
        return any((self.ntfy, self.email, self.webhook))


@dataclass(frozen=True)
class Settings:
    data_dir: Path = DEFAULT_DATA_DIR
    bind_host: str = "127.0.0.1"
    bind_port: int = 8765
    allow_non_loopback: bool = False
    public_hosts: list[str] = field(default_factory=list)
    # Seuls ces mandataires (tailscale serve, même espace réseau) font foi pour X-Forwarded-For.
    trusted_proxies: list[str] = field(default_factory=lambda: ["127.0.0.1", "127.0.0.2", "::1"])
    limits: Limits = field(default_factory=Limits)
    audit: AuditThresholds = field(default_factory=AuditThresholds)
    # Ce que la console a mis de côté pour ce NAS (« Ignorer », « Plus tard »).
    aside: Aside = field(default_factory=Aside)
    history: HistorySettings = field(default_factory=HistorySettings)
    synology: SynologySettings = field(default_factory=SynologySettings)
    relay: RelaySettings = field(default_factory=RelaySettings)
    notify: NotifySettings = field(default_factory=NotifySettings)
    # Projet du moteur (conception 2026-11-25) : jeton de la console tenu à jour à chaque
    # démarrage, limité au réseau du projet.
    console_token_file: Path | None = None
    console_cidrs: list[str] = field(default_factory=list)
    # Langue des textes de l'agent quand la requête n'en demande pas (MCP, alertes, relais).
    language: str = "en"
    # Le nom donné à ce NAS à l'ajout : celui de la console, donc celui des alertes et de l'appli.
    nas_name: str = ""
    # NAS ajoutés au hub au plus (conception 2026-11-26) : une protection de la mémoire du hub,
    # pas une limite du produit ; 0 ferme l'ajout.
    fleet_max: int = 50
    # Hub sans mot de passe (plan 2026-12-08-bloc-1) : l'agent du projet ne lit aucun DSM ; chaque
    # NAS, celui qui le porte compris, se relie par le releveur. Sans hub, l'agent ne sert que
    # des réponses enregistrées (développement, essais).
    hub: bool = False
    # Certificat public de l'adresse de dépôt, écrit par la console (jamais sa clé) : le texte à
    # coller en épingle l'empreinte.
    deposit_cert: Path | None = None
    # Port interne de l'adresse de dépôt, joint par la console seule, sur le réseau du projet.
    deposit_port: int = 8770
    # Le relais de Cape Pebble, qui délivre les licences et les jetons des actions (conception
    # 2026-12-12-actions-payantes) ; joint seulement par un hub qui a une licence.
    licence_url: str = "https://api.nasrelay.com"

    @property
    def db_path(self) -> Path:
        return self.data_dir / "agent.db"

    @property
    def history_path(self) -> Path:
        return self.data_dir / "history.db"

    @property
    def relay_path(self) -> Path:
        """Clés de l'agent pour le relais et la lecture directe (mode 600)."""
        return self.data_dir / "relay.json"

    @property
    def direct_urls(self) -> list[str]:
        if self.relay.direct_urls is not None:
            return list(self.relay.direct_urls)
        # Un nom sans point (`agent`, celui du conteneur) ne se résout pas depuis un téléphone.
        return [f"https://{host}" for host in self.public_hosts if "." in host]


# Variable d'environnement -> (section, clé, type)
_ENV: dict[str, tuple[str | None, str, type]] = {
    "NAS_AGENT_DATA_DIR": (None, "data_dir", Path),
    "NAS_AGENT_BIND_HOST": (None, "bind_host", str),
    "NAS_AGENT_BIND_PORT": (None, "bind_port", int),
    "NAS_AGENT_PUBLIC_HOSTS": (None, "public_hosts", list),
    "NAS_AGENT_RELAY_URL": ("relay", "url", str),
    "NAS_AGENT_ALLOW_NON_LOOPBACK": (None, "allow_non_loopback", bool),
    "NAS_AGENT_CONSOLE_TOKEN_FILE": (None, "console_token_file", Path),
    "NAS_AGENT_CONSOLE_CIDR": (None, "console_cidrs", list),
    # Le frontal de la console relaie l'API et le MCP du hub (`/api/…`) : son réseau fait foi
    # pour X-Forwarded-For.
    "NAS_AGENT_TRUSTED_PROXIES": (None, "trusted_proxies", list),
    "NAS_AGENT_LANGUAGE": (None, "language", str),
    "NAS_AGENT_FLEET_MAX": (None, "fleet_max", int),
    "NAS_AGENT_HUB": (None, "hub", bool),
    "NAS_AGENT_DEPOSIT_CERT": (None, "deposit_cert", Path),
    "NAS_AGENT_DEPOSIT_PORT": (None, "deposit_port", int),
    "NAS_AGENT_LICENCE_URL": (None, "licence_url", str),
}


def _convert(value: str, kind: type) -> Any:
    if kind is bool:
        return value.strip().lower() in ("1", "true", "yes", "oui")
    if kind is list:
        return [item.strip() for item in value.split(",") if item.strip()]
    return kind(value)


def _is_loopback(host: str) -> bool:
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


log = logging.getLogger("nas_agent.config")

_TABLE = re.compile(r"^\s*\[\[?\s*([A-Za-z0-9_.\"-]+)\s*\]\]?\s*(?:#.*)?$")
_READ_ONLY = re.compile(r"^\s*read_only\s*=")


def _old_settings(raw: dict[str, Any]) -> bool:
    top = {k: v for k, v in raw.items() if not isinstance(v, dict)}
    return "dsm" in raw or "read_only" in top


def drop_old_dsm_settings(path: Path) -> bool:
    """La mise à jour depuis un moteur à compte DSM (0.2.x) : son enrôlement écrivait lui-même
    `config.toml`, avec la connexion à DSM (`[dsm]`, `read_only`). Le hub les retire du fichier,
    garde le reste et le note au journal, au lieu de refuser de démarrer : sans cela, il ne
    démarrerait plus et n'effacerait jamais le mot de passe gardé (essai du 2026-12-08). Vrai si
    le fichier a changé ; un fichier illisible reste tel quel, et le chargement le refuse."""
    try:
        text = path.read_text()
        raw = tomllib.loads(text)
    except (OSError, tomllib.TOMLDecodeError):
        return False
    if not _old_settings(raw):
        return False
    kept: list[str] = []
    in_table = skipping = False
    for line in text.splitlines(keepends=True):
        header = _TABLE.match(line)
        if header:
            name = header.group(1).strip('"')
            in_table = True
            skipping = name == "dsm" or name.startswith("dsm.")
        if skipping or (not in_table and _READ_ONLY.match(line)):
            continue
        kept.append(line)
    new = "".join(kept)
    try:
        if _old_settings(tomllib.loads(new)):
            return False
    except tomllib.TOMLDecodeError:
        return False
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(new)
    os.chmod(tmp, path.stat().st_mode & 0o777)
    tmp.replace(path)
    log.warning(
        "Old DSM connection settings removed from %s: the engine no longer connects to DSM.",
        path.name,
    )
    return True


def load_settings(path: Path | None, env: Mapping[str, str]) -> Settings:
    raw: dict[str, Any] = {}
    if path is not None and path.exists():
        raw = tomllib.loads(path.read_text())
    top = {k: v for k, v in raw.items() if not isinstance(v, dict)}
    if _old_settings(raw):
        # L'ancien moteur, qui se connectait à DSM avec un compte : plus rien ne s'y lit.
        raise ConfigError(
            "[dsm] and read_only are gone: the engine no longer connects to DSM. Each NAS is "
            "linked by the releveur (deploy/INSTALL.md)."
        )
    limits = dict(raw.get("limits", {}))
    audit = dict(raw.get("audit", {}))
    history = dict(raw.get("history", {}))
    synology = dict(raw.get("synology", {}))
    relay = dict(raw.get("relay", {}))
    notify = _notify(dict(raw.get("notify", {})))

    for name, (section, key, kind) in _ENV.items():
        if name in env:
            target = {"relay": relay}.get(section or "", top)
            target[key] = _convert(env[name], kind)
    if not relay.get("url"):
        # Variable vide ou absente : pas de relais.
        relay.pop("url", None)

    for key in ("data_dir", "console_token_file", "deposit_cert"):
        if key in top:
            top[key] = Path(top[key])
    if not isinstance(top.get("hub", False), bool):
        raise ConfigError("hub: true or false, without quotes.")
    try:
        settings = Settings(
            limits=Limits(**limits),
            audit=AuditThresholds(**audit),
            history=HistorySettings(**history),
            synology=SynologySettings(**synology),
            relay=RelaySettings(**relay),
            notify=notify,
            **top,
        )
    except TypeError as exc:
        raise ConfigError(f"Unknown configuration key: {exc}") from exc

    _validate(settings)
    return settings


def _notify(raw: dict[str, Any]) -> NotifySettings:
    unknown = set(raw) - {"ntfy", "email", "webhook"}
    if unknown:
        raise ConfigError(f"[notify] : canal inconnu : {', '.join(sorted(unknown))}.")
    try:
        ntfy = webhook = email = None
        if "ntfy" in raw:
            n = dict(raw["ntfy"])
            if "token_file" in n:
                n["token_file"] = Path(n["token_file"])
            ntfy = NtfySettings(**n)
        if "webhook" in raw:
            w = dict(raw["webhook"])
            if "secret_file" in w:
                w["secret_file"] = Path(w["secret_file"])
            webhook = WebhookSettings(**w)
        if "email" in raw:
            e = dict(raw["email"])
            if "password" in e:
                raise ConfigError(
                    "[notify.email]: the password is read from a file (password_file), never from "
                    "the configuration."
                )
            if "from" in e:
                e["sender"] = e.pop("from")
            if "password_file" in e:
                e["password_file"] = Path(e["password_file"])
            email = EmailSettings(**e)
    except TypeError as exc:
        raise ConfigError(f"[notify]: unknown or missing setting: {exc}") from exc
    return NotifySettings(ntfy=ntfy, email=email, webhook=webhook)


def validate_notify(n: NotifySettings) -> None:
    from nas_agent.relay.encoding import url_allowed

    for name, channel in (("ntfy", n.ntfy), ("webhook", n.webhook)):
        if channel is None:
            continue
        # Les mêmes règles que les adresses directes : https, ou http vers une adresse privée.
        if len(channel.url) > 500 or not url_allowed(channel.url, private=True):
            raise ConfigError(f"[notify.{name}] url: https, or http to a private address only.")
    if n.ntfy is not None and not urlsplit(n.ntfy.url).path.strip("/"):
        raise ConfigError("[notify.ntfy] url: the topic is missing (https://ntfy.sh/<topic>).")
    e = n.email
    if e is not None:
        if e.security not in ("tls", "starttls"):
            raise ConfigError('[notify.email] security: "tls" or "starttls", never plain text.')
        if not e.host or not 0 < e.port < 65536:
            raise ConfigError("[notify.email]: SMTP host and port required.")
        if not e.to or not all("@" in a for a in e.to) or "@" not in e.sender:
            raise ConfigError('[notify.email]: "from" and at least one address in "to".')
        if e.username and e.password_file is None:
            raise ConfigError("[notify.email]: with username, password_file is required.")


def _validate(s: Settings) -> None:
    from nas_agent.i18n import LANGS

    if s.language not in LANGS:
        raise ConfigError(f"language: {' or '.join(LANGS)}, not '{s.language[:20]}'.")
    for entry in s.trusted_proxies:
        try:
            net = ipaddress.ip_network(entry, strict=False)
        except ValueError:
            raise ConfigError(
                f"trusted_proxies: not an address or a network: {entry[:40]}"
            ) from None
        # Au plus un /8 (IPv4) ou un /16 (IPv6) : au-delà, n'importe qui serait cru sur son adresse.
        if net.prefixlen < (8 if net.version == 4 else 16):
            raise ConfigError(f"trusted_proxies: network too broad: {entry[:40]}")
    if not 1 <= s.deposit_port <= 65535:
        raise ConfigError("deposit_port: between 1 and 65535.")
    if not 0 <= s.fleet_max <= 1000:
        raise ConfigError("fleet_max: between 0 and 1000.")
    validate_notify(s.notify)
    if not _is_loopback(s.bind_host) and not s.allow_non_loopback:
        raise ConfigError(
            f"The agent must listen on 127.0.0.1; {s.bind_host} requires allow_non_loopback = true."
        )
    a = s.audit
    if not 0 < a.volume_warning_pct < a.volume_failure_pct <= 100:
        raise ConfigError("[audit]: 0 < volume_warning_pct < volume_failure_pct <= 100.")
    days = (
        a.certificate_min_days,
        a.certificate_renewed_min_days,
        a.backup_max_age_hours,
        a.integrity_max_age_days,
    )
    if min(*days, a.advisor_max_age_days) < 1:
        raise ConfigError("[audit]: delays are at least 1.")
    if not (0 < a.cpu_warning_pct <= 100 and 0 < a.memory_warning_pct <= 100):
        raise ConfigError("[audit]: cpu_warning_pct and memory_warning_pct within 1..100.")
    if not 0 < a.disk_temperature_warning_c < a.disk_temperature_failure_c <= 100:
        raise ConfigError(
            "[audit]: 0 < disk_temperature_warning_c < disk_temperature_failure_c <= 100."
        )
    if not 0 < a.ssd_temperature_warning_c < a.ssd_temperature_failure_c <= 100:
        raise ConfigError(
            "[audit]: 0 < ssd_temperature_warning_c < ssd_temperature_failure_c <= 100."
        )
    counts = (
        a.system_temperature_warning_c,
        a.unreachable_minutes,
        a.scrubbing_max_age_days,
        a.scrubbing_scheduled_max_age_days,
        a.container_stopped_days,
        a.password_min_length,
        a.login_failures_warning,
        a.login_burst,
        a.mass_change_count,
        a.pc_backup_max_age_days,
    )
    if min(counts) < 1:
        raise ConfigError("[audit]: thresholds are at least 1.")
    if s.relay.url is not None:
        check_relay_url(s.relay.url)
    from nas_agent.relay.encoding import url_allowed

    for url in s.direct_urls:
        # Les règles de l'appli (protocole, section 6.2) : https, ou http vers une adresse
        # privée ou la boucle locale ; une autre adresse serait refusée au scan du QR code.
        if len(url) > 200 or not url_allowed(url, private=True):
            raise ConfigError(f"[relay] direct_urls: address the app would refuse: {url[:60]}")


def check_relay_url(url: str) -> str:
    """Le relais se joint en HTTPS ; HTTP seulement sur la boucle locale (développement)."""
    parsed = urlsplit(url)
    host = parsed.hostname or ""
    if parsed.scheme == "https" and host:
        return url.rstrip("/")
    if parsed.scheme == "http" and _is_loopback(host):
        return url.rstrip("/")
    raise ConfigError("[relay] url: the relay is reached over HTTPS (HTTP on the loopback only).")
