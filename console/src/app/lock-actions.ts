"use server";

import { revalidatePath } from "next/cache";
import { tr } from "@/i18n";
import { isLocale, type Locale } from "@/i18n/locales";
import { authStore } from "@/lib/auth";
import {
  type CreationOptions,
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
  const gesture = await confirmGesture(proof, purpose);
  if (!gesture.ok) return { ok: false, reason: refusal(gesture, l) };
  authStore().removePasskey(id);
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
  if (!enabled) {
    const gesture = await confirmGesture(proof, "lock.off");
    if (!gesture.ok) return { ok: false, reason: refusal(gesture, l) };
  }
  authStore().setLock(enabled);
  console.log(`Verrou de la console ${enabled ? "rallumé" : "coupé"}.`);
  revalidatePath("/", "layout");
  return { ok: true };
}
