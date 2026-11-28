import "server-only";

// Courbes et date de remplissage. Une seule source par NAS (conception du 2026-11-23) :
// l'historique de son agent quand il le tient, sinon aucune.
// Les NAS fictifs ont des séries synthétiques. Une source en panne n'empêche pas la page de
// s'afficher : les courbes manquent et la raison est rendue.

import type { Texts } from "@/i18n";
import { agentHistory, type HistoryReader } from "@/lib/agents/history";
import {
  type DetailSeries,
  historyCurves,
  historyDetail,
  historyFill,
} from "@/lib/agents/history-map";
import { demoFill, demoSeries } from "./demo";
import { type FillForecast, fillForecast } from "./forecast";
import { METRICS, type NasCurves, type Period, type Point } from "./series";
import type { Nas, Volume } from "./types";

export type { NasCurves };

export type CurveSource = "agent" | "demo" | null;

/** D'où viennent les courbes d'un NAS : une seule source à la fois. */
export function curveSource(nas: Nas): CurveSource {
  if (!nas.live) return "demo";
  if (nas.agentHistory) return "agent";
  return null;
}

/** Courbes d'un parc, et la raison quand une lecture a échoué (`null` sinon). */
export interface CurvesRead {
  curves: Map<string, NasCurves>;
  failure: Texts | null;
}

export async function fleetCurves(
  fleet: Nas[],
  period: Period,
  now: Date,
  history: HistoryReader = agentHistory(),
): Promise<Map<string, NasCurves>> {
  return (await readCurves(fleet, period, now, history)).curves;
}

/** Courbes des NAS dont l'agent tient l'historique : une lecture par agent, en parallèle. */
async function fromAgents(
  fleet: Nas[],
  period: Period,
  history: HistoryReader,
): Promise<CurvesRead> {
  const curves = new Map<string, NasCurves>();
  let failure: Texts | null = null;
  const reads = await Promise.all(
    fleet.map((nas) => history.read(nas.id, period)),
  );
  fleet.forEach((nas, i) => {
    const read = reads[i];
    if (!read) return;
    if (read.ok) curves.set(nas.id, historyCurves(read.data, period));
    else
      failure ??= {
        en: `agent history unreadable (${read.reason.en})`,
        fr: `historique de l'agent illisible (${read.reason.fr})`,
      };
  });
  return { curves, failure };
}

export async function readCurves(
  fleet: Nas[],
  period: Period,
  now: Date,
  history: HistoryReader = agentHistory(),
): Promise<CurvesRead> {
  const curves = new Map<string, NasCurves>();
  for (const nas of fleet.filter((n) => curveSource(n) === "demo")) {
    curves.set(
      nas.id,
      Object.fromEntries(
        METRICS.map((m) => [m, demoSeries(nas, m, period, now)]),
      ) as NasCurves,
    );
  }
  const agents = await fromAgents(
    fleet.filter((n) => curveSource(n) === "agent"),
    period,
    history,
  );
  for (const [id, c] of agents.curves) curves.set(id, c);
  return { curves, failure: agents.failure };
}

/** Remplissage d'un volume sur 30 jours (en %) et sa date de remplissage, d'après la source
 * des courbes du NAS. */
export async function volumeHistory(
  nas: Nas,
  volume: Volume,
  now: Date,
  history: HistoryReader = agentHistory(),
): Promise<{ points: Point[]; forecast: FillForecast }> {
  const total = volume.totalBytes;
  const none = { points: [], forecast: { kind: "unknown" } as FillForecast };
  if (total == null || !(total > 0)) return none;
  let fill: { t: string; usedBytes: number }[];
  const source = curveSource(nas);
  if (source === "demo") fill = demoFill(nas, volume, now);
  else if (source === "agent") {
    const read = volume.id ? await history.read(nas.id, "30d") : null;
    if (!read?.ok || !volume.id) return none;
    fill = historyFill(read.data, volume.id);
  } else return none;
  return {
    points: fill.map((p) => ({
      t: p.t,
      v: Math.round((p.usedBytes / total) * 1000) / 10,
    })),
    forecast: fillForecast(fill, total, now),
  };
}

/** Date de remplissage du volume le plus rempli de chaque NAS dont le contrôle de remplissage
 * n'est pas OK : une lecture par NAS concerné, aucune pour les autres. */
export async function fillDates(
  fleet: Nas[],
  now: Date,
  history: HistoryReader = agentHistory(),
): Promise<Map<string, string>> {
  const concerned = fleet.filter((nas) =>
    nas.checks.some(
      (c) =>
        c.id === "storage.volume_usage" &&
        (c.status === "failed" || c.status === "warning"),
    ),
  );
  const found = await Promise.all(
    concerned.map(async (nas) => {
      const fullest = [...nas.volumes].sort((a, b) => b.pct - a.pct)[0];
      if (!fullest) return null;
      const f = await volumeForecast(nas, fullest, now, history);
      return f.kind === "date" ? ([nas.id, f.at] as const) : null;
    }),
  );
  return new Map(found.filter((e) => e !== null));
}

/** Date de remplissage d'un volume, d'après 30 jours de relevés. */
export async function volumeForecast(
  nas: Nas,
  volume: Volume,
  now: Date,
  history: HistoryReader = agentHistory(),
): Promise<FillForecast> {
  return (await volumeHistory(nas, volume, now, history)).forecast;
}

/** Les constantes en détail d'un NAS (charge, swap, interfaces, disques) : depuis l'historique
 * de son agent seulement, sur 24 h ; rien pour un NAS fictif ou sans historique. */
export async function vitalsDetail(
  nas: Nas,
  history: HistoryReader = agentHistory(),
): Promise<DetailSeries[]> {
  if (curveSource(nas) !== "agent") return [];
  const read = await history.read(nas.id, "24h");
  return read?.ok ? historyDetail(read.data, "24h") : [];
}
