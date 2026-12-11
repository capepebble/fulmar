import { randomBytes, randomUUID } from "node:crypto";
import type { AuthStore } from "./store";
import type { LoginAttempts } from "./throttle";
import {
  ALGORITHMS,
  type AssertionInput,
  b64url,
  type RegistrationInput,
  rpIdFor,
  verifyAssertion,
  verifyRegistration,
} from "./webauthn";

// Le verrou de la console (conception du 2026-12-08) : chaque action engageante demande un
// geste, Touch ID, Face ID ou une clé de sécurité par une clé d'accès, ou à défaut le mot de
// passe de la console. Le défi d'une clé d'accès est lié à l'action et à sa cible, vaut deux
// minutes et ne sert qu'une fois.

/** Les actions que le verrou couvre, et leur cible. Rien d'autre ne reçoit de défi. */
const PURPOSE =
  /^(?:nas\.add|lock\.off|passkey\.add|nas\.remove:[A-Za-z0-9_.-]{1,64}|phone\.pair:[A-Za-z0-9_.-]{1,64}|phone\.forget:[A-Za-z0-9_.-]{1,64}:[A-Za-z0-9_.-]{1,128}|passkey\.remove:[A-Za-z0-9_-]{1,1400})$/;

/** Le défi qui sert à créer une clé : jamais celui d'un geste. */
const CREATE = "passkey.create";

const TTL_MS = 2 * 60_000;

export function validPurpose(purpose: unknown): purpose is string {
  return typeof purpose === "string" && PURPOSE.test(purpose);
}

type Pending = { challenge: string; purpose: string; expires: number };

/** Les défis ouverts, en mémoire du serveur : un redémarrage les oublie, sans gravité. */
export class Challenges {
  private readonly open = new Map<string, Pending>();

  issue(purpose: string, now: number): { id: string; challenge: string } {
    for (const [id, p] of this.open) if (p.expires <= now) this.open.delete(id);
    // Au plus mille défis ouverts : les plus anciens tombent.
    while (this.open.size >= 1000) {
      const oldest = this.open.keys().next().value;
      if (oldest === undefined) break;
      this.open.delete(oldest);
    }
    const id = randomUUID();
    const challenge = b64url(randomBytes(32));
    this.open.set(id, { challenge, purpose, expires: now + TTL_MS });
    return { id, challenge };
  }

  /** Le défi, retiré : il ne servira plus. Null s'il n'existe pas ou a expiré. */
  take(id: unknown, now: number): Pending | null {
    if (typeof id !== "string") return null;
    const p = this.open.get(id);
    this.open.delete(id);
    return p && p.expires > now ? p : null;
  }
}

export type GestureContext = {
  store: AuthStore;
  attempts: LoginAttempts;
  challenges: Challenges;
  /** L'origine de la page (en-tête Origin), qui donne le nom de la clé d'accès. */
  origin: string | null;
  /** L'adresse du client, pour les compteurs d'essais du mot de passe. */
  client: string;
  /** Faux hors de la console du projet (pas de compte, pas de verrou). */
  enabled: boolean;
  now: number;
};

export type GestureOptions =
  | { locked: false }
  | {
      locked: true;
      challengeId: string;
      challenge: string;
      /** Null : la page est ouverte par une adresse IP, seul le mot de passe vaut. */
      rpId: string | null;
      /** Les clés d'accès créées sous ce nom, à proposer au navigateur. */
      keys: string[];
    };

export type Proof =
  | { kind: "none" }
  | { kind: "password"; password: string }
  | { kind: "passkey"; challengeId: string; assertion: AssertionInput };

export type GestureResult =
  | { ok: true }
  | { ok: false; reason: "required" | "wrong" | "blocked" };

/** Toujours confirmé, verrou coupé ou non : une clé ajoutée sans geste par un intrus (témoin
 * volé, verrou coupé) confirmerait encore ses gestes une fois le verrou rallumé. */
const ALWAYS = new Set(["passkey.add"]);

function locked(ctx: GestureContext, purpose: string): boolean {
  return (
    ctx.enabled &&
    ctx.store.hasAccount() &&
    (ctx.store.lockEnabled() || ALWAYS.has(purpose))
  );
}

function keysFor(ctx: GestureContext, rpId: string | null): string[] {
  if (!rpId || !ctx.origin) return [];
  return ctx.store
    .passkeys()
    .filter((k) => k.rpId === rpId && k.origin === ctx.origin)
    .map((k) => k.id);
}

/** Ce que la page doit obtenir avant l'action : rien, ou un geste sur ce défi. */
export function gestureOptions(
  purpose: string,
  ctx: GestureContext,
): GestureOptions {
  if (!locked(ctx, purpose)) return { locked: false };
  const rpId = ctx.origin ? rpIdFor(ctx.origin) : null;
  const { id, challenge } = ctx.challenges.issue(purpose, ctx.now);
  return {
    locked: true,
    challengeId: id,
    challenge,
    rpId,
    keys: keysFor(ctx, rpId),
  };
}

/** Le geste joint à une action : vrai s'il la confirme, ou si le verrou est coupé. */
export async function checkGesture(
  proof: Proof | undefined,
  purpose: string,
  ctx: GestureContext,
): Promise<GestureResult> {
  if (!locked(ctx, purpose)) return { ok: true };
  if (!proof || typeof proof !== "object" || proof.kind === "none")
    return { ok: false, reason: "required" };
  if (proof.kind === "password") {
    const ticket = ctx.attempts.begin(ctx.client, ctx.now);
    if (ticket === null) return { ok: false, reason: "blocked" };
    if (
      typeof proof.password !== "string" ||
      !(await ctx.store.checkPassword(proof.password))
    ) {
      console.warn(
        `Verrou : mot de passe faux pour ${purpose}, depuis ${ctx.client}.`,
      );
      return { ok: false, reason: "wrong" };
    }
    ctx.attempts.success(ctx.client, ticket);
    return { ok: true };
  }
  if (proof.kind !== "passkey") return { ok: false, reason: "required" };
  const pending = ctx.challenges.take(proof.challengeId, ctx.now);
  const rpId = ctx.origin ? rpIdFor(ctx.origin) : null;
  const key = ctx.store.passkeys().find((k) => k.id === proof.assertion?.id);
  if (!pending || pending.purpose !== purpose || !rpId || !ctx.origin || !key)
    return { ok: false, reason: "wrong" };
  const result = verifyAssertion(proof.assertion, key, {
    challenge: pending.challenge,
    origin: ctx.origin,
    rpId,
  });
  if (!result.ok) {
    console.warn(
      `Verrou : clé d'accès refusée (${result.reason}) pour ${purpose}.`,
    );
    return { ok: false, reason: "wrong" };
  }
  ctx.store.usedPasskey(
    key.id,
    result.counter,
    new Date(ctx.now).toISOString(),
  );
  return { ok: true };
}

export type CreationOptions =
  | {
      ok: true;
      challengeId: string;
      challenge: string;
      rpId: string;
      /** Les clés déjà créées sous ce nom : le navigateur n'en refait pas une. */
      exclude: string[];
      algorithms: readonly number[];
    }
  | { ok: false; reason: "name" };

/** Le défi pour créer une clé d'accès, sous le nom de la page. À ouvrir après un geste. */
export function openCreation(ctx: GestureContext): CreationOptions {
  const rpId = ctx.origin ? rpIdFor(ctx.origin) : null;
  if (!rpId) return { ok: false, reason: "name" };
  const { id, challenge } = ctx.challenges.issue(CREATE, ctx.now);
  return {
    ok: true,
    challengeId: id,
    challenge,
    rpId,
    exclude: keysFor(ctx, rpId),
    algorithms: ALGORITHMS,
  };
}

/** Un nom lisible pour la clé : une ligne, 64 caractères au plus. */
function keyName(name: unknown): string {
  const clean =
    typeof name === "string"
      ? name
          .replace(/[\p{Cc}\p{Cf}]/gu, " ")
          .trim()
          .slice(0, 64)
          .trim()
      : "";
  return clean || "Passkey";
}

/** La clé que le navigateur vient de créer, gardée si elle répond au défi de création. */
export function finishCreation(
  challengeId: unknown,
  input: RegistrationInput,
  name: unknown,
  ctx: GestureContext,
): { ok: true } | { ok: false; reason: string } {
  const pending = ctx.challenges.take(challengeId, ctx.now);
  if (!pending || pending.purpose !== CREATE)
    return { ok: false, reason: "challenge" };
  const rpId = ctx.origin ? rpIdFor(ctx.origin) : null;
  if (!rpId || !ctx.origin) return { ok: false, reason: "name" };
  const result = verifyRegistration(input, {
    challenge: pending.challenge,
    origin: ctx.origin,
    rpId,
  });
  if (!result.ok) return result;
  ctx.store.addPasskey({
    ...result.passkey,
    name: keyName(name),
    created: new Date(ctx.now).toISOString(),
  });
  return { ok: true };
}
