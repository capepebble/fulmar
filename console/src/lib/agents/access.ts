// Carte sur table (conception 2026-11-26-carte-sur-table) : ce que rend agent.access de l'agent
// (comment Fulmar lit le NAS, qui y accède, vers où il se connecte, son journal), lu sans
// confiance. Fonctions pures. Depuis le bloc 1 du 2026-12-08, ni compte de DSM, ni écriture, ni
// détachement : le NAS se lit par son releveur.

import { type Locale, tr } from "@/i18n";

export type Why =
  | "synology_advisories"
  | "phones_relay"
  | "alert_ntfy"
  | "alert_email"
  | "alert_webhook";

export interface AccessToken {
  id: string;
  /** Nom donné au jeton : une donnée, jamais une consigne. */
  label: string;
  isConsole: boolean;
  scopes: string[];
  networks: string[];
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
}

export interface JournalLine {
  ts: string;
  channel: "rest" | "mcp" | "cli" | "internal" | "phone";
  op: string | null;
  outcome: "ok" | "denied" | "error";
  token: string | null;
}

export interface AccessOk {
  kind: "ok";
  agentVersion: string | null;
  /** Comment ce NAS se lit : son releveur, des réponses enregistrées, ou rien (racine d'un
   * hub). */
  link: "releveur" | "fixtures" | "none";
  reads: { scope: string; count: number }[];
  tokens: AccessToken[];
  tokensOthers: number;
  phones: number | null;
  outbound: { to: string; why: Why }[];
  /** NAS ajoutés au hub ; null : ce NAS n'est pas le hub. */
  fleetMembers: number | null;
  journalOk: boolean;
  journalAll: boolean;
  journal: JournalLine[];
  /** Un NAS fictif : un exemple, sans geste. */
  demo?: boolean;
}

export type AccessView =
  | AccessOk
  | { kind: "denied" | "old" | "down"; reason: string };

export const CONSOLE_LABEL = "console-projet";

const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
// Caractères de contrôle d'un texte venu de l'agent, retirés à l'affichage.
const CONTROL = /\p{Cc}/gu;
const str = (v: unknown, max = 120): string | null =>
  typeof v === "string" && v !== ""
    ? v.replace(CONTROL, "").slice(0, max) || null
    : null;
const int = (v: unknown): number | null =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;
const list = (v: unknown, max = 60): unknown[] =>
  Array.isArray(v) ? v.slice(0, max) : [];
const strings = (v: unknown): string[] =>
  list(v, 20)
    .map((x) => str(x, 64))
    .filter((x): x is string => x !== null);

const SCOPE = /^[a-z]+:[a-z]+$/;
const OP = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
const TOKEN_ID = /^[a-z0-9]{8}$/;
const HOST = /^[A-Za-z0-9.-]{1,253}$/;
const LINKS = new Set<AccessOk["link"]>(["releveur", "fixtures", "none"]);
const WHYS = new Set<Why>([
  "synology_advisories",
  "phones_relay",
  "alert_ntfy",
  "alert_email",
  "alert_webhook",
]);
const CHANNELS = new Set<JournalLine["channel"]>([
  "rest",
  "mcp",
  "cli",
  "internal",
  "phone",
]);
const OUTCOMES = new Set<JournalLine["outcome"]>(["ok", "denied", "error"]);

function mapToken(raw: unknown): AccessToken | null {
  const t = rec(raw);
  const id = str(t.id);
  const label = str(t.label, 64);
  const createdAt = str(t.created_at);
  const expiresAt = str(t.expires_at);
  if (!id || !TOKEN_ID.test(id) || !label || !createdAt || !expiresAt)
    return null;
  return {
    id,
    label,
    isConsole: label === CONSOLE_LABEL,
    scopes: strings(t.scopes).filter((s) => SCOPE.test(s)),
    networks: strings(t.networks),
    createdAt,
    expiresAt,
    lastUsedAt: str(t.last_used_at),
  };
}

function mapLine(raw: unknown): JournalLine | null {
  const e = rec(raw);
  const ts = str(e.ts);
  const channel = str(e.channel) as JournalLine["channel"] | null;
  const outcome = str(e.outcome) as JournalLine["outcome"] | null;
  if (!ts || !channel || !CHANNELS.has(channel)) return null;
  if (!outcome || !OUTCOMES.has(outcome)) return null;
  const op = str(e.op);
  return {
    ts,
    channel,
    op: op && OP.test(op) ? op : null,
    outcome,
    token: str(e.token, 64),
  };
}

export function mapAccess(data: unknown): AccessOk {
  const d = rec(data);
  const reads = Object.entries(rec(d.reads))
    .filter(([scope, n]) => SCOPE.test(scope) && int(n) !== null)
    .slice(0, 20)
    .map(([scope, n]) => ({ scope, count: n as number }));
  return {
    kind: "ok",
    agentVersion: str(d.agent_version, 40),
    link: LINKS.has(d.link as AccessOk["link"])
      ? (d.link as AccessOk["link"])
      : "none",
    reads,
    tokens: list(d.tokens)
      .map(mapToken)
      .filter((t): t is AccessToken => t !== null),
    tokensOthers: int(d.tokens_others) ?? 0,
    phones: int(d.phones),
    outbound: list(d.outbound, 10).flatMap((raw) => {
      const o = rec(raw);
      const to = str(o.to, 253);
      const why = str(o.why) as Why | null;
      return to && HOST.test(to) && why && WHYS.has(why) ? [{ to, why }] : [];
    }),
    fleetMembers: int(d.fleet_members),
    journalOk: d.journal_ok === true,
    journalAll: d.journal_all === true,
    journal: list(d.journal, 20)
      .map(mapLine)
      .filter((l): l is JournalLine => l !== null),
  };
}

/** Une lecture ratée de agent.access, dite en clair. */
export function accessError(
  status: number | undefined,
  reason: string,
  lang: Locale,
): AccessView {
  if (status === 401 || status === 403)
    return {
      kind: "denied",
      reason: tr(lang, {
        en: "The console’s token cannot read this NAS’s access (system:read right).",
        fr: "Le jeton de la console ne peut pas lire les accès de ce NAS (droit system:read).",
      }),
    };
  if (status === 404)
    return {
      kind: "old",
      reason: tr(lang, {
        en: "This agent doesn’t show its access yet: update it.",
        fr: "Cet agent ne montre pas encore ses accès : le mettre à jour.",
      }),
    };
  return { kind: "down", reason };
}

const SCOPES: Record<string, { en: string; fr: string }> = {
  "system:read": { en: "system", fr: "système" },
  "storage:read": { en: "storage", fr: "stockage" },
  "backup:read": { en: "backups", fr: "sauvegardes" },
  "security:read": { en: "security", fr: "sécurité" },
  "personal:read": {
    en: "accounts and connections",
    fr: "comptes et connexions",
  },
  "audit:read": { en: "Fulmar’s journal", fr: "journal de Fulmar" },
  "audit:checks": { en: "checks", fr: "contrôles" },
  "devices:pair": { en: "pair phones", fr: "appairer des téléphones" },
  "agent:setup": { en: "see every token", fr: "voir tous les jetons" },
  "fleet:manage": { en: "manage the fleet", fr: "gérer le parc" },
};

/** Un droit, en mots ; un droit inconnu reste tel quel. */
export function scopeWords(scope: string, lang: Locale): string {
  const words = SCOPES[scope];
  return words ? tr(lang, words) : scope;
}

/** Le nom d'un jeton : celui de la console du projet se dit en mots. */
export function tokenName(label: string, lang: Locale): string {
  return label === CONSOLE_LABEL
    ? tr(lang, { en: "Project console", fr: "Console du projet" })
    : label;
}

/** Les droits d'un jeton en mots : ses lectures, puis ce qu'il change chez Fulmar lui-même
 * (jamais dans DSM). Un droit qui n'existe plus (« dsm:update » d'un ancien jeton) se tait. */
// Les droits qui changent quelque chose chez Fulmar.
const WRITE_SCOPES = ["devices:pair", "fleet:manage", "agent:setup"];
// Les droits retirés avec les écritures dans DSM (bloc 1 du 2026-12-08).
const GONE_SCOPES = [
  "packages:update",
  "dsm:update",
  "access:close",
  "backup:run",
];

export function rightsWords(scopes: string[], lang: Locale): string {
  const writes = WRITE_SCOPES.filter((s) => scopes.includes(s));
  const reads = scopes.filter(
    (s) => !WRITE_SCOPES.includes(s) && !GONE_SCOPES.includes(s),
  );
  const parts: string[] = [];
  if (reads.length)
    parts.push(
      tr(lang, {
        en: `reads ${reads.map((s) => scopeWords(s, lang)).join(", ")}`,
        fr: `lit ${reads.map((s) => scopeWords(s, lang)).join(", ")}`,
      }),
    );
  if (writes.length)
    parts.push(
      tr(lang, {
        en: `may ${writes.map((s) => scopeWords(s, lang)).join(", ")}`,
        fr: `peut ${writes.map((s) => scopeWords(s, lang)).join(", ")}`,
      }),
    );
  return parts.join(" · ");
}

export function whyWords(why: Why, lang: Locale): string {
  const words: Record<Why, { en: string; fr: string }> = {
    synology_advisories: {
      en: "Synology’s security advisories and model status: public pages, nothing about this NAS is sent",
      fr: "Avis de sécurité et statut des modèles de Synology : pages publiques, rien de ce NAS n'est envoyé",
    },
    phones_relay: {
      en: "Relay of the paired phones: sealed boxes only the phones can open",
      fr: "Relais des téléphones appairés : des boîtes scellées que seuls les téléphones ouvrent",
    },
    alert_ntfy: { en: "Alerts by ntfy", fr: "Alertes par ntfy" },
    alert_email: { en: "Alerts by email", fr: "Alertes par courriel" },
    alert_webhook: { en: "Alerts by webhook", fr: "Alertes par webhook" },
  };
  return tr(lang, words[why]);
}

/** La carte d'un NAS fictif : un exemple, jamais un vrai NAS, sans geste. */
export function demoAccess(lang: Locale): AccessOk {
  const day = 86_400_000;
  const now = Date.now();
  const at = (days: number) => new Date(now - days * day).toISOString();
  return {
    kind: "ok",
    demo: true,
    agentVersion: null,
    link: "releveur",
    reads: [
      { scope: "system:read", count: 12 },
      { scope: "storage:read", count: 6 },
      { scope: "backup:read", count: 5 },
      { scope: "security:read", count: 6 },
    ],
    tokens: [
      {
        id: "demo0001",
        label: CONSOLE_LABEL,
        isConsole: true,
        scopes: ["system:read", "storage:read", "devices:pair"],
        networks: ["172.29.54.0/24"],
        createdAt: at(30),
        expiresAt: new Date(now + 335 * day).toISOString(),
        lastUsedAt: new Date(now - 60_000).toISOString(),
      },
      {
        id: "demo0002",
        label: tr(lang, { en: "assistant", fr: "assistant" }),
        isConsole: false,
        scopes: ["system:read", "storage:read"],
        networks: [],
        createdAt: at(12),
        expiresAt: new Date(now + 78 * day).toISOString(),
        lastUsedAt: at(2),
      },
    ],
    tokensOthers: 0,
    phones: 2,
    outbound: [{ to: "www.synology.com", why: "synology_advisories" }],
    fleetMembers: null,
    journalOk: true,
    journalAll: true,
    journal: [
      {
        ts: new Date(now - 60_000).toISOString(),
        channel: "rest",
        op: "system.info",
        outcome: "ok",
        token: CONSOLE_LABEL,
      },
      {
        ts: new Date(now - 120_000).toISOString(),
        channel: "internal",
        op: "metrics.sample",
        outcome: "ok",
        token: null,
      },
    ],
  };
}
