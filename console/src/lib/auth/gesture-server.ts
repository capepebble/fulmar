import { headers } from "next/headers";
import { tr } from "@/i18n";
import type { Locale } from "@/i18n/locales";
import { authStore, loginAttempts, passwordMode } from ".";
import {
  Challenges,
  checkGesture,
  type GestureContext,
  type GestureResult,
  type Proof,
  SignInChallenges,
} from "./gesture";

// Le verrou de la console, côté serveur : le contexte d'un geste lu dans la requête (origine de
// la page, adresse du client) et le texte d'un refus. Jamais dans un fichier « use server » :
// ces fonctions ne doivent pas devenir des actions appelables par la page.

const shared = globalThis as unknown as {
  __consoleChallenges?: Challenges;
  __consoleSignIn?: SignInChallenges;
};

function challenges(): Challenges {
  shared.__consoleChallenges ??= new Challenges();
  return shared.__consoleChallenges;
}

function signInChallenges(): SignInChallenges {
  shared.__consoleSignIn ??= new SignInChallenges();
  return shared.__consoleSignIn;
}

export async function gestureContext(): Promise<GestureContext> {
  const h = await headers();
  return {
    store: authStore(),
    attempts: loginAttempts(),
    challenges: challenges(),
    signIn: signInChallenges(),
    origin: h.get("origin"),
    // L'adresse ajoutée par le dernier relais, comme pour la connexion.
    client: h.get("x-forwarded-for")?.split(",").at(-1)?.trim() || "local",
    enabled: passwordMode(),
    now: Date.now(),
  };
}

/** Le geste joint à une action engageante, vérifié pour ce but. */
export async function confirmGesture(
  proof: unknown,
  purpose: string,
): Promise<GestureResult> {
  return checkGesture(
    proof as Proof | undefined,
    purpose,
    await gestureContext(),
  );
}

export function refusal(
  result: Exclude<GestureResult, { ok: true }>,
  lang: Locale,
): string {
  if (result.reason === "blocked")
    return tr(lang, {
      en: "Too many attempts: wait a quarter of an hour before trying again, or restart the console.",
      fr: "Trop d'essais : attendez un quart d'heure avant de recommencer, ou redémarrez la console.",
    });
  if (result.reason === "passkey")
    return tr(lang, {
      en: "This console requires a passkey: confirm with Touch ID, Face ID or a security key, not the password.",
      fr: "Cette console exige une clé d'accès : confirmez par Touch ID, Face ID ou une clé de sécurité, pas par le mot de passe.",
    });
  if (result.reason === "wrong")
    return tr(lang, {
      en: "That did not confirm it. Try again.",
      fr: "Ce geste n'a pas confirmé l'action. Recommencez.",
    });
  return tr(lang, {
    en: "Confirm it's you first: Touch ID, Face ID, a security key, or the console's password.",
    fr: "Confirmez d'abord que c'est bien vous : Touch ID, Face ID, une clé de sécurité, ou le mot de passe de la console.",
  });
}
