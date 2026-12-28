"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { type Texts, tr } from "@/i18n";
import { isLocale, type Locale } from "@/i18n/locales";
import {
  type AlertChannel,
  alertProblem,
  isAlertChannel,
} from "@/lib/agents/alerts";
import { loadAgents } from "@/lib/agents/config";
import { forgetDeposit, rememberDeposit } from "@/lib/agents/deposit-memory";
import type { HubOffer, HubPhones } from "@/lib/agents/hub-phones";
import type { LicenceState } from "@/lib/agents/licence";
import {
  OPEN_MINUTES,
  type OpenMinutes,
  type OrderAct,
  type OrderRow,
  type Prepared,
  type Submitted,
  settled,
} from "@/lib/agents/orders";
import type { PhonesView } from "@/lib/agents/phones";
import {
  openPairing,
  type PairResult,
  readPhones,
  revokePhone,
} from "@/lib/agents/phones-read";
import { dropReads, forgetReads } from "@/lib/agents/read";
import {
  type AddReleveurResult,
  allowFrom,
  NO_WRITER_KEY,
  RIGHT_ORDER,
  type Right,
  validDeposit,
  WRITE_ACTS,
} from "@/lib/agents/releveur";
import {
  type AiToken,
  type AlertsWritten,
  approveProgramUpdate,
  claimLicence,
  createAiToken,
  forgetLicence,
  listAiTokens,
  openHubPairing,
  ordersOf,
  type ProgramPrepared,
  prepareOrder,
  prepareProgramUpdate,
  readHubPhones,
  removeAlertChannel,
  removeFromFleet,
  removeHubPhone,
  replaceText,
  revokeAiToken,
  saveAlertChannel,
  saveAlertLanguage,
  startLicence,
  submitOrder,
  testAlertChannel,
} from "@/lib/agents/setup";
import { authStore, consoleDataDir } from "@/lib/auth";
import { validPurpose } from "@/lib/auth/gesture";
import { confirmGesture, refusal } from "@/lib/auth/gesture-server";
import { requireSession } from "@/lib/auth/guard";
import type { AssertionInput } from "@/lib/auth/webauthn";
import { rawKey, writerKeys } from "@/lib/auth/writer-keys";
import { getFleet, listNasIds } from "@/lib/fleet";
import {
  ignoreCheck,
  postponeCheck,
  resumeCheck,
  setItemAside,
} from "@/lib/fleet/aside";
import {
  cleanFolderName,
  FOLDER_ID,
  FOLDER_KINDS,
  type FolderKind,
} from "@/lib/fleet/folders";
import { untilFrom } from "@/lib/fleet/snooze";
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

/** Les téléphones du hub entier, relus quand la fenêtre « Téléphone » est ouverte. */
export async function hubPhones(locale?: string): Promise<HubPhones | null> {
  await requireSession();
  return readHubPhones(isLocale(locale) ? locale : "en");
}

/** Un QR code pour tous les NAS du hub : qui le lit les verra tous, geste exigé. */
export async function pairHubPhone(
  locale?: string,
  proof?: unknown,
): Promise<{ ok: true; offer: HubOffer } | { ok: false; reason: string }> {
  await requireSession();
  const lang = isLocale(locale) ? locale : "en";
  const gesture = await confirmGesture(proof, "phones.pair");
  if (!gesture.ok) return { ok: false, reason: refusal(gesture, lang) };
  const result = await openHubPairing();
  return result.ok ? result : { ok: false, reason: result.error[lang] };
}

/** Retire un téléphone de tous les NAS du hub : geste exigé. */
export async function forgetHubPhone(
  id: string,
  locale?: string,
  proof?: unknown,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  await requireSession();
  const lang = isLocale(locale) ? locale : "en";
  const purpose = `phones.forget:${id}`;
  if (typeof id !== "string" || !validPurpose(purpose))
    return {
      ok: false,
      reason: tr(lang, { en: "Invalid request.", fr: "Requête invalide." }),
    };
  const gesture = await confirmGesture(proof, purpose);
  if (!gesture.ok) return { ok: false, reason: refusal(gesture, lang) };
  const result = await removeHubPhone(id);
  return result.ok ? result : { ok: false, reason: result.error[lang] };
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

/** « Plus tard » (2026-12-21) : met en pause un contrôle d'un NAS jusqu'à l'échéance choisie,
 * pour la situation lue maintenant (relue ici, jamais prise du navigateur). Un réglage du hub,
 * que les téléphones et les alertes suivent, jamais une action sur le NAS. */
export async function snoozeCheck(
  nasId: string,
  checkId: string,
  choice: string,
  note: string,
  locale?: string,
): Promise<{ ok: boolean; reason?: string }> {
  await requireSession();
  const lang = isLocale(locale) ? locale : "en";
  const invalid = {
    ok: false,
    reason: tr(lang, { en: "Invalid request.", fr: "Requête invalide." }),
  };
  if (
    typeof nasId !== "string" ||
    typeof checkId !== "string" ||
    typeof choice !== "string" ||
    typeof note !== "string" ||
    !/^[a-z_]+\.[a-z_]+$/.test(checkId) ||
    !listNasIds().includes(nasId)
  )
    return invalid;
  const until = untilFrom(choice, new Date());
  if (!until)
    return {
      ok: false,
      reason: tr(lang, {
        en: "Choose a date after today, within a year.",
        fr: "Choisissez une date après aujourd'hui, dans l'année.",
      }),
    };
  const nas = (await getFleet(lang)).find((n) => n.id === nasId);
  const check = nas?.checks.find((c) => c.id === checkId);
  if (!check || (check.status !== "failed" && check.status !== "warning"))
    return {
      ok: false,
      reason: tr(lang, {
        en: "Nothing to postpone: this check is no longer failed or to watch.",
        fr: "Rien à mettre en pause : ce contrôle n'est plus en échec ni à surveiller.",
      }),
    };
  const kept = await postponeCheck(nasId, check, until, note);
  if (!kept.ok) return { ok: false, reason: kept.reason[lang] };
  revalidatePath("/", "layout");
  return { ok: true };
}

/** Lève une pause : la ligne revient dans « À faire ». */
export async function wakeCheck(
  nasId: string,
  checkId: string,
  locale?: string,
): Promise<{ ok: boolean; reason?: string }> {
  await requireSession();
  if (
    typeof nasId !== "string" ||
    typeof checkId !== "string" ||
    !/^[a-z_]+\.[a-z_]+$/.test(checkId)
  )
    return { ok: false };
  const kept = await resumeCheck(nasId, checkId);
  revalidatePath("/", "layout");
  if (kept.ok) return { ok: true };
  return { ok: false, reason: kept.reason[isLocale(locale) ? locale : "en"] };
}

/** « Ignorer », « Plus tard » ou « Suivre de nouveau » pour un seul disque, depuis Stockage
 * (2026-12-23). `choice` : « ignored », « follow », ou l'échéance d'une pause. */
export async function setDiskAside(
  nasId: string,
  name: string,
  choice: string,
  note: string,
  locale?: string,
): Promise<{ ok: boolean; reason?: string }> {
  await requireSession();
  const lang = isLocale(locale) ? locale : "en";
  if (
    typeof nasId !== "string" ||
    typeof name !== "string" ||
    typeof choice !== "string" ||
    typeof note !== "string" ||
    !name.trim() ||
    name.length > 200 ||
    !listNasIds().includes(nasId)
  )
    return {
      ok: false,
      reason: tr(lang, { en: "Invalid request.", fr: "Requête invalide." }),
    };
  const kind =
    choice === "ignored" || choice === "follow" ? choice : ("later" as const);
  const until = kind === "later" ? untilFrom(choice, new Date()) : null;
  if (kind === "later" && !until)
    return {
      ok: false,
      reason: tr(lang, {
        en: "Choose a date after today, within a year.",
        fr: "Choisissez une date après aujourd'hui, dans l'année.",
      }),
    };
  const kept = await setItemAside(
    nasId,
    "storage.disk_wear",
    name,
    kind,
    until,
    note,
  );
  if (!kept.ok) return { ok: false, reason: kept.reason[lang] };
  revalidatePath("/", "layout");
  return { ok: true };
}

/** Suivre ou ne plus suivre un contrôle, sur un NAS ou sur tout le parc (« * ») : un réglage du
 * hub, jamais une action sur le NAS. */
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
  const kept = await ignoreCheck(scope, checkId, !follow);
  if (!kept.ok) return { ok: false, reason: kept.reason[lang] };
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
  forgetDeposit(consoleDataDir(), member.id);
  forgetReads();
  revalidatePath("/", "layout");
  return { ok: true };
}

/** « Brancher une IA » (2026-12-21) : les jetons d'un NAS du hub, pour une IA ou un outil. */
export async function aiTokensAction(nasId: string): Promise<AiToken[] | null> {
  await requireSession();
  const member =
    typeof nasId === "string"
      ? loadAgents().find((a) => a.id === nasId && a.member)
      : undefined;
  return member ? listAiTokens(member.id) : null;
}

/** Un jeton en lecture pour ce NAS, montré une fois : il ouvre ses données à qui le tient, d'où
 * le geste (verrou de la console). */
export async function createAiTokenAction(
  nasId: string,
  label: string,
  locale?: string,
  proof?: unknown,
): Promise<
  { ok: true; token: string; expiresAt: string } | { ok: false; reason: string }
> {
  await requireSession();
  const lang = isLocale(locale) ? locale : "en";
  const member =
    typeof nasId === "string"
      ? loadAgents().find((a) => a.id === nasId && a.member)
      : undefined;
  const name = typeof label === "string" ? label.trim() : "";
  if (
    !member ||
    !name ||
    name.length > 64 ||
    [...name].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)
  )
    return {
      ok: false,
      reason: tr(lang, { en: "Invalid request.", fr: "Requête invalide." }),
    };
  const gesture = await confirmGesture(proof, `ai.token:${member.id}`);
  if (!gesture.ok) return { ok: false, reason: refusal(gesture, lang) };
  const made = await createAiToken(member.id, name);
  return made.ok ? made : { ok: false, reason: made.error[lang] };
}

export async function revokeAiTokenAction(
  nasId: string,
  tokenId: string,
  locale?: string,
): Promise<{ ok: boolean; reason?: string }> {
  await requireSession();
  const lang = isLocale(locale) ? locale : "en";
  const member =
    typeof nasId === "string"
      ? loadAgents().find((a) => a.id === nasId && a.member)
      : undefined;
  if (
    !member ||
    typeof tokenId !== "string" ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(tokenId)
  )
    return {
      ok: false,
      reason: tr(lang, { en: "Invalid request.", fr: "Requête invalide." }),
    };
  const done = await revokeAiToken(member.id, tokenId);
  return done.ok ? { ok: true } : { ok: false, reason: done.error[lang] };
}

// Les alertes de tout le parc (revue du 2026-12-24). Un canal reçoit ce que disent les contrôles
// (noms de NAS, pannes) : le poser, le changer ou l'ôter demande un geste. L'essai n'en demande
// pas : il n'écrit qu'à une adresse déjà acceptée.

export type AlertsResult = { ok: true } | { ok: false; reason: string };

function alertsResult(
  r: AlertsWritten,
  channel: AlertChannel,
  lang: Locale,
): AlertsResult {
  if (!r.ok) return { ok: false, reason: r.error[lang] };
  return r.problem
    ? { ok: false, reason: alertProblem(r.problem, channel)[lang] }
    : { ok: true };
}

const invalidAlerts = (lang: Locale): AlertsResult => ({
  ok: false,
  reason: tr(lang, { en: "Invalid request.", fr: "Requête invalide." }),
});

/** Pose un canal : le hub envoie d'abord un message d'essai, et ne garde que ce qui part. Les
 * champs sont vérifiés au hub, qui les écrit. */
export async function setAlertChannelAction(
  channel: AlertChannel,
  body: Record<string, unknown>,
  locale?: string,
  proof?: unknown,
): Promise<AlertsResult> {
  await requireSession();
  const lang = isLocale(locale) ? locale : "en";
  if (!isAlertChannel(channel) || typeof body !== "object" || body === null)
    return invalidAlerts(lang);
  const gesture = await confirmGesture(proof, `alerts.set:${channel}`);
  if (!gesture.ok) return { ok: false, reason: refusal(gesture, lang) };
  const result = alertsResult(
    await saveAlertChannel(channel, body),
    channel,
    lang,
  );
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

export async function testAlertChannelAction(
  channel: AlertChannel,
  locale?: string,
): Promise<AlertsResult> {
  await requireSession();
  const lang = isLocale(locale) ? locale : "en";
  if (!isAlertChannel(channel)) return invalidAlerts(lang);
  const result = alertsResult(await testAlertChannel(channel), channel, lang);
  revalidatePath("/", "layout");
  return result;
}

export async function removeAlertChannelAction(
  channel: AlertChannel,
  locale?: string,
  proof?: unknown,
): Promise<AlertsResult> {
  await requireSession();
  const lang = isLocale(locale) ? locale : "en";
  if (!isAlertChannel(channel)) return invalidAlerts(lang);
  const gesture = await confirmGesture(proof, `alerts.remove:${channel}`);
  if (!gesture.ok) return { ok: false, reason: refusal(gesture, lang) };
  const result = alertsResult(await removeAlertChannel(channel), channel, lang);
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

/** La langue des messages envoyés, pas celle de la page. */
export async function alertLanguageAction(
  language: string,
  locale?: string,
): Promise<AlertsResult> {
  await requireSession();
  const lang = isLocale(locale) ? locale : "en";
  if (!isLocale(language)) return invalidAlerts(lang);
  const result = alertsResult(await saveAlertLanguage(language), "email", lang);
  if (result.ok) revalidatePath("/", "layout");
  return result;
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

/** « Remplacer le texte » d'un NAS déjà relié (conception 2026-12-11-ecritures-ordre-signe,
 * section 9) : d'autres actions permises ou d'autres clés ; un nouveau jeton, geste exigé.
 * L'ancien texte vaut jusqu'au collage du nouveau. */
export async function replaceTextAction(
  nasId: string,
  form: FormData,
  proof?: unknown,
): Promise<AddReleveurResult> {
  await requireSession();
  const member =
    typeof nasId === "string"
      ? loadAgents().find((a) => a.id === nasId && a.member)
      : undefined;
  if (!member)
    return {
      ok: false,
      error: {
        en: "This NAS was not added to this hub.",
        fr: "Ce NAS n'a pas été ajouté à ce hub.",
      },
    };
  const deposit = String(form.get("deposit") ?? "").trim();
  // Relié par le relais : le hub garde sa boîte, aucune adresse.
  const relay = form.get("relay") === "1";
  if (!relay && !validDeposit(deposit))
    return {
      ok: false,
      error: {
        en: "Write the deposit address as name:port or IP:port, for example nas.local:3420.",
        fr: "Écrivez l'adresse de dépôt sous la forme nom:port ou IP:port, par exemple nas.local:3420.",
      },
    };
  const allow = allowFrom(form);
  if (allow === null)
    return {
      ok: false,
      error: { en: "Unknown action.", fr: "Action inconnue." },
    };
  const keys = allow.length ? writerKeys(authStore().passkeys()) : [];
  if (allow.length && !keys.length) return { ok: false, error: NO_WRITER_KEY };
  const gesture = await confirmGesture(proof, `nas.text:${member.id}`);
  if (!gesture.ok)
    return {
      ok: false,
      error: { en: refusal(gesture, "en"), fr: refusal(gesture, "fr") },
    };
  const result = await replaceText(member.id, {
    ...(relay ? { relay: true } : { deposit }),
    allow,
    keys,
    ...(form.get("folders") === "1" ? { folders: true } : {}),
  });
  if (result.ok) {
    if (!relay) rememberDeposit(consoleDataDir(), member.id, deposit);
    revalidatePath("/", "layout");
  }
  return result;
}

/** Préparer un ordre signé : le hub le rédige d'après le dernier relevé ; la page le fait signer
 * par une clé d'accès créée à cette adresse (le NAS vérifie l'origine de la clé). */
export async function prepareOrderAction(
  act: OrderAct,
  nas: string[],
  opts: {
    service?: "ssh" | "telnet";
    minutes?: OpenMinutes;
    container?: string;
    rights?: Right[];
    ack?: string[];
  } = {},
): Promise<
  { ok: true; prepared: Prepared; keys: string[] } | { ok: false; error: Texts }
> {
  await requireSession();
  if (
    !(WRITE_ACTS as readonly string[]).includes(act) ||
    (act === "access.open" &&
      !(OPEN_MINUTES as readonly unknown[]).includes(opts.minutes)) ||
    (act === "containers.restart" && typeof opts.container !== "string") ||
    (act === "rights.change" &&
      !(
        Array.isArray(opts.rights) &&
        opts.rights.every((r) => RIGHT_ORDER.includes(r))
      )) ||
    !Array.isArray(nas) ||
    !nas.length ||
    !nas.every((n) => typeof n === "string" && /^[0-9a-f]{8}$/.test(n))
  )
    return {
      ok: false,
      error: { en: "Invalid request.", fr: "Requête invalide." },
    };
  const origin = (await headers()).get("origin");
  const keys = authStore()
    .passkeys()
    .filter((k) => k.origin === origin && rawKey(k))
    .map((k) => k.id);
  if (!keys.length) return { ok: false, error: NO_WRITER_KEY };
  const result = await prepareOrder({ act, nas, ...opts });
  return result.ok ? { ...result, keys } : result;
}

/** Où en est un ordre envoyé à ce NAS : le bouton qui l'a envoyé le suit jusqu'à son issue
 * (2026-12-22). Une fois rendu, l'état du NAS se relit, pas une lecture d'avant l'ordre. */
export async function orderStateAction(
  nas: string,
  id: string,
): Promise<OrderRow | null> {
  await requireSession();
  if (
    typeof nas !== "string" ||
    !/^[0-9a-f]{8}$/.test(nas) ||
    typeof id !== "string" ||
    !/^[0-9a-f]{64}$/.test(id)
  )
    return null;
  const row = (await ordersOf(nas)).find((r) => r.id === id) ?? null;
  if (row && settled(row.state)) dropReads([nas]);
  return row;
}

/** Envoyer un ordre signé : le hub refait les vérifications du NAS, puis l'ordre attend le dépôt
 * suivant de chaque NAS visé. */
export async function submitOrderAction(
  order: string,
  assertion: AssertionInput,
): Promise<{ ok: true; submitted: Submitted } | { ok: false; error: Texts }> {
  await requireSession();
  if (
    typeof order !== "string" ||
    !assertion ||
    typeof assertion.id !== "string"
  )
    return {
      ok: false,
      error: { en: "Invalid request.", fr: "Requête invalide." },
    };
  const result = await submitOrder(order, {
    id: assertion.id,
    cd: assertion.clientDataJSON,
    ad: assertion.authenticatorData,
    sig: assertion.signature,
  });
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

// Les mises à jour signées du releveur (conception 2026-12-13-mise-a-jour-signee) : un clic pour
// les NAS sans clé d'accès (le hub signe son accord), un Touch ID pour ceux qui en ont (une clé
// créée à cette adresse, comme pour les ordres).

const NAS_IDS = (nas: unknown): nas is string[] =>
  Array.isArray(nas) &&
  nas.length > 0 &&
  nas.length <= 1000 &&
  nas.every((n) => typeof n === "string" && /^[0-9a-f]{8}$/.test(n));

export async function prepareProgramUpdateAction(
  nas: string[],
): Promise<
  | { ok: true; prepared: ProgramPrepared; keys: string[] }
  | { ok: false; error: Texts }
> {
  await requireSession();
  if (!NAS_IDS(nas))
    return {
      ok: false,
      error: { en: "Invalid request.", fr: "Requête invalide." },
    };
  const result = await prepareProgramUpdate(nas);
  if (!result.ok) return result;
  const origin = (await headers()).get("origin");
  const keys = authStore()
    .passkeys()
    .filter((k) => k.origin === origin && rawKey(k))
    .map((k) => k.id);
  if (result.prepared.order && !keys.length)
    return { ok: false, error: NO_WRITER_KEY };
  return { ...result, keys };
}

export async function approveProgramUpdateAction(
  nas: string[],
  order?: string,
  assertion?: AssertionInput,
  proof?: unknown,
): Promise<
  | { ok: true; offered: string[]; refused: { nas: string; reason: string }[] }
  | { ok: false; error: Texts }
> {
  await requireSession();
  if (!NAS_IDS(nas) || (order !== undefined && typeof order !== "string"))
    return {
      ok: false,
      error: { en: "Invalid request.", fr: "Requête invalide." },
    };
  const signed =
    order && assertion && typeof assertion.id === "string"
      ? {
          order,
          asr: {
            id: assertion.id,
            cd: assertion.clientDataJSON,
            ad: assertion.authenticatorData,
            sig: assertion.signature,
          },
        }
      : undefined;
  // Sans ordre signé d'une clé d'accès (Touch ID), l'accord du hub part sur un geste de la
  // console, comme ajouter un NAS : c'est la présence d'une signature, pas d'un champ, qui choisit
  // (revue de sécurité automatique du 2026-12-13).
  // Un ordre signé ne couvre que les NAS qu'il nomme : un NAS de plus dans la demande exige le
  // geste (revue de sécurité automatique du 2026-12-13).
  let covered = false;
  if (signed) {
    try {
      const named = (JSON.parse(signed.order) as { nas?: unknown }).nas;
      covered =
        Array.isArray(named) &&
        nas.every((n) => (named as unknown[]).includes(n));
    } catch {
      covered = false;
    }
  }
  if (!covered) {
    const gesture = await confirmGesture(proof, "fleet.update");
    if (!gesture.ok)
      return {
        ok: false,
        error: { en: refusal(gesture, "en"), fr: refusal(gesture, "fr") },
      };
  }
  const result = await approveProgramUpdate(nas, signed);
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

// La licence des actions (conception 2026-12-12-actions-payantes, section 8) : un code envoyé au
// courriel du compte Perso ou Pro, échangé contre une clé que le hub garde. Rien de dangereux à
// l'ajouter ni à la retirer : sans elle, la lecture continue ; le verrou des actions, c'est le
// jeton que chaque NAS vérifie.

const EMAIL = /^[^@\s]{1,64}@[^@\s]{1,255}$/;

export async function startLicenceAction(
  email: string,
  lang?: string,
): Promise<{ ok: true } | { ok: false; error: Texts }> {
  await requireSession();
  if (typeof email !== "string" || !EMAIL.test(email.trim()))
    return {
      ok: false,
      error: {
        en: "This is not an email address.",
        fr: "Ce n'est pas une adresse électronique.",
      },
    };
  return startLicence(email.trim(), lang === "en" ? "en" : "fr");
}

export async function claimLicenceAction(
  email: string,
  code: string,
  label: string,
): Promise<{ ok: true; licence: LicenceState } | { ok: false; error: Texts }> {
  await requireSession();
  if (typeof code !== "string" || !/^[0-9]{8}$/.test(code.trim()))
    return {
      ok: false,
      error: {
        en: "The code has eight digits.",
        fr: "Le code a huit chiffres.",
      },
    };
  const got = await claimLicence(
    String(email ?? "").trim(),
    code.trim(),
    String(label ?? "")
      .trim()
      .slice(0, 60),
  );
  if (got.ok) revalidatePath("/", "layout");
  return got;
}

export async function forgetLicenceAction(): Promise<boolean> {
  await requireSession();
  const done = await forgetLicence();
  if (done) revalidatePath("/", "layout");
  return done;
}
