// « À faire » (conception 2026-12-21-console-un-endroit) : chaque ligne porte le bouton qui la
// règle. Quatre contrôles se règlent par un ordre signé ; quand Fulmar ne peut pas encore le
// faire sur ce NAS, le bouton dit ce qui manque et y mène, au lieu de disparaître ou de se griser.

import { nasSettingsHref, settingsHref } from "@/components/shell/nav";
import type { Texts } from "@/i18n";
import type { NasRights } from "@/lib/agents/actions-ready";
import type { OrderAct } from "@/lib/agents/orders";

export interface TodoAct {
  act: OrderAct;
  service?: "ssh" | "telnet";
  label: Texts;
}

/** Les deux gestes de la carte « SSH » d'un NAS (conception 2026-12-22-ouvrir-ssh). */
export const OPEN_SSH: TodoAct = {
  act: "access.open",
  label: { en: "Open SSH", fr: "Ouvrir SSH" },
};
export const CLOSE_SSH: TodoAct = {
  act: "access.close",
  service: "ssh",
  label: { en: "Close SSH", fr: "Fermer SSH" },
};

const ACTS: Record<string, TodoAct> = {
  "updates.dsm": {
    act: "dsm.update",
    label: { en: "Update DSM", fr: "Mettre à jour DSM" },
  },
  "updates.packages": {
    act: "packages.update",
    label: { en: "Update packages", fr: "Mettre à jour les paquets" },
  },
  "access.ssh": CLOSE_SSH,
  "access.telnet": {
    act: "access.close",
    service: "telnet",
    label: { en: "Close Telnet", fr: "Fermer Telnet" },
  },
};

/** L'ordre signé qui règle ce contrôle, s'il y en a un. */
export function todoAct(checkId: string | null): TodoAct | null {
  return (checkId && ACTS[checkId]) || null;
}

export type TodoButton =
  | { kind: "order"; act: TodoAct }
  | { kind: "link"; href: string; label: Texts }
  | null;

/** Le bouton d'une ligne : l'ordre, ou le lien vers ce qui manque. `rights` nul (pas de hub, NAS
 * fictif) ou contrôle sans action : pas de bouton, la ligne mène au contrôle. */
export function todoButton(
  checkId: string | null,
  rights: NasRights | null,
  nas: { id: string; name: string },
): TodoButton {
  // La tâche Fulmar d'une version précédente : remplacer son texte, une fois (réglages du NAS) ;
  // aucun abonnement n'y est nécessaire.
  if (checkId === "system.releveur" && rights)
    return {
      kind: "link",
      href: `${nasSettingsHref(nas.id)}#remplacer`,
      label: { en: "Replace the text…", fr: "Remplacer le texte…" },
    };
  const act = todoAct(checkId);
  return act && rights ? orderButton(act, rights, nas) : null;
}

/** Le bouton d'un ordre sur ce NAS : l'ordre, ou le lien vers ce qui manque pour l'envoyer. */
export function orderButton(
  act: TodoAct,
  rights: NasRights,
  nas: { id: string; name: string },
): Exclude<TodoButton, null> {
  if (rights.missing === "plan")
    return {
      kind: "link",
      href: settingsHref("actions"),
      label: { en: "Switch to Personal or Pro…", fr: "Passer à Perso ou Pro…" },
    };
  if (!rights.allow.includes(act.act))
    return {
      kind: "link",
      href: `${nasSettingsHref(nas.id)}#remplacer`,
      label: { en: `Allow on ${nas.name}…`, fr: `Autoriser sur ${nas.name}…` },
    };
  if (rights.missing === "key")
    return {
      kind: "link",
      href: `${settingsHref("security")}#cles`,
      label: {
        en: "Create a passkey that signs…",
        fr: "Créer une clé qui signe…",
      },
    };
  if (rights.missing === "place")
    return {
      kind: "link",
      href: settingsHref("actions"),
      label: { en: "Waiting for a place…", fr: "En attente d'une place…" },
    };
  return { kind: "order", act };
}

/** Tout mettre à jour d'un geste (ce que faisait la page Mises à jour) : par sorte, les NAS dont
 * la mise à jour peut partir maintenant, chacun une fois. */
export function todoBatches(
  rows: {
    checkId: string | null;
    nas: { id: string; name: string };
    rights: NasRights | null;
  }[],
): Record<"dsm.update" | "packages.update", string[]> {
  const out: Record<"dsm.update" | "packages.update", string[]> = {
    "dsm.update": [],
    "packages.update": [],
  };
  for (const row of rows) {
    const button = todoButton(row.checkId, row.rights, row.nas);
    if (button?.kind !== "order") continue;
    const act = button.act.act;
    if (act !== "dsm.update" && act !== "packages.update") continue;
    if (!out[act].includes(row.nas.id)) out[act].push(row.nas.id);
  }
  return out;
}
