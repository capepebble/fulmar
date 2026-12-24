import type { Texts } from "@/i18n";
import { setupProblem } from "./setup-errors";

// Ajouter un NAS par le releveur (bloc 1 du 2026-12-08) : le hub rend un texte à coller dans une
// tâche de démarrage de DSM ; le NAS paraît au premier relevé déposé. Ce module lit les réponses
// du hub, sans rien appeler : les appels sont dans `setup.ts`.

// Comme l'agent l'admet (`valid_deposit_address`) : un nom ou une adresse IPv4, puis un port.
const DEPOSIT = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?:[0-9]{1,5}$/;
const MEMBER_ID = /^[0-9a-f]{8}$/;
const SHA256 = /^[0-9a-f]{64}$/;

/** Un nom ou un lieu tel que l'agent les admet (`ReleveurBody`) : 64 caractères au plus, sans
 * caractère de contrôle. */
export function plainLabel(value: string, max = 64): boolean {
  if (value.length > max) return false;
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

export function validDeposit(value: string): boolean {
  if (!DEPOSIT.test(value)) return false;
  const port = Number(value.slice(value.lastIndexOf(":") + 1));
  return port >= 1 && port <= 65535;
}

/** L'adresse que le NAS doit joindre (décision 3 du bloc 1) : l'hôte par lequel le navigateur
 * ouvre la console, suivi du port du dépôt ; vide si cet hôte ne s'écrit pas ainsi (adresse
 * IPv6) ou ne mène qu'à la machine même (bouclage), à remplir à la main. */
export function depositAddress(host: string | null, port: number): string {
  if (!host || !port || host.startsWith("[")) return "";
  const name = host.replace(/:\d+$/, "");
  // Une page ouverte par une adresse de bouclage : le NAS n'y joindrait que lui-même.
  if (/^(localhost\.?|127(\.\d{1,3}){3})$/i.test(name)) return "";
  // Un nom du tailnet (….ts.net) : le paquet Tailscale de DSM ne branche pas le DNS du tailnet,
  // le NAS ne le résoudrait pas (vu le 2026-12-13) ; l'adresse en 100.x, elle, passe.
  if (/\.ts\.net\.?$/i.test(name)) return "";
  const address = `${name}:${port}`;
  return validDeposit(address) ? address : "";
}

/** Le hub que nomme un texte, montré comme sur la page « Vérifier un texte » : les seize premiers
 * caractères de sa clé (ligne M) et, par le relais, sa boîte (ligne B). L'empreinte ne les couvre
 * pas, et l'adresse du relais est la même pour tous. */
export function hubMarks(text: string): {
  hub: string | null;
  box: string | null;
} {
  const one = (key: string) =>
    new RegExp(`^${key}='([^'\\n]+)'$`, "m").exec(text)?.[1] ?? null;
  return { hub: one("M")?.slice(0, 16) ?? null, box: one("B") };
}

/** Une adresse de dépôt dans le tailnet (100.64.0.0/10) : le NAS la joint par Tailscale. */
export function viaTailscale(address: string): boolean {
  const m = /^100\.(\d{1,3})\./.exec(address.trim());
  return m !== null && Number(m[1]) >= 64 && Number(m[1]) <= 127;
}

/** Ce que Tailscale documente pour qu'un NAS Synology ouvre des connexions vers le tailnet
 * (« configure-host », à refaire à chaque démarrage) : sans elle, le paquet de DSM tourne sans
 * interface réseau et le releveur ne joint pas le hub par son adresse en 100.x (vu sur le NAS
 * d'essai le 2026-12-13 : délai dépassé avant, connexion aussitôt après). */
export const TAILSCALE_OUTBOUND =
  "/var/packages/Tailscale/target/bin/tailscale configure-host; /usr/syno/bin/synosystemctl restart pkgctl-Tailscale.service";

// Les actions qu'un texte peut permettre sur ordre signé (conception
// 2026-12-11-ecritures-ordre-signe) ; aucune : lecture seule.
export const WRITE_ACTS = [
  "access.close",
  "access.open",
  "containers.restart",
  "packages.update",
  "dsm.update",
  "rights.change",
] as const;
export type WriteAct = (typeof WRITE_ACTS)[number];

/** Les actions dans l'ordre où on les lit, avec leur nom entier et leur nom court. */
export const WRITE_ACT_ORDER: readonly WriteAct[] = [
  "dsm.update",
  "packages.update",
  "containers.restart",
  "access.close",
  "access.open",
  "rights.change",
];
export const WRITE_ACT_LABEL: Record<WriteAct, Texts> = {
  "dsm.update": { en: "Update DSM", fr: "Mettre à jour DSM" },
  "packages.update": { en: "Update packages", fr: "Mettre à jour les paquets" },
  "access.close": { en: "Close SSH and Telnet", fr: "Fermer SSH et Telnet" },
  "access.open": {
    en: "Open SSH for a limited time",
    fr: "Ouvrir SSH pour un temps limité",
  },
  "containers.restart": {
    en: "Restart a container",
    fr: "Redémarrer un conteneur",
  },
  "rights.change": {
    en: "Change these rights from here",
    fr: "Changer ces droits d'ici",
  },
};
export const WRITE_ACT_SHORT: Record<WriteAct, Texts> = {
  "dsm.update": { en: "DSM", fr: "DSM" },
  "packages.update": { en: "Packages", fr: "Paquets" },
  "access.close": { en: "SSH and Telnet", fr: "SSH et Telnet" },
  "access.open": { en: "Opening SSH", fr: "Ouverture de SSH" },
  "containers.restart": { en: "Containers", fr: "Conteneurs" },
  "rights.change": { en: "Its own rights", fr: "Ses propres droits" },
};

/** Lire le poids des dossiers partagés (conception 2026-12-23-pour-la-0.7.0, section 8) : une
 * lecture, pas une action ; gratuite, et éteinte par défaut comme elles. */
export const FOLDERS = "folders.read";
export type Right = WriteAct | typeof FOLDERS;
/** Tous les droits d'un NAS, dans l'ordre où on les lit. */
export const RIGHT_ORDER: readonly Right[] = [...WRITE_ACT_ORDER, FOLDERS];
export const RIGHT_LABEL: Record<Right, Texts> = {
  ...WRITE_ACT_LABEL,
  [FOLDERS]: { en: "Read folder sizes", fr: "Lire le poids des dossiers" },
};

/** Ce que change une nouvelle liste de droits : un droit ajouté attend un jour sur le NAS, un droit
 * retiré l'est tout de suite, un droit qui attendait et n'y est plus est annulé. */
export function rightsChange(
  now: readonly Right[],
  waiting: readonly Right[],
  wanted: readonly Right[],
): { added: Right[]; removed: Right[]; cancelled: Right[] } {
  const of = (keep: (r: Right) => boolean) => RIGHT_ORDER.filter(keep);
  return {
    added: of(
      (r) => wanted.includes(r) && !now.includes(r) && !waiting.includes(r),
    ),
    removed: of((r) => now.includes(r) && !wanted.includes(r)),
    cancelled: of((r) => waiting.includes(r) && !wanted.includes(r)),
  };
}

/** Un interrupteur touché. Ouvrir SSH ne va jamais sans pouvoir le fermer (conception
 * 2026-12-22-ouvrir-ssh) : allumer l'un allume l'autre, éteindre « Fermer » éteint les deux. */
export function toggleAct(value: readonly WriteAct[], act: WriteAct) {
  const next = toggleRight(value, act);
  return WRITE_ACTS.filter((a) => next.includes(a));
}

/** Le même geste, sur tous les droits. */
export function toggleRight(value: readonly Right[], act: Right): Right[] {
  const next = new Set(value);
  if (next.has(act)) {
    next.delete(act);
    if (act === "access.close") next.delete("access.open");
  } else {
    next.add(act);
    if (act === "access.open") next.add("access.close");
  }
  return RIGHT_ORDER.filter((r) => next.has(r));
}

/** Les cases « Autoriser » d'un formulaire, chacune une fois, dans l'ordre du texte ; null si
 * une valeur est inconnue. */
export function allowFrom(form: FormData): WriteAct[] | null {
  const asked = form.getAll("allow").map(String);
  if (!asked.every((a) => (WRITE_ACTS as readonly string[]).includes(a)))
    return null;
  if (asked.includes("access.open") && !asked.includes("access.close"))
    return null;
  return WRITE_ACTS.filter((a) => asked.includes(a));
}

export const NO_WRITER_KEY: Texts = {
  en: "Add a passkey from a Mac, an iPhone or a security key first: only such a key can sign orders (a Windows Hello key cannot).",
  fr: "Ajoutez d'abord une clé d'accès d'un Mac, d'un iPhone ou une clé de sécurité : seule une telle clé peut signer des ordres (pas une clé Windows Hello).",
};

export type AddReleveurResult =
  | {
      ok: true;
      id: string;
      text: string;
      fingerprint: string;
      characters: number;
      expiresAt: string;
    }
  | { ok: false; error: Texts };

const INCOMPLETE: Texts = {
  en: "The hub's answer is incomplete: try again.",
  fr: "La réponse du hub est incomplète : réessayez.",
};

/** La réponse de `POST /v1/fleet/releveur`. Un texte incomplet ne s'affiche jamais : collé dans
 * DSM, il ferait tourner autre chose que ce que le hub a émis. */
export function addedReleveur(
  status: number,
  body: Record<string, unknown>,
): AddReleveurResult {
  if (status !== 201)
    return { ok: false, error: setupProblem({ status, ...body }) };
  const nas = (body.nas ?? {}) as { id?: unknown };
  const { text, fingerprint, characters, expires_at } = body;
  if (
    typeof nas.id !== "string" ||
    !MEMBER_ID.test(nas.id) ||
    typeof text !== "string" ||
    !text.startsWith("#!/bin/sh\n") ||
    typeof fingerprint !== "string" ||
    !SHA256.test(fingerprint) ||
    typeof characters !== "number" ||
    typeof expires_at !== "string"
  )
    return { ok: false, error: INCOMPLETE };
  return {
    ok: true,
    id: nas.id,
    text,
    fingerprint,
    characters,
    expiresAt: expires_at,
  };
}

export interface DepositState {
  /** Heure du dernier dépôt accepté ; `null` avant le premier. */
  lastAt: string | null;
  /** Heure du dernier relevé complet ; `null` avant le premier, qui suit d'une minute environ les
   * premières constantes (vu le 2026-12-17). */
  surveyAt: string | null;
  /** Le dernier dépôt refusé pour sa forme ou sa taille, tant qu'aucun n'est passé depuis. */
  refused: { kind: string; code: number; at: string } | null;
  /** Le texte qui tourne sur le NAS est-il celui de la version de ce hub ? `null` : pas encore
   * dit. */
  textCurrent: boolean | null;
  /** Relié par le relais : aucune adresse de dépôt (conception 2026-12-13-depot-par-le-relais). */
  relay: boolean;
  /** Depuis quand les disques du NAS sont au repos, son relevé complet en attente de leur réveil
   * (conception du 2026-12-09) ; `null` s'ils ne le sont pas. */
  restSince: string | null;
  /** Les actions que le texte réellement collé permet sur ordre signé ; vide : lecture seule. */
  allow: WriteAct[];
  /** Depuis quand un texte préparé attend que ce NAS se présente avec lui (collé mais tâche pas
   * exécutée, ou pas encore collé) ; `null` si rien n'attend. */
  textPendingSince: string | null;
  /** « Revérifier maintenant » demandé, en attente des prochaines constantes (2026-12-21). */
  againPending: boolean;
  /** La version (entière) du programme qui tourne sur le NAS ; `null` : pas encore dite. */
  programN: number | null;
  /** Quand ce NAS referme SSH, ouvert pour un temps par un ordre signé ; `null` : rien à
   * refermer (conception 2026-12-22-ouvrir-ssh). */
  sshClosesAt: string | null;
  /** Il l'a refermé depuis son dernier relevé complet. */
  sshClosed: boolean;
  /** Les droits ajoutés par un ordre signé, qui attendent leur heure sur ce NAS. */
  rightsPending: { right: Right; from: string }[];
  /** Ce NAS laisse lire le poids de ses dossiers. */
  folders: boolean;
}

/** Où en est un NAS relié par le releveur, lu dans `GET /v1/fleet`. */
export function depositState(
  body: Record<string, unknown>,
  id: string,
): DepositState | null {
  if (!Array.isArray(body.nas)) return null;
  const entry = body.nas.find(
    (n: unknown) => (n as { id?: unknown } | null)?.id === id,
  ) as { deposit?: unknown } | undefined;
  const d = entry?.deposit as Record<string, unknown> | undefined;
  if (!d || typeof d !== "object") return null;
  const r = d.refused as Record<string, unknown> | null | undefined;
  const refused =
    r &&
    typeof r.kind === "string" &&
    typeof r.code === "number" &&
    typeof r.at === "string"
      ? { kind: r.kind, code: r.code, at: r.at }
      : null;
  const lastAt = typeof d.last_at === "string" ? d.last_at : null;
  return {
    lastAt,
    // Un hub d'avant ne dit pas son dernier relevé complet : le dernier dépôt en tient lieu.
    surveyAt:
      typeof d.survey_at === "string"
        ? d.survey_at
        : "survey_at" in d
          ? null
          : lastAt,
    refused,
    textCurrent: typeof d.text_current === "boolean" ? d.text_current : null,
    relay: d.relay === true,
    restSince: typeof d.rest_since === "string" ? d.rest_since : null,
    allow: Array.isArray(d.allow)
      ? WRITE_ACTS.filter((a) => (d.allow as unknown[]).includes(a))
      : [],
    textPendingSince:
      typeof d.text_pending_since === "string" ? d.text_pending_since : null,
    againPending: d.again_pending === true,
    programN: typeof d.program_n === "number" ? d.program_n : null,
    sshClosesAt: typeof d.ssh_closes_at === "string" ? d.ssh_closes_at : null,
    sshClosed: d.ssh_closed === true,
    rightsPending: Array.isArray(d.rights_pending)
      ? (d.rights_pending as { right?: unknown; from?: unknown }[]).filter(
          (p): p is { right: Right; from: string } =>
            RIGHT_ORDER.some((r) => r === p?.right) &&
            typeof p.from === "string",
        )
      : [],
    folders: d.folders === true,
  };
}

// Le NAS envoie son relevé complet toutes les dix minutes ; disques au repos, il attend leur
// réveil, six heures au plus (conception du 2026-12-09).
const SURVEY_EVERY_MS = 10 * 60_000;
const REST_AT_MOST_MS = 6 * 3_600_000;
/** Le premier programme qui sait relire sur demande du hub (« Revérifier maintenant »). */
const RECHECK_FROM = 4003;

/** Quand arrive le prochain relevé complet : à l'heure (« due »), ou au réveil des disques au plus
 * tard (« rest ») ; `null` avant le premier. */
export function nextReading(
  state: DepositState | null,
  _now: Date,
): { kind: "due" | "rest"; at: string } | null {
  if (!state?.surveyAt) return null;
  const last = Date.parse(state.surveyAt);
  return state.restSince
    ? { kind: "rest", at: new Date(last + REST_AT_MOST_MS).toISOString() }
    : { kind: "due", at: new Date(last + SURVEY_EVERY_MS).toISOString() };
}

/** « Revérifier maintenant » : seulement sur un NAS dont le programme sait le faire. */
export function canRecheck(state: DepositState | null): boolean {
  return (state?.programN ?? 0) >= RECHECK_FROM;
}

// L'ancien programme voit sa tâche changer et s'arrête en trois minutes au plus ; il dépose ses
// constantes toutes les trente secondes (deux minutes par le relais). Sans rien de lui depuis
// plus longtemps, après la préparation du texte, c'est qu'il s'est arrêté.
const STOPPED_AFTER_MS = 100_000;
const STOPPED_AFTER_RELAY_MS = 5 * 60_000;

/** Un texte préparé attend son NAS : « paste », il reste à le coller dans la tâche (l'ancien
 * programme dépose encore, ou le NAS n'a jamais rien envoyé) ; « run », il est collé, l'ancien
 * programme s'est arrêté en voyant sa tâche changer, et il reste à exécuter la tâche : DSM ne
 * relance pas une tâche de démarrage qu'on modifie (vu sur un vrai NAS le 2026-12-16). */
export function textWaiting(
  state: DepositState | null,
  now: Date,
): "paste" | "run" | null {
  if (!state?.textPendingSince) return null;
  const since = Date.parse(state.textPendingSince);
  const last = state.lastAt ? Date.parse(state.lastAt) : Number.NaN;
  if (Number.isNaN(since) || Number.isNaN(last)) return "paste";
  // Déjà muet avant la préparation : rien ne dit que le texte est collé.
  if (last < since) return "paste";
  const quiet = state.relay ? STOPPED_AFTER_RELAY_MS : STOPPED_AFTER_MS;
  return now.getTime() - last > quiet ? "run" : "paste";
}

// Le hub dit un NAS injoignable sans rien de lui depuis cinq minutes (`fleet.py`) : la console
// montre alors ce qu'il faut vérifier, comme avant le premier relevé.
const SILENT_AFTER_MS = 5 * 60_000;

/** Un NAS relié par le releveur qui ne dépose pas : rien encore (`never`), ou plus rien depuis
 * cinq minutes (`silent`) ; `null` s'il dépose, ou si le hub ne parle pas de dépôt. */
export function depositSilence(
  state: DepositState | null,
  now: Date,
): "never" | "silent" | null {
  if (!state) return null;
  if (state.lastAt === null) return "never";
  const last = Date.parse(state.lastAt);
  if (Number.isNaN(last)) return null;
  return now.getTime() - last > SILENT_AFTER_MS ? "silent" : null;
}
