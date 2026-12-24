// Ce que dit la console quand aucune clé d'accès n'a répondu (retour d'essai du 2026-12-21 : dans
// le navigateur intégré d'une app, la connexion échouait sans un mot). Une clé enregistrée dans
// Safari, Chrome ou le trousseau iCloud ne répond que dans ce navigateur.

import { type Locale, type Texts, tr } from "@/i18n";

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

/** Le navigateur ne peut pas signer sur cette page : pourquoi, et quoi faire. */
export const NOT_HERE: Texts = {
  en: "A passkey only works when the console is opened by its name, over HTTPS, with a certificate this device trusts. By IP address, or after a certificate warning, the browser refuses it. The installation guide shows how (HTTPS).",
  fr: "Une clé d'accès ne marche que si la console est ouverte par son nom, en HTTPS, avec un certificat que cet appareil reconnaît. Par une adresse IP, ou après un avertissement de certificat, le navigateur la refuse. Le guide d'installation dit comment faire (HTTPS).",
};

/** Le bouton qui signe, dans les mots de l'appareil : Touch ID n'existe pas sur un PC. */
export function signLabel(
  platform: string,
  touchPoints: number,
  lang: Locale,
): string {
  const mac = /^Mac/i.test(platform) && touchPoints <= 1;
  return mac
    ? tr(lang, { en: "Sign with Touch ID", fr: "Signer avec Touch ID" })
    : tr(lang, {
        en: "Sign with your passkey",
        fr: "Signer avec la clé d'accès",
      });
}
