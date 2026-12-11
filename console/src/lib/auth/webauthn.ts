import {
  createHash,
  createPublicKey,
  type KeyObject,
  timingSafeEqual,
  verify,
} from "node:crypto";

// Les clés d'accès (WebAuthn) du verrou de la console (conception du 2026-12-08) : Touch ID,
// Face ID, Windows Hello ou une clé de sécurité confirment une action engageante. Vérification
// écrite avec node:crypto, sans bibliothèque : ES256, EdDSA (Ed25519) et RS256, attestation
// « none ». À l'enregistrement, la clé publique est celle que donne le navigateur
// (`getPublicKey()`, SPKI) : la page est déjà ouverte par une session et confirmée par un geste.

/** Algorithmes COSE admis : ES256, EdDSA, RS256 (dans l'ordre de préférence). */
export const ALGORITHMS = [-7, -8, -257] as const;

const UP = 0x01; // la personne est présente (toucher)
const UV = 0x04; // la personne est vérifiée (empreinte, visage, code de l'appareil)
const AT = 0x40; // l'authentificateur joint une clé (enregistrement)

export type Passkey = {
  /** Identifiant de la clé, en base64url. */
  id: string;
  /** Clé publique SPKI, en base64url. */
  publicKey: string;
  alg: number;
  counter: number;
  /** Le nom sous lequel la console était ouverte à la création, et son origine exacte. */
  rpId: string;
  origin: string;
  name: string;
  created: string;
  lastUsed?: string;
};

/** Ce que la page envoie après `navigator.credentials.create()` (tout en base64url). */
export type RegistrationInput = {
  id: string;
  clientDataJSON: string;
  authenticatorData: string;
  publicKey: string;
  alg: number;
};

/** Ce que la page envoie après `navigator.credentials.get()` (tout en base64url). */
export type AssertionInput = {
  id: string;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
};

/** Ce que la console attend : le défi qu'elle a tiré, l'origine de la page et son nom. */
export type Expected = { challenge: string; origin: string; rpId: string };

export type Refusal =
  | "format"
  | "type"
  | "challenge"
  | "origin"
  | "rp"
  | "presence"
  | "verification"
  | "credential"
  | "algorithm"
  | "signature"
  | "counter";

type No = { ok: false; reason: Refusal };

export function b64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

function bytes(value: unknown): Buffer | null {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]*$/.test(value)) return null;
  return Buffer.from(value, "base64url");
}

function sha256(data: Uint8Array | string): Buffer {
  return createHash("sha256").update(data).digest();
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Le nom de la page, qui sert d'identifiant de site : jamais une adresse IP (la norme WebAuthn
 * le refuse), et HTTPS seulement, sauf localhost. Null quand une clé d'accès est impossible. */
export function rpIdFor(origin: string): string | null {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && host === "localhost")
  )
    return null;
  if (host.startsWith("[") || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return null;
  if (!/^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/.test(host)) return null;
  return host;
}

type ClientData = {
  type: string;
  challenge: string;
  origin: string;
  crossOrigin?: unknown;
};

function clientData(raw: Buffer): ClientData | null {
  try {
    const v = JSON.parse(raw.toString("utf8"));
    if (
      v &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      typeof v.type === "string" &&
      typeof v.challenge === "string" &&
      typeof v.origin === "string"
    )
      return v;
  } catch {}
  return null;
}

type AuthData = {
  rpIdHash: Buffer;
  flags: number;
  counter: number;
  credentialId?: Buffer;
};

function authData(raw: Buffer, attested: boolean): AuthData | null {
  if (raw.length < 37) return null;
  const flags = raw[32];
  const data: AuthData = {
    rpIdHash: raw.subarray(0, 32),
    flags,
    counter: raw.readUInt32BE(33),
  };
  if (!attested) return data;
  // Données de la clé jointe : AAGUID (16 octets), longueur de l'identifiant (2), identifiant.
  if (!(flags & AT) || raw.length < 55) return null;
  const length = raw.readUInt16BE(53);
  if (length < 1 || length > 1023 || raw.length < 55 + length) return null;
  data.credentialId = raw.subarray(55, 55 + length);
  return data;
}

/** Ce qui vaut pour les deux cérémonies : type, défi, origine, site, personne présente et
 * vérifiée. */
function common(
  client: ClientData,
  auth: AuthData,
  type: string,
  expected: Expected,
): No | null {
  if (client.type !== type) return { ok: false, reason: "type" };
  if (!same(client.challenge, expected.challenge))
    return { ok: false, reason: "challenge" };
  if (client.origin !== expected.origin || client.crossOrigin === true)
    return { ok: false, reason: "origin" };
  if (!auth.rpIdHash.equals(sha256(expected.rpId)))
    return { ok: false, reason: "rp" };
  if (!(auth.flags & UP)) return { ok: false, reason: "presence" };
  if (!(auth.flags & UV)) return { ok: false, reason: "verification" };
  return null;
}

function publicKey(spki: Buffer, alg: number): KeyObject | null {
  let key: KeyObject;
  try {
    key = createPublicKey({ key: spki, format: "der", type: "spki" });
  } catch {
    return null;
  }
  const details = key.asymmetricKeyDetails;
  if (
    alg === -7 &&
    key.asymmetricKeyType === "ec" &&
    details?.namedCurve === "prime256v1"
  )
    return key;
  if (alg === -8 && key.asymmetricKeyType === "ed25519") return key;
  if (
    alg === -257 &&
    key.asymmetricKeyType === "rsa" &&
    (details?.modulusLength ?? 0) >= 2048
  )
    return key;
  return null;
}

/** Une clé d'accès que la page vient de créer : rend ce qu'il faut en garder. */
export function verifyRegistration(
  input: RegistrationInput,
  expected: Expected,
): { ok: true; passkey: Omit<Passkey, "name" | "created" | "lastUsed"> } | No {
  const id = bytes(input?.id);
  const rawClient = bytes(input?.clientDataJSON);
  const rawAuth = bytes(input?.authenticatorData);
  const spki = bytes(input?.publicKey);
  if (!id || !rawClient || !rawAuth || !spki || typeof input.alg !== "number")
    return { ok: false, reason: "format" };
  const client = clientData(rawClient);
  const auth = authData(rawAuth, true);
  if (!client || !auth?.credentialId) return { ok: false, reason: "format" };
  const refused = common(client, auth, "webauthn.create", expected);
  if (refused) return refused;
  if (id.length === 0 || !id.equals(auth.credentialId))
    return { ok: false, reason: "credential" };
  if (
    !(ALGORITHMS as readonly number[]).includes(input.alg) ||
    !publicKey(spki, input.alg)
  )
    return { ok: false, reason: "algorithm" };
  return {
    ok: true,
    passkey: {
      id: b64url(id),
      publicKey: b64url(spki),
      alg: input.alg,
      counter: auth.counter,
      rpId: expected.rpId,
      origin: expected.origin,
    },
  };
}

/** Un geste fait avec une clé d'accès gardée : rend le nouveau compteur à garder. */
export function verifyAssertion(
  input: AssertionInput,
  key: Passkey,
  expected: Expected,
): { ok: true; counter: number } | No {
  const rawClient = bytes(input?.clientDataJSON);
  const rawAuth = bytes(input?.authenticatorData);
  const signature = bytes(input?.signature);
  if (typeof input?.id !== "string" || !rawClient || !rawAuth || !signature)
    return { ok: false, reason: "format" };
  const client = clientData(rawClient);
  const auth = authData(rawAuth, false);
  if (!client || !auth) return { ok: false, reason: "format" };
  if (expected.origin !== key.origin) return { ok: false, reason: "origin" };
  if (expected.rpId !== key.rpId) return { ok: false, reason: "rp" };
  const refused = common(client, auth, "webauthn.get", expected);
  if (refused) return refused;
  if (input.id !== key.id) return { ok: false, reason: "credential" };
  const spki = bytes(key.publicKey);
  const pub = spki ? publicKey(spki, key.alg) : null;
  if (!pub) return { ok: false, reason: "algorithm" };
  let valid = false;
  try {
    valid = verify(
      key.alg === -8 ? null : "sha256",
      Buffer.concat([rawAuth, sha256(rawClient)]),
      pub,
      signature,
    );
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: "signature" };
  // Un compteur qui ne monte pas trahit un authentificateur copié ; les clés synchronisées
  // (trousseau iCloud, Google) le laissent toujours à zéro.
  if ((auth.counter > 0 || key.counter > 0) && auth.counter <= key.counter)
    return { ok: false, reason: "counter" };
  return { ok: true, counter: auth.counter };
}
