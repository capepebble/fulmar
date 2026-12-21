// Les filtres de « À faire » (2026-12-21) : ce qu'on a mis en pause (« Plus tard ») et ce qu'on
// ne suit plus (« Ignorés »). Rien de ce qu'on écarte ne disparaît sans trace : chaque ligne dit
// ce qu'elle cache et se reprend d'un geste.

import type { FollowRule } from "./follow";
import type { Nas } from "./types";

export interface LaterRow {
  nas: Nas;
  checkId: string;
  title: string;
  level: "failed" | "warning";
  until: string;
  note: string;
}

export interface IgnoredRow {
  /** Un NAS, ou « * » pour tout le parc. */
  scope: string;
  nasName: string | null;
  checkId: string;
  title: string;
  /** Combien de NAS ont ce contrôle en échec ou à surveiller, caché par la règle. */
  hidden: number;
}

export function parked(
  fleet: Nas[],
  rules: readonly FollowRule[],
): { later: LaterRow[]; ignored: IgnoredRow[] } {
  const later: LaterRow[] = [];
  for (const nas of fleet)
    for (const c of nas.checks)
      if (c.snoozed && (c.status === "failed" || c.status === "warning"))
        later.push({
          nas,
          checkId: c.id,
          title: c.title,
          level: c.status,
          until: c.snoozed.until,
          note: c.snoozed.note,
        });
  later.sort((x, y) => x.until.localeCompare(y.until));

  const ignored = rules.map((r) => {
    const scoped =
      r.scope === "*" ? fleet : fleet.filter((n) => n.id === r.scope);
    const checks = scoped.flatMap((n) =>
      n.checks.filter((c) => c.id === r.checkId),
    );
    return {
      scope: r.scope,
      nasName:
        r.scope === "*"
          ? null
          : (fleet.find((n) => n.id === r.scope)?.name ?? r.scope),
      checkId: r.checkId,
      title: checks[0]?.title ?? r.checkId,
      hidden: checks.filter(
        (c) => c.status === "failed" || c.status === "warning",
      ).length,
    };
  });
  return { later, ignored };
}
