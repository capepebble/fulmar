// Le châssis d'un NAS : combien de baies, et comment les dessiner (revue du 2026-12-21). DSM ne
// donne que les disques présents ; les baies vides viennent du modèle, par son préfixe (les
// chiffres avant l'année : DS9|23+). Le préfixe dit la capacité avec extensions, pas les baies :
// d'où cette table, relevée le 2026-12-22 sur les fiches et le comparateur de synology.com (52
// modèles en vente) et son guide des caractéristiques (modèles précédents). Un modèle absent se
// dessine avec les seuls disques lus, sans baie vide inventée.

import { diskVerdict } from "./disks";
import type { Disk, Nas } from "./types";

const TOWER: Record<string, number> = {
  "1": 1,
  "2": 2,
  "4": 4,
  "6": 6,
  "7": 2,
  "9": 4,
  "10": 5,
  "15": 5,
  "16": 6,
  "18": 8,
  "24": 12,
  "30": 6,
  "36": 12,
};
const RACK: Record<string, number> = {
  "2": 2,
  "4": 4,
  "8": 4,
  "12": 8,
  "16": 4,
  "24": 12,
  "28": 16,
  "36": 12,
  "40": 16,
  "48": 12,
  "64": 16,
  "116": 20,
};

/** Le nombre de baies d'un modèle, ou `null` s'il n'est pas dans la table. */
export function bayCount(model: string): number | null {
  const m = /^(DS|RS)(\d{1,3})(\d{2})(?!\d)/.exec(model.trim().toUpperCase());
  if (!m) return null;
  return (m[1] === "RS" ? RACK : TOWER)[m[2]] ?? null;
}

/** L'état d'une baie : celui de son disque, `off` quand on ne sait plus, `null` si elle est vide. */
export type Bay = "ok" | "warn" | "crit" | "off" | null;

export interface Front {
  bays: Bay[];
  rack: boolean;
  /** Baies par rangée : les grands modèles en ont plusieurs. */
  perRow: number;
}

/** Les disques dans le NAS lui-même : ni les M.2 du cache, ni ceux d'une unité d'extension. */
export const inBay = (d: Disk): boolean => !d.slot;

export function front(nas: Nas, known: boolean): Front {
  const disks = nas.disks.filter((d) => inBay(d) && d.bay >= 1 && d.bay <= 60);
  const rack = /^(RS|FS|SA|HD|UC)/i.test(nas.model);
  const highest = Math.max(0, ...disks.map((d) => d.bay));
  const count = Math.max(bayCount(nas.model) ?? 0, highest) || 2;
  const bays: Bay[] = Array.from({ length: count }, () => null);
  for (const d of disks)
    bays[d.bay - 1] = known ? diskVerdict(d, "en").tone : "off";
  return {
    bays,
    rack,
    perRow: rack ? (count > 16 ? 5 : 4) : count > 8 ? 6 : count,
  };
}
