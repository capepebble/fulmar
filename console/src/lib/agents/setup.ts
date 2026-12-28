import { type LicenceState, licenceState } from "./licence";
import { type ProgramRow, programRows } from "./program";
import "server-only";

import { connection } from "next/server";
import type { Locale, Texts } from "@/i18n";
import type { VolumeLimit, VolumeLimits } from "@/lib/fleet/volume-limits";
import {
  type FolderResult,
  type FolderScans,
  mapResult,
  mapScans,
  scanFailure,
} from "@/lib/fleet/weights";
import type { AlertChannel, Alerts } from "./alerts";
import { agentToken, localAgent } from "./config";
import {
  type HubOffer,
  type HubPhones,
  mapHubOffer,
  mapHubPhones,
} from "./hub-phones";
import {
  type OrderRow,
  orderRows,
  type Prepared,
  prepared,
  type Submitted,
  submitted,
} from "./orders";
import {
  type AddReleveurResult,
  addedReleveur,
  type DepositState,
  depositState,
  type WriteAct,
} from "./releveur";
import { setupProblem } from "./setup-errors";

// L'agent du projet vu par la console : son état, et son parc. Il n'y a plus rien à enrôler
// (bloc 1 du 2026-12-08) : le moteur ne se connecte à aucun DSM, chaque NAS se relie par le
// releveur. L'enrôlement par mot de passe et les mises à jour du parc sont retirés.

export type SetupStatus =
  | { kind: "none" }
  | { kind: "enrolled" }
  | { kind: "unreachable"; reason: Texts };

interface Reply {
  status: number;
  body: Record<string, unknown>;
}

async function call(
  path: string,
  body?: Record<string, unknown>,
  timeoutMs = 10_000,
  method: "GET" | "POST" | "PUT" | "DELETE" = body ? "POST" : "GET",
): Promise<Reply | { failure: Texts }> {
  const agent = localAgent();
  const token = agent ? agentToken(agent) : undefined;
  if (!agent)
    return {
      failure: {
        en: "there is no agent in this project",
        fr: "pas d'agent dans ce projet",
      },
    };
  if (!token)
    return {
      failure: {
        en: "the agent has not written the console token yet",
        fr: "l'agent n'a pas encore écrit le jeton de la console",
      },
    };
  try {
    const response = await fetch(`${agent.url}/v1${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
    let parsed: Record<string, unknown> = {};
    try {
      parsed = (await response.json()) as Record<string, unknown>;
    } catch {
      // Corps sans JSON : le code suffit.
    }
    return { status: response.status, body: parsed };
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    return {
      failure:
        name === "TimeoutError"
          ? {
              en: "the agent did not answer in time",
              fr: "l'agent n'a pas répondu à temps",
            }
          : {
              en: "the agent does not answer (it may be starting)",
              fr: "l'agent ne répond pas (il démarre peut-être)",
            },
    };
  }
}

function refusal(reply: Reply): Texts {
  return setupProblem({ status: reply.status, ...reply.body });
}

export async function localSetupStatus(): Promise<SetupStatus> {
  // À la requête, avant de lire l'environnement : l'image est construite sans agent, et une page
  // qui s'arrête à « pas d'agent » serait figée ainsi pour tous (défaut des versions <= 0.2.5).
  await connection();
  if (!localAgent()) return { kind: "none" };
  const reply = await call("/setup");
  if ("failure" in reply) return { kind: "unreachable", reason: reply.failure };
  if (reply.status !== 200)
    return {
      kind: "unreachable",
      reason: refusal(reply),
    };
  return { kind: "enrolled" };
}

// Un NAS relié par le releveur (bloc 1 du 2026-12-08) : le hub émet le texte à coller dans
// DSM ; la console attend le premier dépôt. Aucun compte, aucun mot de passe.

export async function addReleveur(input: {
  name: string;
  place: string;
  /** Absente par le relais (conception 2026-12-13-depot-par-le-relais). */
  deposit?: string;
  relay?: boolean;
  allow?: readonly string[];
  keys?: readonly string[];
  /** Lire le poids des dossiers (conception 2026-12-23-pour-la-0.7.0, section 8). */
  folders?: boolean;
}): Promise<AddReleveurResult> {
  const reply = await call("/fleet/releveur", input, 20_000);
  if ("failure" in reply) return { ok: false, error: reply.failure };
  return addedReleveur(reply.status, reply.body);
}

/** « Remplacer le texte » d'un NAS déjà relié : un nouveau jeton, d'autres actions ou clés ;
 * l'ancien texte vaut jusqu'au collage du nouveau. */
export async function replaceText(
  id: string,
  input: {
    deposit?: string;
    relay?: boolean;
    allow: readonly string[];
    keys: readonly string[];
    folders?: boolean;
  },
): Promise<AddReleveurResult> {
  const reply = await call(
    `/fleet/${encodeURIComponent(id)}/text`,
    input,
    20_000,
  );
  if ("failure" in reply) return { ok: false, error: reply.failure };
  return addedReleveur(reply.status, reply.body);
}

/** Une clé d'accès retirée de la console : le hub refuse aussitôt ses ordres et annule ceux
 * qui attendent. */
export async function revokeKey(raw: string): Promise<boolean> {
  const reply = await call("/fleet/revoked-keys", { raw }, 20_000);
  return !("failure" in reply) && reply.status === 204;
}

/** « Revérifier maintenant » (2026-12-21) : le hub demande au NAS un relevé complet, joint à la
 * réponse à ses prochaines constantes ; une demande toutes les cinq minutes. */
export async function askAgain(
  id: string,
): Promise<{ ok: true } | { ok: false; error: Texts }> {
  const reply = await call(
    `/fleet/${encodeURIComponent(id)}/again`,
    {},
    10_000,
  );
  if ("failure" in reply) return { ok: false, error: reply.failure };
  if (reply.status === 202) return { ok: true };
  if (reply.status === 429)
    return {
      ok: false,
      error: {
        en: "Asked a moment ago: you can ask again in a few minutes.",
        fr: "Demandé il y a un instant : vous pourrez redemander dans quelques minutes.",
      },
    };
  return { ok: false, error: refusal(reply) };
}

/** Un jeton d'IA ou d'outil d'un NAS du hub, tel que le hub le liste (jamais son secret). */
export interface AiToken {
  id: string;
  label: string;
  scopes: string[];
  created_at: string;
  expires_at: string;
  last_used_at: string | null;
  revoked: boolean;
}

export async function listAiTokens(id: string): Promise<AiToken[] | null> {
  const reply = await call(`/fleet/${encodeURIComponent(id)}/tokens`);
  if ("failure" in reply || reply.status !== 200) return null;
  return (reply.body as { tokens?: AiToken[] }).tokens ?? [];
}

/** « Brancher une IA » (2026-12-21) : un jeton en lecture, que le hub ne montre qu'une fois. */
export async function createAiToken(
  id: string,
  label: string,
): Promise<
  { ok: true; token: string; expiresAt: string } | { ok: false; error: Texts }
> {
  const reply = await call(`/fleet/${encodeURIComponent(id)}/tokens`, {
    label,
  });
  if ("failure" in reply) return { ok: false, error: reply.failure };
  if (reply.status === 201) {
    const body = reply.body as { token?: string; expires_at?: string };
    if (body.token)
      return { ok: true, token: body.token, expiresAt: body.expires_at ?? "" };
  }
  return { ok: false, error: refusal(reply) };
}

export async function revokeAiToken(
  id: string,
  tokenId: string,
): Promise<{ ok: true } | { ok: false; error: Texts }> {
  const reply = await call(
    `/fleet/${encodeURIComponent(id)}/tokens/${encodeURIComponent(tokenId)}`,
    undefined,
    10_000,
    "DELETE",
  );
  if ("failure" in reply) return { ok: false, error: reply.failure };
  if (reply.status === 204) return { ok: true };
  return { ok: false, error: refusal(reply) };
}

const foldersPath = (id: string, rest = "") =>
  `/fleet/${encodeURIComponent(id)}/folders${rest}`;

/** Le poids des dossiers d'un NAS du hub (conception 2026-12-23-pour-la-0.7.0, section 8). */
export async function readFolderScans(id: string): Promise<FolderScans | null> {
  const reply = await call(foldersPath(id));
  if ("failure" in reply || reply.status !== 200) return null;
  return mapScans(reply.body);
}

export async function readFolderResult(
  id: string,
  share: string,
): Promise<FolderResult | null> {
  const reply = await call(
    foldersPath(id, `/result?share=${encodeURIComponent(share)}`),
  );
  if ("failure" in reply || reply.status !== 200) return null;
  return mapResult(reply.body);
}

type Done = { ok: true } | { ok: false; error: Texts };

/** Demande au NAS de peser les dossiers de ce dossier partagé, un seul à la fois. */
export async function scanFolders(
  id: string,
  share: string,
  files: boolean,
): Promise<Done> {
  const reply = await call(foldersPath(id), { share, files });
  if ("failure" in reply) return { ok: false, error: reply.failure };
  if (reply.status === 409)
    return {
      ok: false,
      error: {
        en: "This NAS is already reading a shared folder. One at a time.",
        fr: "Ce NAS lit déjà un dossier partagé. Un à la fois.",
      },
    };
  if (reply.status === 403)
    return { ok: false, error: scanFailure("not_allowed") };
  return reply.status === 202
    ? { ok: true }
    : { ok: false, error: refusal(reply) };
}

export async function stopFolderScan(id: string): Promise<Done> {
  const reply = await call(
    foldersPath(id, "/scan"),
    undefined,
    10_000,
    "DELETE",
  );
  if ("failure" in reply) return { ok: false, error: reply.failure };
  return reply.status === 204
    ? { ok: true }
    : { ok: false, error: refusal(reply) };
}

export async function eraseFolderResult(
  id: string,
  share: string,
): Promise<Done> {
  const reply = await call(
    foldersPath(id, `/result?share=${encodeURIComponent(share)}`),
    undefined,
    10_000,
    "DELETE",
  );
  if ("failure" in reply) return { ok: false, error: reply.failure };
  // Déjà effacé : c'est ce qu'on voulait.
  return reply.status === 204 || reply.status === 404
    ? { ok: true }
    : { ok: false, error: refusal(reply) };
}

/** Les seuils propres aux volumes d'un NAS du hub, et la règle commune (2026-12-21). */
export async function readVolumeLimits(
  id: string,
): Promise<VolumeLimits | null> {
  const reply = await call(`/fleet/${encodeURIComponent(id)}/volume-limits`);
  if ("failure" in reply || reply.status !== 200) return null;
  return reply.body as unknown as VolumeLimits;
}

export async function saveVolumeLimits(
  id: string,
  volumes: Record<string, VolumeLimit>,
): Promise<{ ok: true; limits: VolumeLimits } | { ok: false; error: Texts }> {
  const reply = await call(
    `/fleet/${encodeURIComponent(id)}/volume-limits`,
    { volumes },
    10_000,
    "PUT",
  );
  if ("failure" in reply) return { ok: false, error: reply.failure };
  if (reply.status === 200)
    return { ok: true, limits: reply.body as unknown as VolumeLimits };
  return { ok: false, error: refusal(reply) };
}

/** Les canaux d'alerte du hub, sans aucun secret ; null : hub muet, ou d'une version d'avant. */
export async function readAlerts(): Promise<Alerts | null> {
  const reply = await call("/fleet/notify");
  if ("failure" in reply || reply.status !== 200) return null;
  return reply.body as unknown as Alerts;
}

/** Les téléphones du hub entier ; null : hub muet, d'une version d'avant, ou sans téléphones. */
export async function readHubPhones(lang: Locale): Promise<HubPhones | null> {
  const reply = await call("/fleet/phones");
  if ("failure" in reply || reply.status !== 200) return null;
  return mapHubPhones(reply.body, lang);
}

/** Un QR code pour tous les NAS du hub, bon dix minutes, pour un seul téléphone. */
export async function openHubPairing(): Promise<
  { ok: true; offer: HubOffer } | { ok: false; error: Texts }
> {
  const reply = await call("/fleet/phones/pair", {});
  if ("failure" in reply) return { ok: false, error: reply.failure };
  if (reply.status !== 200) return { ok: false, error: refusal(reply) };
  const offer = mapHubOffer(reply.body);
  return offer
    ? { ok: true, offer }
    : {
        ok: false,
        error: {
          en: "Unexpected answer from the hub.",
          fr: "Réponse inattendue du hub.",
        },
      };
}

export async function removeHubPhone(
  id: string,
): Promise<{ ok: true } | { ok: false; error: Texts }> {
  const reply = await call(
    `/fleet/phones/${encodeURIComponent(id)}`,
    undefined,
    10_000,
    "DELETE",
  );
  if ("failure" in reply) return { ok: false, error: reply.failure };
  return reply.status === 200
    ? { ok: true }
    : { ok: false, error: refusal(reply) };
}

/** Une écriture sur les alertes : `problem`, le code de l'échec d'un envoi, ou null si le message
 * d'essai est parti. */
export type AlertsWritten =
  | { ok: true; problem: string | null }
  | { ok: false; error: Texts };

async function alertsWritten(
  reply: Reply | { failure: Texts },
): Promise<AlertsWritten> {
  if ("failure" in reply) return { ok: false, error: reply.failure };
  if (reply.status !== 200) return { ok: false, error: refusal(reply) };
  const { error } = reply.body as { error?: unknown };
  return { ok: true, problem: typeof error === "string" ? error : null };
}

// Vingt-cinq secondes : le hub essaie le canal avant de répondre, dix secondes par étape.
const TRIAL_MS = 25_000;

export async function saveAlertChannel(
  channel: AlertChannel,
  body: Record<string, unknown>,
) {
  return alertsWritten(
    await call(`/fleet/notify/${channel}`, body, TRIAL_MS, "PUT"),
  );
}

export async function testAlertChannel(channel: AlertChannel) {
  return alertsWritten(
    await call(`/fleet/notify/${channel}/test`, undefined, TRIAL_MS, "POST"),
  );
}

export async function removeAlertChannel(channel: AlertChannel) {
  return alertsWritten(
    await call(`/fleet/notify/${channel}`, undefined, 10_000, "DELETE"),
  );
}

export async function saveAlertLanguage(language: string) {
  return alertsWritten(
    await call("/fleet/notify/language", { language }, 10_000, "PUT"),
  );
}

/** Ce qui est mis de côté au hub (« Ignorer », « Plus tard »), NAS par NAS et sur tout le parc. */
export interface HubAside {
  everywhere: string[];
  nas: Record<string, { ignored: string[] }>;
}

export async function readAside(): Promise<HubAside | null> {
  const reply = await call("/fleet/aside");
  if ("failure" in reply || reply.status !== 200) return null;
  const { everywhere, nas } = reply.body as Partial<HubAside>;
  return { everywhere: everywhere ?? [], nas: nas ?? {} };
}

async function saved(
  reply: Reply | { failure: Texts },
): Promise<{ ok: true } | { ok: false; error: Texts }> {
  if ("failure" in reply) return { ok: false, error: reply.failure };
  if (reply.status === 200 || reply.status === 204) return { ok: true };
  return { ok: false, error: refusal(reply) };
}

export async function saveIgnored(
  scope: string,
  checkId: string,
  ignored: boolean,
) {
  const body = { scope, check_id: checkId, ignored };
  return saved(await call("/fleet/aside/ignored", body, 10_000, "PUT"));
}

/** La pause vaut pour la situation que le hub lit lui-même au moment de l'écrire. */
export async function saveLater(
  id: string,
  checkId: string,
  until: string,
  note: string,
) {
  const path = `/fleet/${encodeURIComponent(id)}/aside/later`;
  return saved(
    await call(path, { check_id: checkId, until, note }, 30_000, "PUT"),
  );
}

export async function endLater(id: string, checkId: string) {
  const path = `/fleet/${encodeURIComponent(id)}/aside/later/${encodeURIComponent(checkId)}`;
  return saved(await call(path, undefined, 10_000, "DELETE"));
}

/** Un disque mis de côté seul (« ignored », « later »), ou suivi de nouveau (« follow ») : le hub
 * relit ses compteurs lui-même, et le fait revenir dès que l'un d'eux monte (2026-12-23). */
export async function saveItem(
  id: string,
  checkId: string,
  name: string,
  kind: "ignored" | "later" | "follow",
  until: string | null,
  note: string,
) {
  const path = `/fleet/${encodeURIComponent(id)}/aside/item`;
  return saved(
    await call(
      path,
      { check_id: checkId, name, kind, until, note },
      30_000,
      "PUT",
    ),
  );
}

export async function releveurState(id: string): Promise<DepositState | null> {
  const reply = await call("/fleet");
  if ("failure" in reply || reply.status !== 200) return null;
  return depositState(reply.body, id);
}

export async function removeFromFleet(
  id: string,
): Promise<{ ok: true } | { ok: false; error: Texts }> {
  const reply = await call(
    `/fleet/${encodeURIComponent(id)}`,
    undefined,
    20_000,
    "DELETE",
  );
  if ("failure" in reply) return { ok: false, error: reply.failure };
  if (reply.status === 204) return { ok: true };
  return { ok: false, error: refusal(reply) };
}

// Les ordres signés (conception 2026-12-11-ecritures-ordre-signe, section 7) : le hub les
// prépare d'après le dernier relevé, revérifie la signature, et les garde jusqu'au dépôt suivant.

export async function prepareOrder(input: {
  act: string;
  nas: string[];
  service?: string;
  minutes?: number;
  container?: string;
  rights?: readonly string[];
  ack?: string[];
}): Promise<{ ok: true; prepared: Prepared } | { ok: false; error: Texts }> {
  const reply = await call("/orders/prepare", input, 20_000);
  if ("failure" in reply) return { ok: false, error: reply.failure };
  const got = reply.status === 200 ? prepared(reply.body) : null;
  return got
    ? { ok: true, prepared: got }
    : { ok: false, error: refusal(reply) };
}

export async function submitOrder(
  order: string,
  asr: { id: string; cd: string; ad: string; sig: string },
): Promise<{ ok: true; submitted: Submitted } | { ok: false; error: Texts }> {
  const reply = await call("/orders", { order, asr }, 20_000);
  if ("failure" in reply) return { ok: false, error: reply.failure };
  if (reply.status === 409)
    return {
      ok: false,
      error: {
        en: "This order was already sent.",
        fr: "Cet ordre a déjà été envoyé.",
      },
    };
  const got = reply.status === 200 ? submitted(reply.body) : null;
  return got
    ? { ok: true, submitted: got }
    : { ok: false, error: refusal(reply) };
}

export async function ordersOf(nas: string): Promise<OrderRow[]> {
  const reply = await call("/orders");
  if ("failure" in reply || reply.status !== 200) return [];
  return orderRows(reply.body, nas);
}

/** Les actions que le texte de chaque NAS relié permet, en une lecture du parc. */
export async function fleetAllow(): Promise<Record<string, WriteAct[]>> {
  const reply = await call("/fleet");
  if (
    "failure" in reply ||
    reply.status !== 200 ||
    !Array.isArray(reply.body.nas)
  )
    return {};
  const out: Record<string, WriteAct[]> = {};
  for (const n of reply.body.nas as { id?: unknown }[]) {
    if (typeof n?.id !== "string") continue;
    const state = depositState(reply.body, n.id);
    if (state) out[n.id] = state.allow;
  }
  return out;
}

// La licence des actions (conception 2026-12-12-actions-payantes, section 8) : la console passe
// par le hub, seul à parler au relais de Cape Pebble.

// La dernière licence lue : un hub qui redémarre ou tarde ne fait pas croire à un abonnement perdu
// (essai du 2026-12-23 : « Gratuit » affiché à un compte Pro, le temps d'une lecture ratée).
let lastLicence: LicenceState | null = null;

export async function licenceStatus(): Promise<LicenceState | null> {
  const reply = await call("/licence");
  if ("failure" in reply || reply.status !== 200) return lastLicence;
  lastLicence = licenceState(reply.body);
  return lastLicence;
}

export async function startLicence(
  email: string,
  lang: string,
): Promise<{ ok: true } | { ok: false; error: Texts }> {
  const reply = await call("/licence/start", { email, lang }, 20_000);
  if ("failure" in reply) return { ok: false, error: reply.failure };
  return reply.status === 202
    ? { ok: true }
    : { ok: false, error: refusal(reply) };
}

export async function claimLicence(
  email: string,
  code: string,
  label: string,
): Promise<{ ok: true; licence: LicenceState } | { ok: false; error: Texts }> {
  const reply = await call("/licence/claim", { email, code, label }, 30_000);
  if ("failure" in reply) return { ok: false, error: reply.failure };
  const got = reply.status === 201 ? licenceState(reply.body) : null;
  return got
    ? { ok: true, licence: got }
    : { ok: false, error: refusal(reply) };
}

export async function forgetLicence(): Promise<boolean> {
  const reply = await call("/licence", undefined, 20_000, "DELETE");
  lastLicence = null;
  return !("failure" in reply) && reply.status === 204;
}

// Les mises à jour signées du releveur (conception 2026-12-13-mise-a-jour-signee) : le hub dit ce
// que tourne chaque NAS, prépare l'ordre « program.update » pour ceux dont le texte a des clés
// d'accès, puis signe son propre accord et propose la mise à jour à leur dépôt suivant.

export async function programUpdates(): Promise<ProgramRow[] | null> {
  const reply = await call("/updates");
  if ("failure" in reply || reply.status !== 200) return null;
  return programRows(reply.body);
}

export interface ProgramPrepared {
  direct: string[];
  keys: string[];
  order: string | null;
  challenge: string | null;
  refused: { nas: string; reason: string }[];
}

function ids(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter(
        (v): v is string => typeof v === "string" && /^[0-9a-f]{8}$/.test(v),
      )
    : [];
}

function refusedList(value: unknown): { nas: string; reason: string }[] {
  return Array.isArray(value)
    ? value.flatMap((r) =>
        typeof r?.nas === "string" && typeof r?.reason === "string"
          ? [{ nas: r.nas, reason: r.reason.slice(0, 40) }]
          : [],
      )
    : [];
}

export async function prepareProgramUpdate(
  nas: string[],
): Promise<
  { ok: true; prepared: ProgramPrepared } | { ok: false; error: Texts }
> {
  const reply = await call("/updates/prepare", { nas }, 20_000);
  if ("failure" in reply) return { ok: false, error: reply.failure };
  if (reply.status !== 200) return { ok: false, error: refusal(reply) };
  const b = reply.body as Record<string, unknown>;
  return {
    ok: true,
    prepared: {
      direct: ids(b.direct),
      keys: ids(b.keys),
      order: typeof b.order === "string" ? b.order : null,
      challenge: typeof b.challenge === "string" ? b.challenge : null,
      refused: refusedList(b.refused),
    },
  };
}

export async function approveProgramUpdate(
  nas: string[],
  signed?: {
    order: string;
    asr: { id: string; cd: string; ad: string; sig: string };
  },
): Promise<
  | { ok: true; offered: string[]; refused: { nas: string; reason: string }[] }
  | { ok: false; error: Texts }
> {
  const reply = await call("/updates", { nas, ...(signed ?? {}) }, 20_000);
  if ("failure" in reply) return { ok: false, error: reply.failure };
  if (reply.status !== 200) return { ok: false, error: refusal(reply) };
  const b = reply.body as Record<string, unknown>;
  return { ok: true, offered: ids(b.offered), refused: refusedList(b.refused) };
}
