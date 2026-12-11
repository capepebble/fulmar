import type { Texts } from "@/i18n";
import { setupProblem } from "./setup-errors";

// Ajouter un NAS par le releveur (bloc 1 du 2026-12-08) : le hub rend un texte à coller dans une
// tâche de démarrage de DSM ; le NAS paraît au premier relevé déposé. Ce module lit les réponses
// du hub, sans rien appeler : les appels sont dans `setup.ts`.

// Comme l'agent l'admet (`valid_deposit_address`) : un nom ou une adresse IPv4, puis un port.
const DEPOSIT = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?:[0-9]{1,5}$/;
const MEMBER_ID = /^[0-9a-f]{8}$/;
const SHA256 = /^[0-9a-f]{64}$/;

/** Un nom ou un lieu tel que l'agent les admet (`ReleveurBody`) : 64 caractères au plus, sans
 * caractère de contrôle. */
export function plainLabel(value: string, max = 64): boolean {
  if (value.length > max) return false;
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

export function validDeposit(value: string): boolean {
  if (!DEPOSIT.test(value)) return false;
  const port = Number(value.slice(value.lastIndexOf(":") + 1));
  return port >= 1 && port <= 65535;
}

/** L'adresse que le NAS doit joindre (décision 3 du bloc 1) : l'hôte par lequel le navigateur
 * ouvre la console, suivi du port du dépôt ; vide si cet hôte ne s'écrit pas ainsi (adresse
 * IPv6) ou ne mène qu'à la machine même (bouclage), à remplir à la main. */
export function depositAddress(host: string | null, port: number): string {
  if (!host || !port || host.startsWith("[")) return "";
  const name = host.replace(/:\d+$/, "");
  // Une page ouverte par une adresse de bouclage : le NAS n'y joindrait que lui-même.
  if (/^(localhost\.?|127(\.\d{1,3}){3})$/i.test(name)) return "";
  const address = `${name}:${port}`;
  return validDeposit(address) ? address : "";
}

export type AddReleveurResult =
  | {
      ok: true;
      id: string;
      text: string;
      fingerprint: string;
      characters: number;
      expiresAt: string;
    }
  | { ok: false; error: Texts };

const INCOMPLETE: Texts = {
  en: "The hub's answer is incomplete: try again.",
  fr: "La réponse du hub est incomplète : réessayez.",
};

/** La réponse de `POST /v1/fleet/releveur`. Un texte incomplet ne s'affiche jamais : collé dans
 * DSM, il ferait tourner autre chose que ce que le hub a émis. */
export function addedReleveur(
  status: number,
  body: Record<string, unknown>,
): AddReleveurResult {
  if (status !== 201)
    return { ok: false, error: setupProblem({ status, ...body }) };
  const nas = (body.nas ?? {}) as { id?: unknown };
  const { text, fingerprint, characters, expires_at } = body;
  if (
    typeof nas.id !== "string" ||
    !MEMBER_ID.test(nas.id) ||
    typeof text !== "string" ||
    !text.startsWith("#!/bin/sh\n") ||
    typeof fingerprint !== "string" ||
    !SHA256.test(fingerprint) ||
    typeof characters !== "number" ||
    typeof expires_at !== "string"
  )
    return { ok: false, error: INCOMPLETE };
  return {
    ok: true,
    id: nas.id,
    text,
    fingerprint,
    characters,
    expiresAt: expires_at,
  };
}

export interface DepositState {
  /** Heure du dernier dépôt accepté ; `null` avant le premier. */
  lastAt: string | null;
  /** Le dernier dépôt refusé pour sa forme ou sa taille, tant qu'aucun n'est passé depuis. */
  refused: { kind: string; code: number; at: string } | null;
  /** Le texte qui tourne sur le NAS est-il celui de la version de ce hub ? `null` : pas encore
   * dit. */
  textCurrent: boolean | null;
  /** Depuis quand les disques du NAS sont au repos, son relevé complet en attente de leur réveil
   * (conception du 2026-12-09) ; `null` s'ils ne le sont pas. */
  restSince: string | null;
}

/** Où en est un NAS relié par le releveur, lu dans `GET /v1/fleet`. */
export function depositState(
  body: Record<string, unknown>,
  id: string,
): DepositState | null {
  if (!Array.isArray(body.nas)) return null;
  const entry = body.nas.find(
    (n: unknown) => (n as { id?: unknown } | null)?.id === id,
  ) as { deposit?: unknown } | undefined;
  const d = entry?.deposit as Record<string, unknown> | undefined;
  if (!d || typeof d !== "object") return null;
  const r = d.refused as Record<string, unknown> | null | undefined;
  const refused =
    r &&
    typeof r.kind === "string" &&
    typeof r.code === "number" &&
    typeof r.at === "string"
      ? { kind: r.kind, code: r.code, at: r.at }
      : null;
  return {
    lastAt: typeof d.last_at === "string" ? d.last_at : null,
    refused,
    textCurrent: typeof d.text_current === "boolean" ? d.text_current : null,
    restSince: typeof d.rest_since === "string" ? d.rest_since : null,
  };
}
