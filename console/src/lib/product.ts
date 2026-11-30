// Le nom du produit, écrit une seule fois, pour pouvoir en changer sans rien casser. Partout ailleurs, cette constante ; le logo, un dessin, change avec la marque.
import { version } from "../../package.json";

export const PRODUCT_NAME = "Fulmar";

/** Version de la console, celle de son package.json (même numéro que l'agent et l'étiquette). */
export const PRODUCT_VERSION = version;

/** Le code source de cette version : l'AGPL demande de l'offrir à qui se sert de la console
 * (articles 5 d et 13). */
export const SOURCE_URL = `https://github.com/capepebble/fulmar/tree/v${version}`;

/** Le pied du bilan du mois (challenge « adhésion d'abord » du 2026-11-29) : « Fait avec Fulmar »,
 * vers le site, avec le repère de provenance `rapport` : chaque bilan envoyé à un associé, un
 * client ou un parent fait connaître le moteur. Jamais dans le rapport du module Pro, qui portera
 * le logo de l'infogérant. */
export const MADE_WITH_URL = "https://fulmar.watch/?source=rapport";
