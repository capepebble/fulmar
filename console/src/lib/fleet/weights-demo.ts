// Le poids des dossiers du parc fictif : un seul dossier partagé a été lu, celui des clients du
// cabinet. Noms inventés.

import { type Locale, tr } from "@/i18n";
import type { FolderResult, FolderScans, WeightRow } from "./weights";

export const DEMO_SCANS: FolderScans = {
  allowed: true,
  scan: null,
  results: [],
};

const GB = 1024 ** 3;
const day = (iso: string) => Date.parse(iso) / 1000;

export function demoResult(
  nasId: string,
  share: string,
  lang: Locale,
): FolderResult | null {
  if (nasId !== "cabinet" || share !== "Clients") return null;
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  // [parent, nom, Go, fichiers, Go de ses propres fichiers, le plus récent]
  const rows = (
    [
      [-1, "", 8806, 1_204_331, 12, "2026-12-22"],
      [0, t("Closed files", "Dossiers clos"), 3990, 611_204, 0, "2024-11-30"],
      [0, t("Open files", "Dossiers en cours"), 2520, 402_118, 4, "2026-12-22"],
      [0, "#recycle", 1150, 88_410, 0, "2026-12-19"],
      [
        0,
        t("Hearing videos", "Vidéos d'audience"),
        860,
        312,
        860,
        "2026-10-02",
      ],
      [0, t("Templates", "Modèles"), 41, 9_870, 41, "2026-09-14"],
      [1, "2019", 1510, 201_400, 1510, "2020-01-14"],
      [1, "2020", 1210, 190_022, 1210, "2021-02-03"],
      [1, "2021", 830, 141_300, 830, "2022-03-18"],
      [2, "Dupont", 940, 88_204, 940, "2026-12-22"],
      [2, "Maison Verte", 720, 120_310, 720, "2026-12-18"],
      [2, "Atelier Sud", 410, 71_002, 410, "2026-11-27"],
      [3, t("Old scans", "Anciens scans"), 990, 61_000, 990, "2023-05-06"],
    ] as [number, string, number, number, number, string][]
  ).map(
    ([parent, name, gb, files, own, at]): WeightRow => [
      parent,
      name,
      gb * GB,
      files,
      own * GB,
      day(at),
    ],
  );
  return {
    share,
    at: "2026-12-22T21:14:00.000Z",
    files: 1_204_331,
    bytes: 8806 * GB,
    folders: 48_210,
    unread: 0,
    cut: false,
    seconds: 52 * 60,
    rows,
    biggest: [],
  };
}
