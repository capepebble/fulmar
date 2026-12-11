"use server";

import { revalidatePath } from "next/cache";
import {
  type AddReleveurResult,
  type DepositState,
  plainLabel,
  validDeposit,
} from "@/lib/agents/releveur";
import { addReleveur, releveurState } from "@/lib/agents/setup";
import { confirmGesture, refusal } from "@/lib/auth/gesture-server";
import { requireSession } from "@/lib/auth/guard";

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
  if (!name || !plainLabel(name) || !plainLabel(place))
    return {
      ok: false,
      error: {
        en: "Give the NAS a name of 64 characters at most.",
        fr: "Donnez au NAS un nom de 64 caractères au plus.",
      },
    };
  if (!validDeposit(deposit))
    return {
      ok: false,
      error: {
        en: "Write the deposit address as name:port or IP:port, for example nas.local:3420.",
        fr: "Écrivez l'adresse de dépôt sous la forme nom:port ou IP:port, par exemple nas.local:3420.",
      },
    };
  // Le texte porte un jeton qui relie un NAS au hub : geste exigé (verrou de la console).
  const gesture = await confirmGesture(proof, "nas.add");
  if (!gesture.ok)
    return {
      ok: false,
      error: { en: refusal(gesture, "en"), fr: refusal(gesture, "fr") },
    };
  const result = await addReleveur({ name, place, deposit });
  // Le NAS entre au parc tout de suite (injoignable jusqu'à son premier relevé).
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

export async function releveurStateAction(
  id: string,
): Promise<DepositState | null> {
  await requireSession();
  if (typeof id !== "string" || !/^[0-9a-f]{8}$/.test(id)) return null;
  return releveurState(id);
}
