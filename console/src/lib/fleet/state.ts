// État d'un NAS (conception, § 6) : le pire de son accessibilité et de ses contrôles, ceux « à
// titre indicatif » exclus. Un seul jeu de mots, partout.

import type { Texts } from "@/i18n";
import type { Nas, Status } from "./types";

export type NasState =
  | "offline"
  | "failed"
  | "denied"
  | "agent_down"
  | "warning"
  | "unlinked"
  | "unknown"
  | "pending"
  | "ok";

/** Du pire au meilleur. */
export const NAS_STATE_ORDER: NasState[] = [
  "offline",
  "failed",
  "denied",
  "agent_down",
  "warning",
  "unlinked",
  "unknown",
  "pending",
  "ok",
];

export const NAS_STATE_LABEL: Record<NasState, Texts> = {
  offline: { en: "Offline", fr: "Hors ligne" },
  failed: { en: "Failed", fr: "En échec" },
  denied: { en: "Access denied", fr: "Accès refusé" },
  agent_down: { en: "Agent unreachable", fr: "Agent injoignable" },
  warning: { en: "Warning", fr: "À surveiller" },
  unlinked: { en: "Not linked yet", fr: "Pas encore relié" },
  unknown: { en: "Unknown", fr: "Inconnu" },
  pending: { en: "First reading under way", fr: "Premier relevé en cours" },
  ok: { en: "OK", fr: "OK" },
};

export const SEVERITY_LABEL: Record<"high" | "medium" | "info", Texts> = {
  high: { en: "High severity", fr: "Gravité haute" },
  medium: { en: "Medium severity", fr: "Gravité moyenne" },
  info: { en: "For information", fr: "À titre indicatif" },
};

export const STATUS_LABEL: Record<Status, Texts> = {
  failed: { en: "Failed", fr: "En échec" },
  warning: { en: "Warning", fr: "À surveiller" },
  ok: { en: "OK", fr: "OK" },
  unknown: { en: "Unknown", fr: "Inconnu" },
};

/** Un contrôle compte pour l'état : suivi, et pas « à titre indicatif ». */
export function counts(c: Nas["checks"][number]): boolean {
  return c.severity !== "info" && c.followed !== false;
}

/** Le pire des contrôles suivis, ceux « à titre indicatif » exclus. */
export function checksStatus(nas: Nas): Status {
  const counted = nas.checks.filter(counts);
  for (const s of ["failed", "warning", "unknown"] as const)
    if (counted.some((c) => c.status === s)) return s;
  return "ok";
}

export function nasState(nas: Nas): NasState {
  switch (nas.agent.kind) {
    case "unlinked":
      return "unlinked";
    case "down":
      return "offline";
    case "denied":
      return "denied";
    case "pending":
      return "pending";
    case "ok":
      return checksStatus(nas);
  }
}

/** Tri du pire au meilleur ; à égalité, l'ordre du parc est gardé (tri stable). */
export function byState(a: Nas, b: Nas): number {
  return (
    NAS_STATE_ORDER.indexOf(nasState(a)) - NAS_STATE_ORDER.indexOf(nasState(b))
  );
}

/** Comptes des contrôles d'un NAS, les mêmes partout (en-tête, onglet, carte) : les contrôles
 * « à titre indicatif » qui ne sont pas OK comptent à part. */
export function checkCounts(nas: Nas): {
  failed: number;
  warning: number;
  ok: number;
  unknown: number;
  info: number;
  /** Contrôles qu'on ne suit plus. */
  muted: number;
} {
  const c = nas.checks.filter((x) => x.followed !== false);
  const counted = (s: Status) =>
    c.filter((x) => x.status === s && x.severity !== "info").length;
  return {
    failed: counted("failed"),
    warning: counted("warning"),
    ok: c.filter((x) => x.status === "ok").length,
    unknown: c.filter((x) => x.status === "unknown").length,
    info: c.filter(
      (x) =>
        x.severity === "info" &&
        (x.status === "failed" || x.status === "warning"),
    ).length,
    muted: nas.checks.length - c.length,
  };
}

/** Ce que la barre latérale met à droite du nom d'un NAS : le nombre de ses points à traiter
 * s'il est lu, un mot s'il ne l'est pas (hors ligne, ou jamais relié : en attente de son premier
 * relevé). Jamais un nombre pour un NAS qu'on ne lit pas : « 1 » en rouge se lisait « relié,
 * une erreur » (2026-12-16). */
export function sidebarMark(
  status: NasState,
  issues: number,
):
  | { kind: "count"; n: number }
  | { kind: "word"; word: "offline" | "waiting" }
  | null {
  if (status === "pending" || status === "unlinked")
    return { kind: "word", word: "waiting" };
  if (status === "offline") return { kind: "word", word: "offline" };
  return issues ? { kind: "count", n: issues } : null;
}
