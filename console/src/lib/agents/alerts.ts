import { type Locale, type Texts, tr } from "@/i18n";

// Les alertes réglées depuis la console (revue du 2026-12-24) : courriel, ntfy, webhook, pour
// tout le parc. Avant, il fallait écrire un fichier à la main dans un volume de Docker. Le hub
// essaie un canal avant de le garder, et ne rend jamais un secret.

/** Le témoin de « Plus tard », sur ce navigateur. */
export const ALERTS_LATER = "fulmar-alerts-later";

export const ALERT_CHANNELS = ["ntfy", "email", "webhook"] as const;
export type AlertChannel = (typeof ALERT_CHANNELS)[number];

export function isAlertChannel(value: unknown): value is AlertChannel {
  return ALERT_CHANNELS.includes(value as AlertChannel);
}

interface Common {
  /** Un secret est gardé au hub (mot de passe, jeton, clé) ; il ne ressort jamais. */
  secret: boolean;
  /** Écrit dans config.toml : ne se change pas d'ici. */
  fixed: boolean;
  last_sent_at: string | null;
  failing: { error: string; since: string } | null;
}

export interface EmailChannel extends Common {
  host: string;
  port: number;
  security: "tls" | "starttls";
  username: string | null;
  sender: string;
  to: string[];
}

export interface UrlChannel extends Common {
  url: string;
}

export interface Alerts {
  language: Locale;
  channels: { email?: EmailChannel; ntfy?: UrlChannel; webhook?: UrlChannel };
  /** Les téléphones appairés à l'appli, sur tous les NAS. */
  phones: number;
  /** Combien de téléphones sonnent vraiment ; null : le relais ne l'a pas encore dit. Absent d'un
   * hub d'avant. */
  ringing?: number | null;
}

/** Ce que le parc doit dire des alertes : personne n'est prévenu (`quiet` : un téléphone est là,
 * mais ne sonne pas), ou un canal ne part plus. */
export function alertsGap(
  a: Alerts | null,
):
  | { kind: "none" | "quiet" }
  | { kind: "failing"; channel: AlertChannel }
  | null {
  if (!a) return null;
  const broken = ALERT_CHANNELS.find((c) => a.channels[c]?.failing);
  if (broken) return { kind: "failing", channel: broken };
  if (Object.keys(a.channels).length) return null;
  if (!a.phones) return { kind: "none" };
  return a.ringing === 0 ? { kind: "quiet" } : null;
}

// Chaque langue, nommée dans une phrase de l'autre.
const SPOKEN: Record<Locale, Texts> = {
  en: { en: "English", fr: "anglais" },
  fr: { en: "French", fr: "français" },
};

/** Le hub écrit ses messages, et ce que montrent les téléphones, dans sa propre langue : la dire
 * quand ce n'est pas celle de la console, avec le geste qui l'accorde. */
export function languageGap(
  hub: Locale,
  lang: Locale,
  phones: number,
): { title: string; detail: string; action: string } | null {
  if (hub === lang) return null;
  const its = SPOKEN[hub][lang];
  const mine = SPOKEN[lang][lang];
  return {
    title: phones
      ? tr(lang, {
          en: `Your alerts and your phones are in ${its}`,
          fr: `Vos alertes et vos téléphones parlent ${its}`,
        })
      : tr(lang, {
          en: `Your alerts are in ${its}`,
          fr: `Vos alertes parlent ${its}`,
        }),
    detail: tr(lang, {
      en: `This console is in ${mine}.`,
      fr: `Cette console est en ${mine}.`,
    }),
    action: tr(lang, {
      en: `Switch to ${mine}`,
      fr: `Passer en ${mine}`,
    }),
  };
}

export const CHANNEL_NAME: Record<AlertChannel, Texts> = {
  ntfy: { en: "ntfy", fr: "ntfy" },
  email: { en: "email", fr: "courriel" },
  webhook: { en: "webhook", fr: "webhook" },
};

/** L'échec d'un envoi, en clair : ce qui bloque, et quoi faire. */
export function alertProblem(code: string, channel: AlertChannel): Texts {
  if (code === "secret_required")
    return {
      en: "Type the password again: the one kept was given for another server or another user.",
      fr: "Retapez le mot de passe : celui qui est gardé a été donné pour un autre serveur ou un autre compte.",
    };
  if (code === "smtp_auth")
    return {
      en: "The mail server refuses this password. Gmail, iCloud, Yahoo and Fastmail want an app password, created in the security settings of your account.",
      fr: "Le serveur de courriel refuse ce mot de passe. Gmail, iCloud, Yahoo et Fastmail veulent un mot de passe d'application, créé dans les réglages de sécurité de votre compte.",
    };
  if (code === "smtp:SMTPRecipientsRefused")
    return {
      en: "The mail server refuses the address that should receive the alerts. Check it.",
      fr: "Le serveur de courriel refuse l'adresse qui doit recevoir les alertes. Vérifiez-la.",
    };
  if (code === "smtp:SMTPSenderRefused")
    return {
      en: "The mail server refuses to send from this address: use the address of the account itself.",
      fr: "Le serveur de courriel refuse d'envoyer depuis cette adresse : mettez l'adresse du compte lui-même.",
    };
  if (code.startsWith("smtp:"))
    return {
      en: `The mail server refused the message (${code.slice(5)}). Check the server, the port and the account.`,
      fr: `Le serveur de courriel a refusé le message (${code.slice(5)}). Vérifiez le serveur, le port et le compte.`,
    };
  if (/^unreachable:.*(SSL|Certificate)/.test(code))
    return {
      en: "This server does not prove who it is: its certificate is not valid, or the port is not the right one.",
      fr: "Ce serveur ne prouve pas qui il est : son certificat n'est pas valable, ou le port n'est pas le bon.",
    };
  if (code === "timeout" || code.startsWith("unreachable"))
    return channel === "email"
      ? {
          en: "This mail server does not answer. Check its name and its port.",
          fr: "Ce serveur de courriel ne répond pas. Vérifiez son nom et son port.",
        }
      : {
          en: "This address does not answer from the hub's machine. Check it.",
          fr: "Cette adresse ne répond pas depuis la machine du hub. Vérifiez-la.",
        };
  if (code === "http_401" || code === "http_403")
    return {
      en: "This address refuses the message: it wants an access token, or refuses this one.",
      fr: "Cette adresse refuse le message : elle veut un jeton d'accès, ou refuse celui-ci.",
    };
  if (code === "http_404")
    return {
      en: "Nothing answers at this exact address. Check it.",
      fr: "Rien ne répond à cette adresse exacte. Vérifiez-la.",
    };
  if (code === "http_429")
    return {
      en: "This service says it already receives too many messages. Try again later.",
      fr: "Ce service dit recevoir déjà trop de messages. Réessayez plus tard.",
    };
  if (code.startsWith("http_"))
    return {
      en: `This address refused the message (code ${code.slice(5)}).`,
      fr: `Cette adresse a refusé le message (code ${code.slice(5)}).`,
    };
  if (code === "set_in_file")
    return {
      en: "This channel is written in the hub's config.toml: change it there.",
      fr: "Ce canal est écrit dans le config.toml du hub : changez-le là-bas.",
    };
  return {
    en: "The message did not leave. Check each field, then try again.",
    fr: "Le message n'est pas parti. Vérifiez chaque champ, puis réessayez.",
  };
}

export interface MailServer {
  host: string;
  port: number;
  /** Où créer le mot de passe d'application de ce fournisseur. */
  passwords?: string;
}

const GMAIL: MailServer = {
  host: "smtp.gmail.com",
  port: 587,
  passwords: "https://myaccount.google.com/apppasswords",
};
const ICLOUD: MailServer = {
  host: "smtp.mail.me.com",
  port: 587,
  passwords: "https://support.apple.com/102654",
};
const FASTMAIL: MailServer = {
  host: "smtp.fastmail.com",
  port: 465,
  passwords:
    "https://www.fastmail.com/help/articles/360058752854/app-passwords/",
};
const YAHOO: MailServer = {
  host: "smtp.mail.yahoo.com",
  port: 465,
  passwords: "https://help.yahoo.com/kb/SLN15241.html",
};

const domainOf = (address: string) =>
  address.trim().toLowerCase().split("@")[1] ?? "";

/** Le serveur d'envoi des boîtes les plus courantes ; null : à demander. */
export function mailServer(address: string): MailServer | null {
  const domain = domainOf(address);
  if (domain === "gmail.com" || domain === "googlemail.com") return GMAIL;
  if (["icloud.com", "me.com", "mac.com"].includes(domain)) return ICLOUD;
  if (domain === "fastmail.com" || domain === "fastmail.fm") return FASTMAIL;
  if (/^yahoo\.[a-z.]{2,6}$/.test(domain)) return YAHOO;
  return null;
}

/** Outlook.com et Hotmail n'acceptent plus aucun mot de passe d'une application (16 septembre
 * 2024, Microsoft) : autant le dire avant l'essai. */
export function noPasswordMail(address: string): boolean {
  return /^(?:outlook|hotmail|live|msn)\.[a-z.]{2,6}$/.test(domainOf(address));
}

/** Un sujet ntfy que personne ne devine : son nom vaut un mot de passe. */
export function newTopic(random: Uint8Array): string {
  const letters = "abcdefghijkmnpqrstuvwxyz23456789";
  const tail = [...random].map((b) => letters[b % letters.length]).join("");
  return `https://ntfy.sh/fulmar-${tail}`;
}

/** Le nom du sujet, tel qu'on le tape dans l'appli ntfy, et son serveur s'il n'est pas ntfy.sh. */
export function topicOf(
  url: string,
): { topic: string; server: string | null } | null {
  try {
    const u = new URL(url);
    const topic = u.pathname.replace(/^\/+|\/+$/g, "");
    if (!topic || topic.includes("/")) return null;
    return { topic, server: u.host === "ntfy.sh" ? null : u.origin };
  } catch {
    return null;
  }
}

export interface EmailForm {
  to: string;
  sender: string;
  password: string;
  host: string;
  port: string;
  username: string;
}

const ADDRESS = /^[^\s@<>,;"]{1,64}@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

/** Le corps envoyé au hub ; `password` vide : garder celui qui est connu. */
export function emailBody(
  form: EmailForm,
  known: boolean,
): { ok: true; body: Record<string, unknown> } | { ok: false; error: Texts } {
  const to = form.to
    .split(/[\s,;]+/)
    .map((x) => x.trim())
    .filter(Boolean);
  const sender = form.sender.trim();
  if (!to.length || !to.every((a) => ADDRESS.test(a)))
    return {
      ok: false,
      error: {
        en: "Type the address that receives the alerts.",
        fr: "Tapez l'adresse qui reçoit les alertes.",
      },
    };
  if (to.length > 5)
    return {
      ok: false,
      error: {
        en: "Five addresses at most.",
        fr: "Cinq adresses au plus.",
      },
    };
  if (!ADDRESS.test(sender))
    return {
      ok: false,
      error: {
        en: "Type the address of the mailbox that sends the alerts.",
        fr: "Tapez l'adresse de la boîte qui envoie les alertes.",
      },
    };
  const host = form.host.trim();
  const port = Number(form.port);
  if (!/^[A-Za-z0-9._:-]{1,190}$/.test(host))
    return {
      ok: false,
      error: {
        en: "Type the name of the outgoing mail server, for example smtp.example.com.",
        fr: "Tapez le nom du serveur d'envoi, par exemple smtp.example.com.",
      },
    };
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    return {
      ok: false,
      error: {
        en: "The port is 587 or 465 for most mailboxes.",
        fr: "Le port est 587 ou 465 pour la plupart des boîtes.",
      },
    };
  if (!form.password && !known)
    return {
      ok: false,
      error: {
        en: "Type the password of the mailbox that sends.",
        fr: "Tapez le mot de passe de la boîte qui envoie.",
      },
    };
  return {
    ok: true,
    body: {
      host,
      port,
      // 465 : chiffré dès la connexion ; ailleurs, STARTTLS. Jamais en clair.
      security: port === 465 ? "tls" : "starttls",
      username: form.username.trim() || sender,
      sender,
      to,
      secret: form.password || null,
    },
  };
}

/** Des alertes pour le parc de démonstration : rien ne s'enregistre. */
export function demoAlerts(lang: Locale): Alerts {
  return {
    language: lang,
    channels: {
      email: {
        host: "smtp.example.com",
        port: 587,
        security: "starttls",
        username: "nas@example.com",
        sender: "nas@example.com",
        to: ["it@example.com"],
        secret: true,
        fixed: false,
        last_sent_at: null,
        failing: null,
      },
    },
    phones: 0,
  };
}
