import "server-only";

import { connection } from "next/server";
import type { Locale } from "@/i18n";
import { demoEnabled, isHub, loadAgents } from "@/lib/agents/config";
import { knownName } from "@/lib/agents/names";
import { loadNas } from "@/lib/agents/read";
import type { AgentConfig } from "@/lib/agents/types";
import { memory } from "@/lib/store/memory";
import { composeFleet } from "./compose";
import { DEMO_FLEET, demoFleetAt, demoName } from "./demo";
import { applyFollow } from "./follow";
import { applySnooze } from "./snooze";
import type { Nas } from "./types";

export { categoryLabel, specs } from "./specs";
export * from "./types";

// Source de données : les agents de data/agents.json, lus à la demande ; sans agent, le parc
// de démonstration. Les NAS fictifs ne s'ajoutent aux vrais qu'avec NAS_CONSOLE_DEMO=1.

function demoFleet(agentIds: string[], lang: Locale): Nas[] {
  return demoFleetAt(new Date(), lang).filter(
    (nas) => !agentIds.includes(nas.id),
  );
}

/** Les NAS fictifs : sans agent ni hub, ou à côté des vrais avec NAS_CONSOLE_DEMO=1. */
function withDemo(agents: AgentConfig[]): boolean {
  return demoEnabled(agents);
}

let pruned = false;

/** Une fois par démarrage : la mémoire oublie les NAS retirés de agents.json. */
function pruneOnce(): void {
  if (pruned) return;
  pruned = true;
  // Les NAS fictifs restent : leurs groupes s'essaient comme les autres.
  memory().prune(listNasIds());
}

/** Chaque NAS lu par son agent, tous en parallèle. */
async function readFleet(agents: AgentConfig[], lang: Locale): Promise<Nas[]> {
  const agentNas = await Promise.all(
    agents.map((agent) => loadNas(agent, lang)),
  );
  return composeFleet({
    agents,
    agentNas: new Map(agents.map((a, i) => [a.id, agentNas[i]])),
  });
}

/** Le suivi choisi et les pauses (« Plus tard »), appliqués dès la lecture : toutes les vues en
 * tiennent compte ; puis le groupe de chaque NAS, tels que la mémoire de la console les garde. */
function followed(list: Nas[]): Nas[] {
  const m = memory();
  const rules = m.unfollowed();
  const snoozes = m.snoozes();
  const now = new Date();
  const folders = new Map(
    m
      .folders()
      .map((f, rank) => [f.id, { id: f.id, name: f.name, kind: f.kind, rank }]),
  );
  const placed = m.nasFolders();
  return list.map((nas) => ({
    ...applySnooze(applyFollow(nas, rules), snoozes, now),
    folder: folders.get(placed[nas.id] ?? "") ?? null,
  }));
}

export async function getFleet(lang: Locale): Promise<Nas[]> {
  const agents = loadAgents();
  // Lecture à la requête : jamais figée au moment de la construction.
  await connection();
  if (agents.length === 0 && !isHub())
    return followed(demoFleetAt(new Date(), lang));
  pruneOnce();
  const live = await readFleet(agents, lang);
  const demo = withDemo(agents)
    ? demoFleet(
        live.map((n) => n.id),
        lang,
      )
    : [];
  return followed([...live, ...demo]);
}

/** Identifiants connus sans rien lire : pour préparer les pages à la construction. */
export function listNasIds(): string[] {
  const agents = loadAgents();
  const ids = agents.map((a) => a.id);
  const demo = withDemo(agents)
    ? DEMO_FLEET.filter((n) => !ids.includes(n.id))
    : [];
  return [...ids, ...demo.map((n) => n.id)];
}

/** Nom d'un NAS sans rien lire (titre de l'onglet du navigateur), dans la langue de la page. */
export function nasName(id: string, lang: Locale): string | undefined {
  const agent = loadAgents().find((a) => a.id === id);
  return agent ? knownName(agent, memory(), lang) : demoName(id, lang);
}

/** Un NAS : lu par son agent, ou un NAS fictif. */
export async function getNas(
  id: string,
  lang: Locale,
): Promise<Nas | undefined> {
  const nas = await readNas(id, lang);
  return nas ? followed([nas])[0] : undefined;
}

async function readNas(id: string, lang: Locale): Promise<Nas | undefined> {
  const agents = loadAgents();
  await connection();
  const agent = agents.find((a) => a.id === id);
  if (agent) return (await readFleet([agent], lang))[0];
  return withDemo(agents)
    ? demoFleet(
        agents.map((a) => a.id),
        lang,
      ).find((n) => n.id === id)
    : undefined;
}
