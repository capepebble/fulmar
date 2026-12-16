import { b64url, type Passkey } from "./webauthn";

// Les clés d'accès qui peuvent signer un ordre (conception 2026-12-11-ecritures-ordre-signe,
// section 5) : ES256 (Mac, iPhone, clés de sécurité) et Ed25519, sur une console en HTTPS. Elles
// entrent dans la ligne K du texte collé, chacune avec l'origine où elle a été créée, quatre au
// plus. Un PC Windows Hello (RS256) ne peut pas signer d'ordre.

export const MAX_WRITER_KEYS = 4;

/** La clé brute : x et y (64 octets) pour ES256, 32 octets pour Ed25519 ; sinon null. */
export function rawKey(p: Passkey): Buffer | null {
  const spki = Buffer.from(p.publicKey, "base64url");
  if (p.alg === -7 && spki.length === 91 && spki[26] === 0x04)
    return spki.subarray(27);
  if (p.alg === -8 && spki.length === 44) return spki.subarray(12);
  return null;
}

function writerKey(p: Passkey): string | null {
  const raw = rawKey(p);
  if (!raw || !/^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/.test(p.origin)) return null;
  return `${p.alg === -7 ? "es256" : "ed25519"} ${p.origin} ${b64url(raw)}`;
}

/** Les clés du texte, les plus récentes d'abord, quatre au plus. */
export function writerKeys(passkeys: Passkey[]): string[] {
  return [...passkeys]
    .sort((a, b) => b.created.localeCompare(a.created))
    .map(writerKey)
    .filter((k): k is string => k !== null)
    .slice(0, MAX_WRITER_KEYS);
}

/** Les seize premiers caractères de la clé brute (96 bits : hors de portée d'une clé fabriquée
 * pour leur ressembler), ceux que montre la page « Vérifier un texte ». */
export function keyPrefix(p: Passkey): string | null {
  const raw = writerKey(p) ? rawKey(p) : null;
  return raw ? b64url(raw).slice(0, 16) : null;
}
