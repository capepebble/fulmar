// Les filtres de « À faire » (2026-12-21) : ce qu'on a mis en pause (« Plus tard ») et ce qu'on
// ne suit plus (« Ignorés »). Rien de ce qu'on écarte ne disparaît sans trace : chaque ligne dit
// ce qu'elle cache et se reprend d'un geste.

import type { FollowRule } from "./follow";
import type { Check, Nas } from "./types";

export interface LaterRow {
  nas: Nas;
  checkId: string;
  title: string;
  level: "failed" | "warning";
  until: string;
  note: string;
  /** Un disque mis de côté seul, depuis Stockage ; absent : le contrôle entier. */
  item?: string;
}

export interface IgnoredRow {
  /** Un NAS, ou « * » pour tout le parc. */
  scope: string;
  nasName: string | null;
  checkId: string;
  title: string;
  /** Combien de NAS ont ce contrôle en échec ou à surveiller, caché par la règle. */
  hidden: number;
  item?: string;
}

/** Le hub met le contrôle entier de côté quand chacun de ses disques l'est : ce sont alors eux
 * qu'on montre, pas le contrôle une fois de plus. */
function byItems(c: Check): boolean {
  return (c.itemsAside ?? []).some((a) =>
    c.items.some(
      (i) => i.startsWith(`${a.name} :`) || i.startsWith(`${a.name}:`),
    ),
  );
}

const open = (c: Check) => c.status === "failed" || c.status === "warning";

/** Combien de lignes sont écartées de « À faire » sur ce NAS. */
export function parkedCounts(nas: Nas): { later: number; ignored: number } {
  const kinds = nas.checks.flatMap((c) => [
    ...(c.itemsAside ?? []).map((i) => i.kind),
    ...(open(c) && c.severity !== "info" && c.followed === false && !byItems(c)
      ? [c.snoozed ? "later" : "ignored"]
      : []),
  ]);
  const later = kinds.filter((k) => k === "later").length;
  return { later, ignored: kinds.length - later };
}

export function parked(
  fleet: Nas[],
  rules: readonly FollowRule[],
): { later: LaterRow[]; ignored: IgnoredRow[] } {
  const later: LaterRow[] = [];
  for (const nas of fleet)
    for (const c of nas.checks) {
      for (const i of c.itemsAside ?? [])
        if (i.kind === "later" && i.until)
          later.push({
            nas,
            checkId: c.id,
            title: c.title,
            level: i.level,
            until: i.until,
            note: i.note,
            item: i.name,
          });
      if (
        c.snoozed &&
        (c.status === "failed" || c.status === "warning") &&
        !byItems(c)
      )
        later.push({
          nas,
          checkId: c.id,
          title: c.title,
          level: c.status,
          until: c.snoozed.until,
          note: c.snoozed.note,
        });
    }
  later.sort((x, y) => x.until.localeCompare(y.until));

  const alone: IgnoredRow[] = fleet.flatMap((nas) =>
    nas.checks.flatMap((c) =>
      (c.itemsAside ?? [])
        .filter((i) => i.kind === "ignored")
        .map((i) => ({
          scope: nas.id,
          nasName: nas.name,
          checkId: c.id,
          title: c.title,
          hidden: 1,
          item: i.name,
        })),
    ),
  );
  const whole: IgnoredRow[] = rules.map((r) => {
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
  return { later, ignored: [...whole, ...alone] };
}
