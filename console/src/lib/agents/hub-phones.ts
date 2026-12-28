// Les téléphones du hub entier : un QR code, tous les NAS. Ce que rend `/v1/fleet/phones`, lu
// sans confiance. Fonctions pures.

import { type Locale, tr } from "@/i18n";
import { DEVICE_ID, mapOffer, type PairedPhone } from "./phones";

/** « Plus tard » sur l'invitation du parc, trente jours sur ce navigateur. */
export const PHONE_LATER = "fulmar-phone-later";

export interface HubPhone extends Omit<PairedPhone, "via"> {
  /** Les NAS qu'il lit. */
  nas: string[];
  /** Sonne-t-il quand un NAS alerte ? null : le relais ne l'a pas encore dit. */
  rings: boolean | null;
}

export interface HubPhones {
  /** Combien de NAS un QR code amène. */
  nas: number;
  /** L'échéance du code affiché, tant que personne ne l'a lu. */
  pairing: string | null;
  phones: HubPhone[];
}

export interface HubOffer {
  uri: string;
  modules: string[];
  expiresAt: string;
  nas: number;
  /** Le code connecte aussi le compte ; sinon, loin du hub, l'appli demandera le courriel. */
  account: boolean;
}

const CONTROL = /\p{Cc}/gu;
const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
const str = (v: unknown): string | null =>
  typeof v === "string" && v !== "" ? v : null;
const count = (v: unknown, least: number): number =>
  typeof v === "number" && Number.isInteger(v) && v >= least ? v : least;

/** Null : ce moteur ne parle pas aux téléphones, rien à montrer. */
export function mapHubPhones(data: unknown, lang: Locale): HubPhones | null {
  const d = rec(data);
  if (d.available !== true) return null;
  const unnamed = tr(lang, { en: "Phone", fr: "Téléphone" });
  const phones: HubPhone[] = [];
  for (const raw of Array.isArray(d.phones) ? d.phones : []) {
    const p = rec(raw);
    const id = str(p.id);
    const pairedAt = str(p.paired_at);
    if (!id || !DEVICE_ID.test(id) || !pairedAt) continue;
    phones.push({
      id,
      name:
        (str(p.name) ?? unnamed).replace(CONTROL, " ").slice(0, 64) || unnamed,
      pairedAt,
      lastReadAt: str(p.last_read_at),
      nas: Array.isArray(p.nas)
        ? p.nas.filter((n): n is string => typeof n === "string")
        : [],
      rings: typeof p.rings === "boolean" ? p.rings : null,
    });
  }
  return { nas: count(d.nas, 0), pairing: str(d.pairing), phones };
}

export function mapHubOffer(data: unknown): HubOffer | null {
  const offer = mapOffer(data);
  if (!offer) return null;
  const d = rec(data);
  return {
    uri: offer.uri,
    modules: offer.modules,
    expiresAt: offer.expiresAt,
    nas: count(d.nas, 1),
    account: d.account === true,
  };
}

/** Le code a servi : à un nouveau téléphone, qu'on nomme, ou à un téléphone déjà connu. */
export function settledBy(
  known: ReadonlySet<string>,
  view: HubPhones,
): { name: string | null } | null {
  const fresh = view.phones.find((p) => !known.has(p.id));
  if (fresh) return { name: fresh.name };
  return view.pairing === null ? { name: null } : null;
}

/** Ce que lit un téléphone, en quelques mots. */
export function readsLine(
  nas: readonly string[],
  total: number,
  names: ReadonlyMap<string, string>,
  lang: Locale,
): string {
  const [first] = nas;
  if (first === undefined) return tr(lang, { en: "no NAS", fr: "aucun NAS" });
  const name = nas.length === 1 ? names.get(first) : undefined;
  if (nas.length >= total)
    return name ?? tr(lang, { en: "all your NAS", fr: "tous vos NAS" });
  if (name) return tr(lang, { en: `${name} only`, fr: `${name} seulement` });
  return tr(lang, {
    en: `${nas.length} of ${total} NAS`,
    fr: `${nas.length} NAS sur ${total}`,
  });
}
