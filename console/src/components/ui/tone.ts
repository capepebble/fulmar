import type { NasState } from "@/lib/fleet/state";
import type { Status } from "@/lib/fleet/types";

/** Teinte d'un état : rouge, ambre, vert, gris. Jamais seule : toujours doublée d'un mot. */
export type Tone = "crit" | "warn" | "ok" | "off";

// Hors ligne est gris, pas rouge : un NAS qu'on ne lit pas n'est pas un NAS en échec, et les
// deux ne doivent pas se confondre d'un coup d'œil (2026-12-16). Sa pastille est un
// anneau (`Dot`), et il reste compté dans « À traiter ».
export const STATE_TONE: Record<NasState | Status, Tone> = {
  offline: "off",
  failed: "crit",
  denied: "warn",
  agent_down: "warn",
  warning: "warn",
  // Pas encore relié : il attend un geste, il n'est pas en panne.
  unlinked: "off",
  unknown: "off",
  // Premier relevé en route : gris, comme ce qu'on ne sait pas encore ; jamais une alarme.
  pending: "off",
  ok: "ok",
};
