import { type Locale, type Texts, tr } from "@/i18n";

// Les états d'un volume et d'un groupe de stockage, en mots. DSM écrit « degrade », « crash »,
// « repairing »… : on cherche la racine du code, comme le font les contrôles du hub.

const WORDS: [root: string, words: Texts][] = [
  // DSM met le volume et son groupe en « attention » quand le volume se remplit.
  ["almost_full", { en: "volume almost full", fr: "volume presque plein" }],
  ["normal", { en: "normal", fr: "normal" }],
  ["degrade", { en: "degraded", fr: "dégradé" }],
  ["crash", { en: "crashed", fr: "en panne" }],
  ["attention", { en: "needs attention", fr: "à vérifier" }],
  ["warning", { en: "warning", fr: "à surveiller" }],
  ["repair", { en: "being repaired", fr: "en réparation" }],
  ["rebuild", { en: "being repaired", fr: "en réparation" }],
  ["expand", { en: "being expanded", fr: "en agrandissement" }],
  ["migrat", { en: "being converted", fr: "en conversion" }],
  [
    "scrub",
    { en: "data scrubbing in progress", fr: "nettoyage des données en cours" },
  ],
  ["read_only", { en: "read-only", fr: "en lecture seule" }],
  ["missing", { en: "missing disks", fr: "disques manquants" }],
];

/** L'état en mots ; un code inconnu reste tel que DSM l'écrit. */
export function storageStatus(status: string, lang: Locale): string {
  const found = WORDS.find(([root]) => status.includes(root));
  return found ? tr(lang, found[1]) : status;
}
