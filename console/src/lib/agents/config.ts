import "server-only";

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { plainLabel } from "./releveur";
import type { AgentConfig } from "./types";

// Liste des agents : console/data/agents.json, ignoré par git (adresses et noms des NAS des
// clients n'entrent jamais dans le dépôt). Les jetons sont dans l'environnement, jamais ici.

export function agentsFile(): string {
  return (
    process.env.NAS_CONSOLE_AGENTS_FILE ??
    join(process.cwd(), "data", "agents.json")
  );
}

function isAgent(value: unknown): value is AgentConfig {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  // Les autres clés sont ignorées, dont les champs abandonnés des anciens fichiers
  // (`beszelSystem`, jusqu'au 2026-11-28).
  return ["id", "name", "place", "url", "tokenEnv"].every(
    (k) => typeof v[k] === "string" && v[k] !== "",
  );
}

/** L'agent du projet du moteur : même projet Compose, jeton écrit par l'agent lui-même. */
import { LOCAL_AGENT_ID } from "./config-ids";

export { LOCAL_AGENT_ID };

export function localAgent(): AgentConfig | null {
  const url = process.env.NAS_CONSOLE_AGENT_URL?.trim();
  const tokenFile = process.env.NAS_CONSOLE_AGENT_TOKEN_FILE?.trim();
  if (!url || !tokenFile) return null;
  return {
    id: LOCAL_AGENT_ID,
    name: process.env.NAS_CONSOLE_AGENT_NAME?.trim() || "Ce NAS",
    place: process.env.NAS_CONSOLE_AGENT_PLACE?.trim() ?? "",
    url: url.replace(/\/+$/, ""),
    tokenEnv: "",
    tokenFile,
    autoName: !process.env.NAS_CONSOLE_AGENT_NAME?.trim(),
  };
}

/** Le jeton d'un agent : dans son fichier, ou dans sa variable d'environnement. */
export function agentToken(agent: AgentConfig): string | undefined {
  if (agent.tokenFile) {
    try {
      return (
        readFileSync(
          /*turbopackIgnore: true*/ agent.tokenFile,
          "utf8",
        ).trim() || undefined
      );
    } catch {
      return undefined;
    }
  }
  return process.env[agent.tokenEnv] || undefined;
}

/** D'où vient le jeton, pour dire pourquoi il manque. */
export function tokenSource(agent: AgentConfig): string {
  return agent.tokenFile
    ? `fichier ${agent.tokenFile}`
    : `variable ${agent.tokenEnv}`;
}

/** Un NAS du hub (conception 2026-11-26-parc-du-moteur, bloc 1 du 2026-12-08) : relié par le
 * releveur, il n'a ni adresse ni port, c'est lui qui dépose ; l'agent du projet le sert sous
 * /nas/<id>, avec son propre jeton, sous le nom et le lieu donnés à l'ajout. */
export interface FleetMember {
  kind: "releveur";
  id: string;
  name: string;
  place: string;
  addedAt: string;
}

const MEMBER_ID = /^[0-9a-f]{8}$/;

interface Manifest {
  hub: boolean;
  members: FleetMember[];
}

function member(raw: unknown): FleetMember[] {
  const v = (raw ?? {}) as Record<string, unknown>;
  if (typeof v.id !== "string" || !MEMBER_ID.test(v.id)) return [];
  const addedAt = typeof v.added_at === "string" ? v.added_at : "";
  // Un NAS ajouté par mot de passe avant le bloc 1 : le hub ne le sert plus.
  if (v.kind !== "releveur") return [];
  if (typeof v.name !== "string" || !v.name || !plainLabel(v.name)) return [];
  const place =
    typeof v.place === "string" && plainLabel(v.place) ? v.place : "";
  return [{ kind: "releveur", id: v.id, name: v.name, place, addedAt }];
}

/** `fleet.json`, que l'agent tient à côté du jeton de la console : les NAS ajoutés (un agent
 * arrêté les laisse dans le parc, dits injoignables), et s'il est un hub sans DSM. */
function manifest(local = localAgent()): Manifest {
  const none = { hub: false, members: [] };
  if (!local?.tokenFile) return none;
  const file = join(dirname(local.tokenFile), "fleet.json");
  if (!existsSync(/*turbopackIgnore: true*/ file)) return none;
  try {
    const parsed = JSON.parse(
      readFileSync(/*turbopackIgnore: true*/ file, "utf8"),
    ) as { hub?: unknown; nas?: unknown };
    return {
      hub: parsed.hub === true,
      members: Array.isArray(parsed.nas) ? parsed.nas.flatMap(member) : [],
    };
  } catch (error) {
    console.error(`Console : ${file} illisible`, error);
    return none;
  }
}

export function fleetMembers(local = localAgent()): FleetMember[] {
  return manifest(local).members;
}

/** L'agent du projet est un hub sans DSM : sa racine n'est pas un NAS. */
export function isHub(local = localAgent()): boolean {
  return manifest(local).hub;
}

/** Le NAS ajouté vu comme un agent : l'adresse de l'agent du projet suivie de /nas/<id>. */
export function memberAgent(
  local: AgentConfig,
  member: FleetMember,
): AgentConfig {
  return {
    id: member.id,
    name: member.name,
    place: member.place,
    url: `${local.url}/nas/${member.id}`,
    tokenEnv: "",
    tokenFile: join(dirname(local.tokenFile ?? ""), "nas", member.id),
    autoName: false,
    member: true,
    releveur: true,
  };
}

export function loadAgents(): AgentConfig[] {
  const local = localAgent();
  const fleet = local ? manifest(local) : { hub: false, members: [] };
  const members = local ? fleet.members.map((m) => memberAgent(local, m)) : [];
  // Un hub sans DSM ne se liste pas lui-même : il ne lit aucun NAS à sa racine.
  const fromHub = local ? (fleet.hub ? members : [local, ...members]) : [];
  const ids = new Set(fromHub.map((a) => a.id));
  return [...fromHub, ...fileAgents().filter((a) => !ids.has(a.id))];
}

function fileAgents(): AgentConfig[] {
  const file = agentsFile();
  // Fichier lu à l'exécution, hors du suivi des fichiers de la compilation.
  if (!existsSync(/*turbopackIgnore: true*/ file)) return [];
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(/*turbopackIgnore: true*/ file, "utf8"),
    );
    const list = Array.isArray(parsed) ? parsed : [];
    const agents = list.filter(isAgent);
    if (agents.length !== list.length) {
      console.error(
        `Console : ${list.length - agents.length} entrée(s) invalide(s) ignorée(s) dans ${file}`,
      );
    }
    return agents.map((a) => ({
      ...a,
      url: a.url.replace(/\/+$/, ""),
    }));
  } catch (error) {
    console.error(`Console : ${file} illisible`, error);
    return [];
  }
}

/** Les NAS fictifs s'affichent sans agent, ou à côté des agents si NAS_CONSOLE_DEMO=1. Un hub
 * qui n'a encore aucun NAS montre un parc vide : des NAS fictifs y feraient croire à un parc. */
export function demoEnabled(agents: AgentConfig[], hub = isHub()): boolean {
  return (agents.length === 0 && !hub) || process.env.NAS_CONSOLE_DEMO === "1";
}
