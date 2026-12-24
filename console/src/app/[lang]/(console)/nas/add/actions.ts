"use server";

import { revalidatePath } from "next/cache";
import type { Texts } from "@/i18n";
import { rememberDeposit } from "@/lib/agents/deposit-memory";
import {
  type AddReleveurResult,
  allowFrom,
  type DepositState,
  NO_WRITER_KEY,
  plainLabel,
  validDeposit,
} from "@/lib/agents/releveur";
import {
  addReleveur,
  askAgain,
  releveurState,
  saveVolumeLimits,
} from "@/lib/agents/setup";
import { authStore, consoleDataDir } from "@/lib/auth";
import { confirmGesture, refusal } from "@/lib/auth/gesture-server";
import { requireSession } from "@/lib/auth/guard";
import { writerKeys } from "@/lib/auth/writer-keys";
import type { VolumeLimit, VolumeLimits } from "@/lib/fleet/volume-limits";

// Ajouter un NAS au hub : un nom, un lieu, l'adresse de dépôt ; le hub rend le texte à coller
// dans DSM. Aucun compte ni mot de passe ne passe par ici (bloc 1 du 2026-12-08).

function text(form: FormData, key: string): string {
  return String(form.get(key) ?? "").trim();
}

export async function addReleveurAction(
  form: FormData,
  proof?: unknown,
): Promise<AddReleveurResult> {
  await requireSession();
  const name = text(form, "name");
  const place = text(form, "place");
  const deposit = text(form, "deposit");
  // Par le relais (Perso, Pro) : aucune adresse ; le hub ouvre une boîte au relais.
  const relay = form.get("relay") === "1";
  if (!name || !plainLabel(name) || !plainLabel(place))
    return {
      ok: false,
      error: {
        en: "Give the NAS a name of 64 characters at most.",
        fr: "Donnez au NAS un nom de 64 caractères au plus.",
      },
    };
  if (!relay && !validDeposit(deposit))
    return {
      ok: false,
      error: {
        en: "Write the deposit address as name:port or IP:port, for example nas.local:3420.",
        fr: "Écrivez l'adresse de dépôt sous la forme nom:port ou IP:port, par exemple nas.local:3420.",
      },
    };
  // Les actions cochées, et alors les clés d'accès qui pourront signer les ordres (ligne K).
  const allow = allowFrom(form);
  if (allow === null)
    return {
      ok: false,
      error: { en: "Unknown action.", fr: "Action inconnue." },
    };
  const folders = form.get("folders") === "1";
  const keys = allow.length ? writerKeys(authStore().passkeys()) : [];
  if (allow.length && !keys.length) return { ok: false, error: NO_WRITER_KEY };
  // Le texte porte un jeton qui relie un NAS au hub : geste exigé (verrou de la console).
  const gesture = await confirmGesture(proof, "nas.add");
  if (!gesture.ok)
    return {
      ok: false,
      error: { en: refusal(gesture, "en"), fr: refusal(gesture, "fr") },
    };
  const result = await addReleveur(
    relay
      ? { name, place, relay: true, allow, keys, folders }
      : { name, place, deposit, allow, keys, folders },
  );
  // Le NAS entre au parc tout de suite (injoignable jusqu'à son premier relevé).
  if (result.ok) {
    // L'adresse du hub, retenue : proposée au NAS suivant et à chaque remplacement de texte.
    if (!relay) rememberDeposit(consoleDataDir(), result.id, deposit);
    revalidatePath("/", "layout");
  }
  return result;
}

/** « Revérifier maintenant » (2026-12-21) : une lecture de plus demandée au NAS, jamais une
 * action sur lui. */
export async function recheckAction(
  id: string,
): Promise<{ ok: true } | { ok: false; error: Texts }> {
  await requireSession();
  if (typeof id !== "string" || !/^[0-9a-f]{8}$/.test(id))
    return {
      ok: false,
      error: { en: "Invalid request.", fr: "Requête invalide." },
    };
  return askAgain(id);
}

/** Les seuils propres aux volumes d'un NAS (2026-12-21) : un réglage du hub, jamais une
 * écriture sur le NAS. */
export async function volumeLimitsAction(
  id: string,
  volumes: Record<string, VolumeLimit>,
): Promise<{ ok: true; limits: VolumeLimits } | { ok: false; error: Texts }> {
  await requireSession();
  const valid =
    typeof id === "string" &&
    /^[0-9a-f]{8}$/.test(id) &&
    volumes !== null &&
    typeof volumes === "object" &&
    Object.entries(volumes).every(
      ([path, v]) =>
        /^\/volume[A-Za-z0-9_]{1,32}$/.test(path) &&
        [v?.warning_free_gb, v?.failure_free_gb].every(
          (n) => n === null || (Number.isInteger(n) && n > 0),
        ),
    );
  if (!valid)
    return {
      ok: false,
      error: { en: "Invalid request.", fr: "Requête invalide." },
    };
  const saved = await saveVolumeLimits(id, volumes);
  if (saved.ok) revalidatePath("/", "layout");
  return saved;
}

export async function releveurStateAction(
  id: string,
): Promise<DepositState | null> {
  await requireSession();
  if (typeof id !== "string" || !/^[0-9a-f]{8}$/.test(id)) return null;
  return releveurState(id);
}
