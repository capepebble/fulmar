// Composition du parc (conception, § 8) : les NAS de agents.json, chacun lu par son agent,
// dans l'ordre du fichier. Une information, une source : constantes, courbes, disques et
// conteneurs viennent de l'agent du NAS.

import type { AgentConfig } from "@/lib/agents/types";
import type { Nas } from "./types";

export interface FleetInput {
  agents: AgentConfig[];
  /** NAS lus par leur agent, par identifiant de configuration. */
  agentNas: Map<string, Nas>;
}

export function composeFleet(input: FleetInput): Nas[] {
  const fleet: Nas[] = [];
  for (const agent of input.agents) {
    const nas = input.agentNas.get(agent.id);
    if (nas) fleet.push(nas);
  }
  return fleet;
}
