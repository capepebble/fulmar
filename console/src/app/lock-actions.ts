"use server";

import { revalidatePath } from "next/cache";
import { tr } from "@/i18n";
import { isLocale, type Locale } from "@/i18n/locales";
import { isHub } from "@/lib/agents/config";
import { revokeKey } from "@/lib/agents/setup";
import { authStore } from "@/lib/auth";
import {
  type CreationOptions,
  canRemovePasskey,
  finishCreation,
  type GestureOptions,
  gestureOptions,
  openCreation,
  validPurpose,
} from "@/lib/auth/gesture";
import {
  confirmGesture,
  gestureContext,
  refusal,
} from "@/lib/auth/gesture-server";
import { requireSession } from "@/lib/auth/guard";
import type { RegistrationInput } from "@/lib/auth/webauthn";
import { rawKey } from "@/lib/auth/writer-keys";

// Le verrou de la console (conception du 2026-12-08) : le défi d'un geste, les clés d'accès de
// la page « Votre accès », et le réglage du verrou. Chaque action revérifie la session.

type Done = { ok: true } | { ok: false; reason: string };

function locale(value: unknown): Locale {
  return isLocale(value) ? value : "en";
}

/** Ce que la page doit obtenir avant une action engageante : rien, ou un geste sur ce défi. */
export async function gestureFor(
  purpose: string,
): Promise<GestureOptions | null> {
  await requireSession();
  if (!validPurpose(purpose)) return null;
  return gestureOptions(purpose, await gestureContext());
}

/** Ajouter une clé d'accès : un geste d'abord (verrou actif), puis le défi de création. */
export async function beginPasskey(
  proof: unknown,
  lang?: string,
): Promise<CreationOptions | { ok: false; reason: string }> {
  await requireSession();
  const l = locale(lang);
  const gesture = await confirmGesture(proof, "passkey.add");
  if (!gesture.ok) return { ok: false, reason: refusal(gesture, l) };
  const options = openCreation(await gestureContext());
  if (options.ok) return options;
  return {
    ok: false,
    reason: tr(l, {
      en: "A passkey needs the console opened by its name, with a certificate your device trusts: DSM's reverse proxy gives both (installation guide, HTTPS section). Opened by an IP address, only the console's password confirms.",
      fr: "Une clé d'accès demande la console ouverte par son nom, avec un certificat que l'appareil approuve : le proxy inversé de DSM donne les deux (mode d'emploi, section HTTPS). Ouverte par une adresse IP, seul le mot de passe de la console confirme.",
    }),
  };
}

export async function finishPasskey(
  challengeId: string,
  input: RegistrationInput,
  name: string,
  lang?: string,
): Promise<Done> {
  await requireSession();
  const result = finishCreation(
    challengeId,
    input,
    name,
    await gestureContext(),
  );
  if (!result.ok)
    return {
      ok: false,
      reason: tr(locale(lang), {
        en: "This passkey was not kept: start again.",
        fr: "Cette clé d'accès n'a pas été gardée : recommencez.",
      }),
    };
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function removePasskey(
  id: string,
  proof: unknown,
  lang?: string,
): Promise<Done> {
  await requireSession();
  const l = locale(lang);
  const purpose = `passkey.remove:${id}`;
  if (typeof id !== "string" || !validPurpose(purpose))
    return {
      ok: false,
      reason: tr(l, { en: "Invalid request.", fr: "Requête invalide." }),
    };
  const store = authStore();
  if (!canRemovePasskey(store, id))
    return {
      ok: false,
      reason: tr(l, {
        en: "This is the last passkey, and a passkey is required to sign in: turn that requirement off first (Signing in, below).",
        fr: "C'est la dernière clé d'accès, et une clé est exigée pour se connecter : coupez d'abord cette exigence (La connexion, plus bas).",
      }),
    };
  const gesture = await confirmGesture(proof, purpose);
  if (!gesture.ok) return { ok: false, reason: refusal(gesture, l) };
  const gone = store.passkeys().find((k) => k.id === id);
  // Une clé qui pouvait signer des ordres : le hub la refuse aussitôt et annule ses ordres en
  // attente ; les NAS ne la refusent qu'une fois leur texte recollé (conception, section 4). Le
  // hub d'abord : s'il ne répond pas, la clé reste, pour ne jamais paraître retirée sans l'être
  // (revue de sécurité du 2026-12-12).
  const raw = gone ? rawKey(gone) : null;
  if (raw && isHub() && !(await revokeKey(raw.toString("base64url"))))
    return {
      ok: false,
      reason: tr(l, {
        en: "The hub did not take the removal: the key stays. Try again once the hub answers.",
        fr: "Le hub n'a pas pris le retrait : la clé reste. Réessayez quand le hub répond.",
      }),
    };
  // Revérifié au moment de retirer, d'un seul tenant : un autre retrait a pu passer entre-temps.
  if (store.removePasskeyUnlessLast(id) === "last")
    return {
      ok: false,
      reason: tr(l, {
        en: "This is now the last passkey, and a passkey is required to sign in: it stays.",
        fr: "C'est maintenant la dernière clé d'accès, et une clé est exigée pour se connecter : elle reste.",
      }),
    };
  revalidatePath("/", "layout");
  return { ok: true };
}

/** Rallumer le verrou ne demande rien ; le couper demande un geste. */
export async function setLock(
  enabled: boolean,
  proof: unknown,
  lang?: string,
): Promise<Done> {
  await requireSession();
  const l = locale(lang);
  if (typeof enabled !== "boolean")
    return {
      ok: false,
      reason: tr(l, { en: "Invalid request.", fr: "Requête invalide." }),
    };
  if (!enabled && authStore().passkeyRequired())
    return {
      ok: false,
      reason: tr(l, {
        en: "A passkey is required to sign in: the lock stays on.",
        fr: "Une clé d'accès est exigée pour se connecter : le verrou reste actif.",
      }),
    };
  if (!enabled) {
    const gesture = await confirmGesture(proof, "lock.off");
    if (!gesture.ok) return { ok: false, reason: refusal(gesture, l) };
  }
  authStore().setLock(enabled);
  console.log(`Verrou de la console ${enabled ? "rallumé" : "coupé"}.`);
  revalidatePath("/", "layout");
  return { ok: true };
}

/** « Exiger une clé d'accès pour se connecter » (revue du 2026-12-16). L'allumer demande un geste
 * fait avec une clé d'accès, sous le nom de cette page : la preuve qu'elle ouvre bien la console
 * avant que le mot de passe ne suffise plus. Le couper aussi : tant qu'elle est exigée, le mot de
 * passe ne confirme aucun geste (`checkGesture`), sinon un témoin volé et le mot de passe
 * suffiraient à la couper. Toutes les clés perdues : le compte se refait depuis la machine. */
export async function setPasskeyRequired(
  required: boolean,
  proof: unknown,
  lang?: string,
): Promise<Done> {
  await requireSession();
  const l = locale(lang);
  if (typeof required !== "boolean")
    return {
      ok: false,
      reason: tr(l, { en: "Invalid request.", fr: "Requête invalide." }),
    };
  if (required && (proof as { kind?: unknown } | null)?.kind !== "passkey")
    return {
      ok: false,
      reason: tr(l, {
        en: "Confirm with the passkey itself (Touch ID, Face ID, a security key), not the password: it proves the passkey opens this console.",
        fr: "Confirmez avec la clé d'accès elle-même (Touch ID, Face ID, clé de sécurité), pas avec le mot de passe : c'est la preuve qu'elle ouvre bien cette console.",
      }),
    };
  const gesture = await confirmGesture(proof, "signin.strict");
  if (!gesture.ok) return { ok: false, reason: refusal(gesture, l) };
  const store = authStore();
  store.setPasskeyRequired(required);
  // Exigée : toutes les sessions tombent, celle-ci comprise. Une session ouverte avant par le
  // mot de passe (peut-être par un autre) ne survit pas, et l'on revient par la clé.
  if (required) {
    store.setLock(true);
    store.rotateSessionKey();
  }
  console.log(
    `Connexion : clé d'accès ${required ? "exigée" : "plus exigée"}.`,
  );
  revalidatePath("/", "layout");
  return { ok: true };
}
