// Les onglets d'un NAS (conception 2026-12-21-console-un-endroit, puis retour d'essai du même
// jour : les constantes d'abord, comme Beszel, puis ce qu'il y a à faire ; de vrais onglets, pas
// une page de sections à ancres, trop longue) : un onglet par sujet, chacun à son adresse, les
// constantes à celle du NAS ; seulement ceux qui ont quelque chose à dire pour ce NAS.

import { nasHref } from "@/components/shell/nav";
import { hasHyperBackup } from "./applies";
import type { Nas } from "./types";

export type NasSection =
  | "vitals"
  | "todo"
  | "storage"
  | "backups"
  | "security"
  | "system"
  | "activity"
  | "checks";

export function nasSections(nas: Nas): NasSection[] {
  // Sans agent, seul ce qu'on sait sans lui (comme les onglets d'avant).
  if (nas.agent.kind === "none") return ["vitals", "todo", "storage", "system"];
  // Muet, et rien de gardé de lui : ses autres onglets seraient vides, ils reviennent avec lui.
  if (nas.agent.kind === "down" && !nas.disks.length && !nas.volumes.length)
    return ["vitals", "todo"];
  return [
    "vitals",
    "todo",
    "storage",
    ...(hasHyperBackup(nas) ? (["backups"] as const) : []),
    "security",
    "system",
    "activity",
    "checks",
  ];
}

/** L'adresse d'un onglet : les constantes à celle du NAS, les autres à la leur. */
export function sectionHref(id: string, section: NasSection): string {
  return nasHref(id, section === "vitals" ? "" : section);
}
