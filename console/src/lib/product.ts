// Le nom du produit, écrit une seule fois, pour pouvoir en changer sans rien casser. Partout ailleurs, cette constante ; le logo, un dessin, change avec la marque.
import { version } from "../../package.json";

export const PRODUCT_NAME = "Fulmar";

/** Version de la console, celle de son package.json (même numéro que l'agent et l'étiquette). */
export const PRODUCT_VERSION = version;

/** Le code source de cette version : l'AGPL demande de l'offrir à qui se sert de la console
 * (articles 5 d et 13). */
export const SOURCE_URL = `https://github.com/capepebble/fulmar/tree/v${version}`;
