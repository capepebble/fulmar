import "server-only";

import { type Locale, tr } from "@/i18n";
import { type AccessView, accessError, demoAccess, mapAccess } from "./access";
import { agentToken, loadAgents, tokenSource } from "./config";
import { readPath } from "./fetch";

// Carte sur table, côté serveur : agent.access lu à chaque demande par le jeton de la console.

/** Ce que Fulmar fait sur un NAS ; un NAS fictif montre un exemple. */
export async function readAccess(
  nasId: string,
  live: boolean,
  lang: Locale,
): Promise<AccessView> {
  if (!live) return demoAccess(lang);
  const agent = loadAgents().find((a) => a.id === nasId);
  if (!agent)
    return {
      kind: "down",
      reason: tr(lang, {
        en: "NAS unknown to the console",
        fr: "NAS inconnu de la console",
      }),
    };
  const token = agentToken(agent);
  if (!token)
    return {
      kind: "denied",
      reason: tr(lang, {
        en: `token missing (${tokenSource(agent)})`,
        fr: `jeton absent (${tokenSource(agent)})`,
      }),
    };
  const read = await readPath(agent, token, "/agent/access", "GET", lang);
  return read.ok
    ? mapAccess(read.data)
    : accessError(read.status, read.reason[lang], lang);
}
