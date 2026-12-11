import type { AssertionInput, RegistrationInput } from "./webauthn";

// Les clés d'accès côté page : `navigator.credentials`, et la traduction en base64url de ce que
// le navigateur rend, pour les actions serveur. Aucune bibliothèque.

export function toB64url(buffer: ArrayBuffer): string {
  let text = "";
  for (const byte of new Uint8Array(buffer)) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromB64url(value: string): Uint8Array<ArrayBuffer> {
  const base = value.replace(/-/g, "+").replace(/_/g, "/");
  const text = atob(base + "=".repeat((4 - (base.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(text.length));
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out;
}

/** Le navigateur sait faire une clé d'accès sur cette page (contexte sûr, API présente). */
export function passkeysPossible(): boolean {
  return (
    typeof window !== "undefined" &&
    window.isSecureContext &&
    typeof window.PublicKeyCredential === "function"
  );
}

/** Touch ID, Face ID ou une clé de sécurité, sur ce défi : null si la personne renonce ou si
 * le navigateur refuse. */
export async function passkeyGesture(options: {
  challenge: string;
  rpId: string | null;
  keys: string[];
}): Promise<AssertionInput | null> {
  if (!passkeysPossible() || !options.rpId || !options.keys.length) return null;
  try {
    const credential = (await navigator.credentials.get({
      publicKey: {
        challenge: fromB64url(options.challenge),
        rpId: options.rpId,
        allowCredentials: options.keys.map((id) => ({
          type: "public-key" as const,
          id: fromB64url(id),
        })),
        userVerification: "required",
        timeout: 60_000,
      },
    })) as PublicKeyCredential | null;
    const response = credential?.response as
      | AuthenticatorAssertionResponse
      | undefined;
    if (!credential || !response?.signature) return null;
    return {
      id: toB64url(credential.rawId),
      clientDataJSON: toB64url(response.clientDataJSON),
      authenticatorData: toB64url(response.authenticatorData),
      signature: toB64url(response.signature),
    };
  } catch {
    return null;
  }
}

export type Creation =
  | { ok: true; input: RegistrationInput }
  | { ok: false; error: "cancelled" | "exists" | "refused" | "unsupported" };

/** Crée une clé d'accès pour cette console, sous le nom de la page. */
export async function createPasskey(options: {
  challenge: string;
  rpId: string;
  exclude: string[];
  algorithms: readonly number[];
}): Promise<Creation> {
  if (!passkeysPossible()) return { ok: false, error: "unsupported" };
  try {
    const credential = (await navigator.credentials.create({
      publicKey: {
        challenge: fromB64url(options.challenge),
        rp: { id: options.rpId, name: "Fulmar" },
        // Un seul compte par console : la même identité remplace, sur un appareil, la clé
        // d'une précédente installation sous ce nom.
        user: {
          id: new TextEncoder().encode("fulmar-console"),
          name: "Fulmar",
          displayName: "Fulmar",
        },
        pubKeyCredParams: options.algorithms.map((alg) => ({
          type: "public-key" as const,
          alg,
        })),
        excludeCredentials: options.exclude.map((id) => ({
          type: "public-key" as const,
          id: fromB64url(id),
        })),
        authenticatorSelection: {
          residentKey: "preferred",
          userVerification: "required",
        },
        attestation: "none",
        timeout: 60_000,
      },
    })) as PublicKeyCredential | null;
    const response = credential?.response as
      | AuthenticatorAttestationResponse
      | undefined;
    const publicKey = response?.getPublicKey?.();
    if (!credential || !response || !publicKey)
      return { ok: false, error: "unsupported" };
    return {
      ok: true,
      input: {
        id: toB64url(credential.rawId),
        clientDataJSON: toB64url(response.clientDataJSON),
        authenticatorData: toB64url(response.getAuthenticatorData()),
        publicKey: toB64url(publicKey),
        alg: response.getPublicKeyAlgorithm(),
      },
    };
  } catch (error) {
    const name = error instanceof DOMException ? error.name : "";
    if (name === "InvalidStateError") return { ok: false, error: "exists" };
    if (name === "NotAllowedError" || name === "AbortError")
      return { ok: false, error: "cancelled" };
    return { ok: false, error: "refused" };
  }
}
