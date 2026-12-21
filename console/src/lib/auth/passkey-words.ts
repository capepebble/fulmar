// Ce que dit la console quand aucune clé d'accès n'a répondu (retour d'essai du 2026-12-21 : dans
// le navigateur intégré d'une app, la connexion échouait sans un mot). Une clé enregistrée dans
// Safari, Chrome ou le trousseau iCloud ne répond que dans ce navigateur.

import type { Texts } from "@/i18n";

const WHY: Texts = {
  en: "A passkey saved in Safari, Chrome or your iCloud Keychain only answers in that browser: an app's built-in browser cannot reach it.",
  fr: "Une clé d'accès enregistrée dans Safari, Chrome ou le trousseau iCloud ne répond que dans ce navigateur : le navigateur intégré d'une app n'y a pas accès.",
};

/** À la connexion. */
export const NO_PASSKEY_ANSWER: Texts = {
  en: `No passkey answered. ${WHY.en} Open this page in your browser, or use the password if this console allows it.`,
  fr: `Aucune clé d'accès n'a répondu. ${WHY.fr} Ouvrez cette page dans votre navigateur, ou servez-vous du mot de passe si cette console le permet.`,
};

/** À la signature d'un ordre. */
export const NO_SIGNATURE: Texts = {
  en: `Nothing was signed: cancelled, or no passkey answered. ${WHY.en}`,
  fr: `Rien n'a été signé : annulé, ou aucune clé d'accès n'a répondu. ${WHY.fr}`,
};
