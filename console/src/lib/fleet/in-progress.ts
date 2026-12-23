import { type Locale, tr } from "@/i18n";
import type { Nas } from "./types";

/** Une chose en cours sur un NAS : ni bonne ni mauvaise, juste en train de se faire. */
export interface Activity {
  what: string;
  /** En deux mots, pour une ligne du parc. */
  short: string;
  where: string;
  /** Avancement de 0 à 100, quand DSM le donne. */
  pct: number | null;
  /** Début, quand on le connaît (ISO, UTC). */
  since: string | null;
  /** Qui l'a lancé, quand on le sait : le calendrier de DSM, pas une panne (2026-12-23). */
  by?: string;
  /** Fin prévue, quand elle est connue d'avance (ISO, UTC). */
  until?: string;
}

/** Ce qui tourne en ce moment (retour d'essai du 2026-12-21 : « est-ce qu'on est capable
 * d'afficher ce qu'il y a en live ? ») : travail de DSM sur un groupe de stockage, puis
 * sauvegardes Hyper Backup et Active Backup en cours. Lu au dernier relevé complet. */
export function inProgress(nas: Nas, lang: Locale): Activity[] {
  const pools = nas.pools.flatMap((p) =>
    p.activity
      ? [
          {
            what: p.activity.label,
            short: p.activity.short,
            where: p.name,
            pct: p.activity.pct,
            since: null,
            ...(p.activity.scheduled
              ? {
                  by: tr(lang, {
                    en: "started by DSM's own schedule",
                    fr: "lancé par le calendrier de DSM",
                  }),
                }
              : {}),
          },
        ]
      : [],
  );
  const hyper = nas.tasks
    .filter((t) => t.running)
    .map((t) => ({
      what: tr(lang, {
        en: "Hyper Backup backup",
        fr: "Sauvegarde Hyper Backup",
      }),
      short: "Hyper Backup",
      where: t.name,
      pct: null,
      since: t.lastRunAt,
    }));
  const abb = (nas.activeBackup?.devices ?? [])
    .filter((d) => d.running)
    .map((d) => ({
      what: tr(lang, {
        en: "Active Backup backup",
        fr: "Sauvegarde Active Backup",
      }),
      short: "Active Backup",
      where: d.name,
      pct: null,
      since: null,
    }));
  const vault = (nas.vault?.targets ?? [])
    .filter((v) => v.running)
    .map((v) => ({
      what: tr(lang, {
        en: "Receiving a Hyper Backup",
        fr: "Réception Hyper Backup",
      }),
      short: tr(lang, { en: "Receiving", fr: "Réception" }),
      where: v.name,
      pct: v.pct,
      since: v.startedAt,
    }));
  // SSH ouvert pour un temps (2026-12-22) : on le voit sans le chercher.
  const open = tr(lang, { en: "SSH open", fr: "SSH ouvert" });
  const ssh =
    nas.ssh?.open && nas.ssh.closesAt
      ? [
          {
            what: open,
            short: open,
            where: `Port ${nas.ssh.port ?? "?"}`,
            pct: null,
            since: null,
            until: nas.ssh.closesAt,
          },
        ]
      : [];
  return [...pools, ...hyper, ...abb, ...vault, ...ssh];
}
