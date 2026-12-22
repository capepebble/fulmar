// Les éléments en cause, tels que le hub les donne, dits en mots : DSM écrit un résultat ou une
// règle par son code (« failed_checking », « ruleDB.Terminal.SSH.sshPortCheck »). Traduits à
// l'affichage seulement : le hub garde ses codes, dont dépendent les pauses en cours.

import { type Locale, type Texts, tr } from "@/i18n";

// Derniers résultats de Hyper Backup, tels que DSM les code.
export const LAST_RESULT: Record<string, Texts> = {
  failed: { en: "backup failed", fr: "échec de la sauvegarde" },
  failed_checking: {
    en: "check before backup failed (destination missing, full or write-protected)",
    fr: "échec de la vérification avant sauvegarde (destination absente, pleine ou protégée en écriture)",
  },
  partial: { en: "partial backup", fr: "sauvegarde partielle" },
  canceled: { en: "backup canceled", fr: "sauvegarde annulée" },
  cancelled: { en: "backup canceled", fr: "sauvegarde annulée" },
  suspended: { en: "backup suspended", fr: "sauvegarde suspendue" },
};

/** Règles du Conseiller de sécurité, reconnues à leur identifiant. */
const ADVISOR_RULE: [RegExp, Texts][] = [
  [
    /sshPortCheck/i,
    { en: "Default SSH port (22)", fr: "Port SSH par défaut (22)" },
  ],
  [
    /enable_notification/i,
    {
      en: "DSM update notifications",
      fr: "Notifications de mise à jour de DSM",
    },
  ],
  [/telnet/i, { en: "Telnet open", fr: "Telnet ouvert" }],
  [/firewall/i, { en: "Firewall", fr: "Pare-feu" }],
  [/autoblock/i, { en: "Auto block", fr: "Blocage automatique" }],
  [/admin/i, { en: "Administrator account", fr: "Compte administrateur" }],
];

export function ruleTitle(id: string, lang: Locale): string {
  for (const [re, label] of ADVISOR_RULE) if (re.test(id)) return label[lang];
  return id.split(".").pop() ?? id;
}

/** « Essai en échec : échec de la vérification avant sauvegarde… », « Port SSH par défaut (22) »,
 * ou l'élément tel quel quand il n'y a pas de code à traduire. */
export function readableItem(item: string, lang: Locale): string {
  if (/^ruleDB\./.test(item))
    return ruleTitle(item.replace(/\s*\([^)]*\)$/, ""), lang);
  const code = item.match(/^(.*?)\s?: ([a-z_]+)$/);
  const words = code ? LAST_RESULT[code[2]] : undefined;
  return code && words
    ? tr(lang, {
        en: `${code[1]}: ${words.en}`,
        fr: `${code[1]} : ${words.fr}`,
      })
    : item;
}
