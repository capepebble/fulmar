import { createHmac, randomBytes, randomUUID } from "node:crypto";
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
  /^(?:nas\.add|fleet\.update|lock\.off|signin\.strict|passkey\.add|nas\.remove:[A-Za-z0-9_.-]{1,64}|nas\.text:[A-Za-z0-9_.-]{1,64}|ai\.token:[A-Za-z0-9_.-]{1,64}|alerts\.(?:set|remove):(?:email|ntfy|webhook)|phones\.pair|phones\.forget:[0-9a-f]{32}|phone\.pair:[A-Za-z0-9_.-]{1,64}|phone\.forget:[A-Za-z0-9_.-]{1,64}:[A-Za-z0-9_.-]{1,128}|passkey\.remove:[A-Za-z0-9_-]{1,1400})$/;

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

/** Les défis de la connexion par clé d'accès. Ils se demandent sans session : gardés en mémoire
 * comme ceux des gestes, un flot de demandes chasserait celui du propriétaire pendant qu'il pose
 * son doigt. Ils se calculent donc (HMAC d'une clé née avec le serveur), et seul un défi qui a
 * ouvert une session est retenu, pour ne pas servir deux fois. */
export class SignInChallenges {
  private readonly key = randomBytes(32);
  private readonly used = new Map<string, number>();

  private challengeOf(id: string): string {
    return createHmac("sha256", this.key)
      .update(`fulmar-sign-in\n${id}`)
      .digest("base64url");
  }

  issue(now: number): { id: string; challenge: string } {
    const id = `${now + TTL_MS}.${b64url(randomBytes(16))}`;
    return { id, challenge: this.challengeOf(id) };
  }

  /** Le défi de cet identifiant, s'il est en cours (deux minutes au plus) et jamais servi. Un
   * identifiant inventé donne un défi que personne n'a signé : il n'ouvre rien. */
  check(id: unknown, now: number): string | null {
    if (typeof id !== "string" || !/^\d{1,16}\.[A-Za-z0-9_-]{22}$/.test(id))
      return null;
    const expires = Number(id.split(".")[0]);
    if (!(expires > now) || expires > now + TTL_MS || this.used.has(id))
      return null;
    return this.challengeOf(id);
  }

  /** Ce défi a ouvert une session : il ne servira plus. */
  spend(id: string, now: number): void {
    for (const [known, expires] of this.used)
      if (expires <= now) this.used.delete(known);
    this.used.set(id, Number(id.split(".")[0]));
  }
}

export type GestureContext = {
  store: AuthStore;
  attempts: LoginAttempts;
  challenges: Challenges;
  /** Les défis de la page de connexion, à part de ceux des gestes. */
  signIn: SignInChallenges;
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
  | { ok: false; reason: "required" | "wrong" | "blocked" | "passkey" };

/** Toujours confirmé, verrou coupé ou non : une clé ajoutée sans geste par un intrus (témoin
 * volé, verrou coupé) confirmerait encore ses gestes une fois le verrou rallumé. */
// De même le réglage de la connexion : verrou coupé, un intrus ne rouvre pas la porte du mot de
// passe.
const ALWAYS = new Set(["passkey.add", "signin.strict"]);

function locked(ctx: GestureContext, purpose: string): boolean {
  return (
    ctx.enabled &&
    ctx.store.hasAccount() &&
    // Une clé d'accès exigée pour se connecter : chaque action engageante en demande une,
    // que le verrou ait été coupé ou non.
    (ctx.store.lockEnabled() ||
      ALWAYS.has(purpose) ||
      !passwordSignInAllowed(ctx.store))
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
    // Clé d'accès exigée pour se connecter : le mot de passe ne confirme plus rien non plus,
    // sinon il suffirait, avec un témoin volé, à couper l'exigence ou à s'ajouter une clé.
    if (!passwordSignInAllowed(ctx.store))
      return { ok: false, reason: "passkey" };
    const ticket = ctx.attempts.begin(ctx.client, ctx.now);
    if (ticket === null) return { ok: false, reason: "blocked" };
    if (
      typeof proof.password !== "string" ||
      !(await ctx.store.checkPassword(proof.password))
    ) {
      console.warn(`Lock: wrong password for ${purpose}, from ${ctx.client}.`);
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
    console.warn(`Lock: passkey refused (${result.reason}) for ${purpose}.`);
    return { ok: false, reason: "wrong" };
  }
  ctx.store.usedPasskey(
    key.id,
    result.counter,
    new Date(ctx.now).toISOString(),
  );
  return { ok: true };
}

// Se connecter par une clé d'accès (revue du 2026-12-16). Une console jointe par un vrai nom finit
// souvent derrière un proxy, parfois sur Internet : le mot de passe seul y est exposé aux essais,
// et ses compteurs, tous appareils confondus, laissent un tiers en fermer la porte un quart
// d'heure à volonté. Une clé d'accès ne se devine pas et ne se rejoue pas : elle n'a pas de
// compteur d'essais, et reste donc ouverte à son propriétaire quand le mot de passe est bloqué.

export type SignInOptions =
  | { available: false }
  | {
      available: true;
      challengeId: string;
      challenge: string;
      rpId: string;
      /** Les clés d'accès créées sous ce nom : des identifiants, rien de secret. */
      keys: string[];
    };

/** Ce que la page de connexion propose : rien, ou un défi pour les clés créées sous ce nom. */
export function signInOptions(ctx: GestureContext): SignInOptions {
  if (!ctx.enabled || !ctx.store.hasAccount()) return { available: false };
  const rpId = ctx.origin ? rpIdFor(ctx.origin) : null;
  const keys = keysFor(ctx, rpId);
  if (!rpId || !keys.length) return { available: false };
  const { id, challenge } = ctx.signIn.issue(ctx.now);
  return { available: true, challengeId: id, challenge, rpId, keys };
}

/** Vrai si cette clé d'accès, créée sous ce nom, a signé ce défi de connexion : la personne
 * vérifiée (Touch ID, Face ID, code de la clé), le défi jamais servi. */
export function checkSignIn(
  proof: Proof | undefined,
  ctx: GestureContext,
): boolean {
  if (!ctx.enabled || !ctx.store.hasAccount()) return false;
  if (!proof || typeof proof !== "object" || proof.kind !== "passkey")
    return false;
  const challenge = ctx.signIn.check(proof.challengeId, ctx.now);
  const rpId = ctx.origin ? rpIdFor(ctx.origin) : null;
  if (!challenge || !rpId || !ctx.origin) return false;
  const key = ctx.store
    .passkeys()
    .find(
      (k) =>
        k.id === proof.assertion?.id &&
        k.rpId === rpId &&
        k.origin === ctx.origin,
    );
  if (!key) return false;
  const result = verifyAssertion(proof.assertion, key, {
    challenge,
    origin: ctx.origin,
    rpId,
  });
  if (!result.ok) {
    console.warn(`Sign-in: passkey refused (${result.reason}).`);
    return false;
  }
  ctx.signIn.spend(proof.challengeId, ctx.now);
  ctx.store.usedPasskey(
    key.id,
    result.counter,
    new Date(ctx.now).toISOString(),
  );
  return true;
}

/** Le mot de passe ouvre-t-il la console ? Non quand une clé d'accès est exigée et qu'il en
 * reste une : sans plus aucune clé, il revient, pour que personne ne reste dehors. */
export function passwordSignInAllowed(store: AuthStore): boolean {
  return !(store.passkeyRequired() && store.passkeys().length > 0);
}

/** Cette clé d'accès peut-elle être retirée ? Pas la dernière tant qu'une clé est exigée pour se
 * connecter : la retirer rouvrirait la porte du mot de passe sans passer par le réglage. */
export function canRemovePasskey(store: AuthStore, id: string): boolean {
  const keys = store.passkeys();
  return !(store.passkeyRequired() && keys.length === 1 && keys[0].id === id);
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
