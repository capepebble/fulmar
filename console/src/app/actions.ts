"use server";

import { revalidatePath } from "next/cache";
import { tr } from "@/i18n";
import { isLocale } from "@/i18n/locales";
import { loadAgents } from "@/lib/agents/config";
import type { PhonesView } from "@/lib/agents/phones";
import {
  openPairing,
  type PairResult,
  readPhones,
  revokePhone,
} from "@/lib/agents/phones-read";
import { forgetReads } from "@/lib/agents/read";
import { removeFromFleet } from "@/lib/agents/setup";
import { validPurpose } from "@/lib/auth/gesture";
import { confirmGesture, refusal } from "@/lib/auth/gesture-server";
import { requireSession } from "@/lib/auth/guard";
import { listNasIds } from "@/lib/fleet";
import {
  cleanFolderName,
  FOLDER_ID,
  FOLDER_KINDS,
  type FolderKind,
} from "@/lib/fleet/folders";
import { memory } from "@/lib/store/memory";

// Toute action passe par le contrôle d'accès de src/proxy.ts, comme les pages, et vérifie en plus
// la session dans la console du projet (requireSession : une action se joint par son identifiant
// depuis n'importe quelle page, /connexion comprise). Les identifiants reçus sont revérifiés ici.

/** « Relire » : oublie les lectures des agents gardées en mémoire (historiques compris) ;
 * la page les relit. */
export async function reread(): Promise<void> {
  await requireSession();
  forgetReads();
}

/** Ouvre un code d'appairage de 10 minutes sur l'agent du NAS (devices.pair). Un téléphone
 * appairé lit ensuite tous les relevés du NAS : geste exigé (verrou de la console). */
export async function pairPhone(
  nasId: string,
  locale?: string,
  proof?: unknown,
): Promise<PairResult> {
  await requireSession();
  const lang = isLocale(locale) ? locale : "en";
  if (typeof nasId !== "string" || !validPurpose(`phone.pair:${nasId}`))
    return {
      ok: false,
      reason: tr(lang, { en: "Unknown NAS.", fr: "NAS inconnu." }),
    };
  const gesture = await confirmGesture(proof, `phone.pair:${nasId}`);
  if (!gesture.ok) return { ok: false, reason: refusal(gesture, lang) };
  return openPairing(nasId, lang);
}

/** Les téléphones du NAS, relus pendant qu'un QR code est affiché. */
export async function phonesOf(
  nasId: string,
  locale?: string,
): Promise<PhonesView> {
  await requireSession();
  const lang = isLocale(locale) ? locale : "en";
  if (typeof nasId !== "string")
    return {
      kind: "down",
      reason: tr(lang, { en: "Unknown NAS.", fr: "NAS inconnu." }),
    };
  return readPhones(nasId, true, lang);
}

/** Retire un téléphone appairé (devices.revoke) : ses alertes s'arrêtent, geste exigé. */
export async function forgetPhone(
  nasId: string,
  deviceId: string,
  locale?: string,
  proof?: unknown,
): Promise<{ ok: boolean; reason?: string }> {
  await requireSession();
  const lang = isLocale(locale) ? locale : "en";
  const purpose = `phone.forget:${nasId}:${deviceId}`;
  if (
    typeof nasId !== "string" ||
    typeof deviceId !== "string" ||
    !validPurpose(purpose)
  )
    return {
      ok: false,
      reason: tr(lang, { en: "Invalid request.", fr: "Requête invalide." }),
    };
  const gesture = await confirmGesture(proof, purpose);
  if (!gesture.ok) return { ok: false, reason: refusal(gesture, lang) };
  return revokePhone(nasId, deviceId, lang);
}

/** Suivre ou ne plus suivre un contrôle, sur un NAS ou sur tout le parc (« * ») : une
 * préférence de la console, jamais une action sur le NAS. */
export async function setFollow(
  scope: string,
  checkId: string,
  follow: boolean,
  locale?: string,
): Promise<{ ok: boolean; reason?: string }> {
  await requireSession();
  const lang = isLocale(locale) ? locale : "en";
  if (
    typeof scope !== "string" ||
    typeof checkId !== "string" ||
    typeof follow !== "boolean" ||
    !/^[a-z_]+\.[a-z_]+$/.test(checkId) ||
    (scope !== "*" && !listNasIds().includes(scope))
  )
    return {
      ok: false,
      reason: tr(lang, { en: "Invalid request.", fr: "Requête invalide." }),
    };
  if (!memory().persistent)
    return {
      ok: false,
      reason: tr(lang, {
        en: "The console has no memory (NAS_CONSOLE_MEMORY_FILE): the choice cannot be kept.",
        fr: "La console n'a pas de mémoire (NAS_CONSOLE_MEMORY_FILE) : le choix ne peut pas être retenu.",
      }),
    };
  memory().setFollow(scope, checkId, follow);
  revalidatePath("/", "layout");
  return { ok: true };
}

/** Retire du parc un NAS ajouté au hub : l'agent l'arrête et efface ses identifiants, son
 * historique et ses téléphones ; la console oublie sa mémoire. Jamais le NAS du hub. Le NAS
 * cesse d'être surveillé : geste exigé (verrou de la console). */
export async function removeNas(
  nasId: string,
  locale?: string,
  proof?: unknown,
): Promise<{ ok: boolean; reason?: string }> {
  await requireSession();
  const lang = isLocale(locale) ? locale : "en";
  const member =
    typeof nasId === "string"
      ? loadAgents().find((a) => a.id === nasId && a.member)
      : undefined;
  if (!member)
    return {
      ok: false,
      reason: tr(lang, {
        en: "This NAS was not added to this hub.",
        fr: "Ce NAS n'a pas été ajouté à ce hub.",
      }),
    };
  const gesture = await confirmGesture(proof, `nas.remove:${member.id}`);
  if (!gesture.ok) return { ok: false, reason: refusal(gesture, lang) };
  const result = await removeFromFleet(member.id);
  if (!result.ok) return { ok: false, reason: result.error[lang] };
  memory().forget(member.id);
  forgetReads();
  revalidatePath("/", "layout");
  return { ok: true };
}

// Les groupes de NAS (conception 2026-11-26-groupes-protections-parc, section 1) : gardés dans
// la mémoire de la console ; chaque identifiant et chaque nom reçus sont revérifiés ici.

type GroupResult = { ok: boolean; reason?: string };

/** Après `requireSession()` : la langue, et le refus d'une console sans mémoire. */
function groupGuard(locale?: string) {
  const lang = isLocale(locale) ? locale : "en";
  if (!memory().persistent)
    return {
      lang,
      refused: {
        ok: false,
        reason: tr(lang, {
          en: "The console has no memory (NAS_CONSOLE_MEMORY_FILE): groups cannot be kept.",
          fr: "La console n'a pas de mémoire (NAS_CONSOLE_MEMORY_FILE) : les groupes ne peuvent pas être gardés.",
        }),
      } as GroupResult,
    };
  return { lang, refused: null };
}

function invalid(lang: "en" | "fr"): GroupResult {
  return {
    ok: false,
    reason: tr(lang, { en: "Invalid request.", fr: "Requête invalide." }),
  };
}

function isKind(kind: unknown): kind is FolderKind {
  return FOLDER_KINDS.includes(kind as FolderKind);
}

function knownFolder(id: unknown): id is string {
  return (
    typeof id === "string" &&
    FOLDER_ID.test(id) &&
    memory()
      .folders()
      .some((f) => f.id === id)
  );
}

function groupsChanged(): GroupResult {
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function createGroup(
  name: string,
  kind: string,
  locale?: string,
): Promise<GroupResult> {
  await requireSession();
  const { lang, refused } = groupGuard(locale);
  if (refused) return refused;
  const clean = cleanFolderName(name);
  if (!clean || !isKind(kind))
    return {
      ok: false,
      reason: tr(lang, {
        en: "A group name has 1 to 40 characters.",
        fr: "Un nom de groupe a de 1 à 40 caractères.",
      }),
    };
  if (memory().folders().length >= 200) return invalid(lang);
  memory().createFolder(clean, kind);
  return groupsChanged();
}

export async function updateGroup(
  id: string,
  change: { name?: string; kind?: string },
  locale?: string,
): Promise<GroupResult> {
  await requireSession();
  const { lang, refused } = groupGuard(locale);
  if (refused) return refused;
  if (!knownFolder(id) || typeof change !== "object" || change === null)
    return invalid(lang);
  const name =
    change.name === undefined ? undefined : cleanFolderName(change.name);
  if (name === null) return invalid(lang);
  if (change.kind !== undefined && !isKind(change.kind)) return invalid(lang);
  memory().updateFolder(id, {
    name,
    kind: change.kind as FolderKind | undefined,
  });
  return groupsChanged();
}

export async function moveGroup(
  id: string,
  step: number,
  locale?: string,
): Promise<GroupResult> {
  await requireSession();
  const { lang, refused } = groupGuard(locale);
  if (refused) return refused;
  if (!knownFolder(id) || (step !== -1 && step !== 1)) return invalid(lang);
  memory().moveFolder(id, step);
  return groupsChanged();
}

export async function deleteGroup(
  id: string,
  locale?: string,
): Promise<GroupResult> {
  await requireSession();
  const { lang, refused } = groupGuard(locale);
  if (refused) return refused;
  if (!knownFolder(id)) return invalid(lang);
  memory().deleteFolder(id);
  return groupsChanged();
}

export async function assignGroup(
  nasId: string,
  folderId: string | null,
  locale?: string,
): Promise<GroupResult> {
  await requireSession();
  const { lang, refused } = groupGuard(locale);
  if (refused) return refused;
  if (typeof nasId !== "string" || !listNasIds().includes(nasId))
    return invalid(lang);
  if (folderId !== null && !knownFolder(folderId)) return invalid(lang);
  memory().setNasFolder(nasId, folderId);
  return groupsChanged();
}
