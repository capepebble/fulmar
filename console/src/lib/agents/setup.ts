import "server-only";

import { connection } from "next/server";
import type { Texts } from "@/i18n";
import { agentToken, localAgent } from "./config";
import {
  type AddReleveurResult,
  addedReleveur,
  type DepositState,
  depositState,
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
  method: "GET" | "POST" | "DELETE" = body ? "POST" : "GET",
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
  deposit: string;
}): Promise<AddReleveurResult> {
  const reply = await call("/fleet/releveur", input, 20_000);
  if ("failure" in reply) return { ok: false, error: reply.failure };
  return addedReleveur(reply.status, reply.body);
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
