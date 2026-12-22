// Les mots des droits (retour d'essai du 2026-12-17 : « je ne comprends pas si j'ai l'option Pro et si
// je peux écrire »). Un mot pour l'abonnement du hub, un mot pour ce que Fulmar peut sur chaque
// NAS, et ce qui manque pour écrire : les mêmes dans la barre latérale, en haut de chaque NAS,
// dans ses réglages, dans Réglages › Actions et sur Mises à jour.

import type { Texts } from "@/i18n";
import type { ActionsReadiness, NasRights, Tier } from "./actions-ready";

export const TIER_LABEL: Record<Tier, Texts> = {
  free: { en: "Free", fr: "Gratuit" },
  perso: { en: "Perso", fr: "Perso" },
  pro: { en: "Pro", fr: "Pro" },
};

export const MODE_LABEL: Record<NasRights["mode"], Texts> = {
  read: { en: "Read only", fr: "Lecture seule" },
  write: { en: "Read and write", fr: "Lecture et écriture" },
  held: { en: "Write on hold", fr: "Écriture en attente" },
};

/** Ce qui manque pour écrire sur un NAS, en une phrase courte. */
export const MISSING_TEXT: Record<NonNullable<NasRights["missing"]>, Texts> = {
  plan: {
    en: "Writing comes with Personal or Pro. Reading stays free.",
    fr: "L'écriture vient avec Perso ou Pro. La lecture reste gratuite.",
  },
  key: {
    en: "Its text allows actions, but no passkey on this hub can sign an order yet.",
    fr: "Son texte permet des actions, mais aucune clé d'accès de ce hub ne peut encore signer un ordre.",
  },
  text: {
    en: "Its text allows no action. Allowing one means pasting a new text in its DSM, once.",
    fr: "Son texte ne permet aucune action. En permettre une, c'est coller un nouveau texte dans son DSM, une fois.",
  },
  place: {
    en: "It waits for a place in the plan: a NAS you remove frees its place after fourteen days.",
    fr: "Il attend une place dans l'abonnement : un NAS retiré libère la sienne au bout de quatorze jours.",
  },
};

/** L'état du hub en une ligne, sous le nom de l'abonnement. */
export function hubLine(
  r: Pick<ActionsReadiness, "tier" | "writable" | "nas" | "left">,
): Texts {
  if (r.tier === "free")
    return {
      en: "Read only on every NAS",
      fr: "Lecture seule sur tous vos NAS",
    };
  if (r.writable > 0)
    return {
      en: `Write on ${r.writable} of ${r.nas.length} NAS`,
      fr: `Écriture sur ${r.writable} NAS sur ${r.nas.length}`,
    };
  return {
    en: `Read only for now: ${r.left} ${r.left === 1 ? "step" : "steps"} left`,
    fr: `Lecture seule pour l'instant : encore ${r.left} étape${r.left > 1 ? "s" : ""}`,
  };
}
