// Un NAS qui ne répond plus le dit d'abord (revue du 2026-12-21) : depuis quand, son dernier
// relevé, et quoi vérifier, du plus courant au plus rare. Avant, des tirets et une température
// montrée comme actuelle.

import { type Locale, tr } from "@/i18n";
import { formatDateTime, since } from "@/lib/agents/time";
import { formatSince } from "./present";
import type { Nas } from "./types";

export interface Silence {
  title: string;
  /** Le dernier relevé, ou `null` : la console ne l'a jamais lu, elle ne l'invente pas. */
  last: string | null;
  steps: string[];
}

export function silence(
  nas: Nas,
  now: Date,
  tz: string,
  lang: Locale,
): Silence | null {
  if (nas.agent.kind !== "down") return null;
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const at = nas.agent.lastReadAt;
  const from = at ? formatSince({ label: "depuis", at }, now, tz, lang) : null;
  return {
    title: from
      ? t(
          `${nas.name} has not answered ${from}`,
          `${nas.name} ne répond plus ${from}`,
        )
      : t(`${nas.name} does not answer`, `${nas.name} ne répond pas`),
    last: at
      ? t(
          `Last reading ${formatDateTime(at, now, tz, lang)}, ${since(at, now, lang)}.`,
          `Dernier relevé ${formatDateTime(at, now, tz, lang)}, ${since(at, now, lang)}.`,
        )
      : null,
    steps: [
      t(
        "See whether the NAS is on: its power light is lit and steady.",
        "Regardez si le NAS est allumé : son voyant d'alimentation est fixe.",
      ),
      t(
        "Open DSM from a browser. If it does not answer either, it is the NAS or its network: router, cable, VPN.",
        "Ouvrez DSM dans un navigateur. S'il ne répond pas non plus, c'est le NAS ou son réseau : box, câble, VPN.",
      ),
      t(
        "If DSM answers, open Control Panel › Task Scheduler, select the “Fulmar” task, then Run.",
        "Si DSM répond, ouvrez Panneau de configuration › Planificateur de tâches, sélectionnez la tâche « Fulmar », puis Exécuter.",
      ),
    ],
  };
}
