import { describe, expect, test } from "vitest";
import { inProgress } from "./in-progress";
import type { Nas } from "./types";

// Ce qui tourne en ce moment sur un NAS : ni bon ni mauvais, juste en cours (2026-12-21).
const nas = {
  readAt: "2026-12-21T15:30:00Z",
  pools: [
    { name: "Groupe de stockage 1", raid: "SHR", status: "normal" },
    {
      name: "Groupe de stockage 2",
      raid: "SHR",
      status: "background_scrubbing",
      activity: {
        label: "Nettoyage des données",
        short: "Nettoyage",
        pct: 7.63,
      },
    },
  ],
  tasks: [
    {
      name: "Vers le bureau",
      running: true,
      lastRunAt: "2026-12-21T15:02:00Z",
    },
    { name: "Nuit", running: false, lastRunAt: "2026-12-21T02:00:00Z" },
  ],
  activeBackup: {
    activated: true,
    devices: [
      { name: "PC-Compta", task: "Postes", running: true, lastSuccessAt: null },
      {
        name: "PC-Accueil",
        task: "Postes",
        running: false,
        lastSuccessAt: null,
      },
    ],
  },
  vault: {
    targets: [
      {
        name: "bureau_1.hbk",
        running: true,
        pct: 37,
        startedAt: "2026-12-21T16:20:00Z",
      },
      { name: "atelier_2.hbk", running: false, pct: null },
    ],
  },
} as unknown as Nas;

describe("ce qui est en cours", () => {
  test("groupes de stockage, Hyper Backup, Active Backup, Vault, dans cet ordre", () => {
    expect(inProgress(nas, "fr")).toEqual([
      {
        what: "Nettoyage des données",
        short: "Nettoyage",
        where: "Groupe de stockage 2",
        pct: 7.63,
        since: null,
      },
      {
        what: "Sauvegarde Hyper Backup",
        short: "Hyper Backup",
        where: "Vers le bureau",
        pct: null,
        since: "2026-12-21T15:02:00Z",
      },
      {
        what: "Sauvegarde Active Backup",
        short: "Active Backup",
        where: "PC-Compta",
        pct: null,
        since: null,
      },
      {
        what: "Réception Hyper Backup",
        short: "Réception",
        where: "bureau_1.hbk",
        pct: 37,
        since: "2026-12-21T16:20:00Z",
      },
    ]);
  });

  test("rien en cours : une liste vide", () => {
    const calm = {
      ...nas,
      pools: [nas.pools[0]],
      tasks: [],
      activeBackup: null,
      vault: null,
    } as Nas;
    expect(inProgress(calm, "en")).toEqual([]);
  });
});
