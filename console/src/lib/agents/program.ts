// Le programme de Fulmar sur chaque NAS, le releveur (conception 2026-12-13-mise-a-jour-signee) :
// celui qu'il tourne, celui qu'il pourrait tourner, et où en est la mise à jour. Lu tel que le hub
// le rend (`GET /v1/updates`), sans rien garder d'étrange.

import type { Locale } from "@/i18n";

export type ProgramState =
  | "current"
  | "behind"
  | "offered"
  | "refused"
  | "unknown";

export interface ProgramRow {
  nas: string;
  running: { n: number; r: string } | null;
  target: { version: string; n: number; r: string } | null;
  state: ProgramState;
  reason: string | null;
  /** Le texte du NAS a des clés d'accès : la mise à jour se signe d'un Touch ID. */
  keys: boolean;
}

const MEMBER = /^[0-9a-f]{8}$/;
const SHA = /^[0-9a-f]{64}$/;
const STATES: readonly ProgramState[] = [
  "current",
  "behind",
  "offered",
  "refused",
  "unknown",
];

function number(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : null;
}

function running(value: unknown): ProgramRow["running"] | "bad" {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object") return "bad";
  const v = value as Record<string, unknown>;
  const n = number(v.n);
  return n !== null && typeof v.r === "string" && SHA.test(v.r)
    ? { n, r: v.r }
    : "bad";
}

function target(value: unknown): ProgramRow["target"] | "bad" {
  const base = running(value);
  if (base === null || base === "bad") return base;
  const version = (value as Record<string, unknown>).version;
  return typeof version === "string" && version.length <= 20
    ? { ...base, version }
    : "bad";
}

export function programRows(body: unknown): ProgramRow[] {
  if (typeof body !== "object" || body === null) return [];
  const members = (body as { members?: unknown }).members;
  if (!Array.isArray(members)) return [];
  const out: ProgramRow[] = [];
  for (const m of members) {
    if (typeof m !== "object" || m === null) continue;
    const v = m as Record<string, unknown>;
    const run = running(v.running);
    const want = target(v.target);
    if (
      typeof v.nas !== "string" ||
      !MEMBER.test(v.nas) ||
      run === "bad" ||
      want === "bad" ||
      !STATES.includes(v.state as ProgramState)
    )
      continue;
    out.push({
      nas: v.nas,
      running: run,
      target: want,
      state: v.state as ProgramState,
      reason:
        typeof v.reason === "string" && v.reason.length <= 40 ? v.reason : null,
      keys: v.keys === true,
    });
  }
  return out;
}

/** 0.3.2 pour 3002 : le numéro que porte chaque programme. */
export function versionOf(n: number): string {
  return `${Math.floor(n / 1_000_000)}.${Math.floor(n / 1000) % 1000}.${n % 1000}`;
}

/** La phrase de la carte : combien peuvent passer à quelle version, ou que tout est à jour. */
export function programSentence(rows: ProgramRow[], lang: Locale): string {
  const fr = lang === "fr";
  if (!rows.length)
    return fr ? "Aucun NAS relié par sa tâche." : "No NAS linked by its task.";
  const late = rows.filter(
    (r) => r.state === "behind" || r.state === "refused",
  );
  const version = rows.find((r) => r.target)?.target?.version;
  if (late.length && version)
    return fr
      ? `${late.length} NAS ${late.length > 1 ? "peuvent" : "peut"} passer à la version ${version}, signée par Cape Pebble.`
      : `${late.length} NAS can move to version ${version}, signed by Cape Pebble.`;
  const offered = rows.filter((r) => r.state === "offered").length;
  if (offered)
    return fr
      ? `Mise à jour proposée à ${offered} NAS : elle passe à ${offered > 1 ? "leur" : "son"} relevé suivant, dans la minute.`
      : `Update offered to ${offered} NAS: it goes through at ${offered > 1 ? "their" : "its"} next reading, within a minute.`;
  const current = rows.filter((r) => r.state === "current");
  const shown = current[0]?.running ? versionOf(current[0].running.n) : null;
  if (current.length === rows.length && shown)
    return fr
      ? `${rows.length > 1 ? `Les ${rows.length} NAS ont` : "Le NAS a"} la dernière version de Fulmar (${shown}).`
      : `${rows.length > 1 ? `All ${rows.length} NAS have` : "The NAS has"} the latest version of Fulmar (${shown}).`;
  return fr
    ? "Aucune version signée à proposer pour l'instant."
    : "No signed version to offer for now.";
}

const REASONS: Record<string, { en: string; fr: string }> = {
  older: {
    en: "an older version than the one it runs",
    fr: "version plus ancienne que la sienne",
  },
  release: {
    en: "not signed by Cape Pebble",
    fr: "pas signée par Cape Pebble",
  },
  hub: {
    en: "this engine's consent did not match the key in its text",
    fr: "l'accord de ce moteur ne correspond pas à la clé de son texte",
  },
  keys: {
    en: "its text has passkeys: sign with Touch ID",
    fr: "son texte a des clés d'accès : signer avec Touch ID",
  },
  order: {
    en: "no signed order with it",
    fr: "pas d'ordre signé avec elle",
  },
  program: {
    en: "the engine served another program",
    fr: "le moteur a servi un autre programme",
  },
  crypto: {
    en: "DSM's cryptography library is missing",
    fr: "la bibliothèque de chiffrement de DSM manque",
  },
  disk: {
    en: "could not write on the NAS",
    fr: "écriture impossible sur le NAS",
  },
  format: { en: "malformed offer", fr: "offre mal formée" },
};

/** Pourquoi un NAS a refusé une mise à jour, dit simplement. */
export function programReason(reason: string, lang: Locale): string {
  if (reason.startsWith("order-")) {
    const why = reason.slice(6);
    return lang === "fr"
      ? `l'ordre signé a été refusé (${why === "signature" ? "signature d'une clé d'accès inconnue" : why})`
      : `the signed order was refused (${why === "signature" ? "not signed by a passkey of its text" : why})`;
  }
  const known = REASONS[reason];
  return known
    ? known[lang]
    : lang === "fr"
      ? `refusée (${reason})`
      : `refused (${reason})`;
}
