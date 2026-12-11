import { type Locale, tr } from "@/i18n";
import type { Nas } from "@/lib/fleet/types";
import type { Memory } from "@/lib/store/memory";
import { LOCAL_AGENT_ID } from "./config-ids";
import type { AgentConfig } from "./types";

// Le nom d'un NAS : celui que lui donne DSM, sauf nom choisi dans la configuration. La console
// le retient : un NAS muet se reconnaît à son nom, pas à son adresse.

/** Le nom à montrer sans rien relire. */
export function knownName(agent: AgentConfig, m: Memory, lang: Locale): string {
  if (!agent.autoName) return agent.name;
  return (
    m.name(agent.id) ??
    (agent.id === LOCAL_AGENT_ID
      ? tr(lang, { en: "This NAS", fr: "Ce NAS" })
      : agent.name)
  );
}

/** Après une lecture : retient le nom que DSM a rendu, ou remet celui qu'on connaît. */
export function settleName(
  agent: AgentConfig,
  nas: Nas,
  m: Memory,
  lang: Locale,
): Nas {
  if (!agent.autoName) return nas;
  // Sans nom lu, `nas.name` est celui de l'agent (son adresse).
  if (nas.agent.kind === "ok" && nas.name !== agent.name)
    m.rememberName(nas.id, nas.name);
  return { ...nas, name: knownName(agent, m, lang) };
}
