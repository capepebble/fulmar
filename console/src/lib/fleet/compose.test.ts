import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { mapNas, offlineNas } from "@/lib/agents/map";
import {
  type AgentConfig,
  type AgentReads,
  READ_PATHS,
  type ReadKey,
} from "@/lib/agents/types";
import { composeFleet } from "./compose";
import { nasState } from "./state";

const AGENTS_DIR = join(__dirname, "..", "agents", "__fixtures__", "essai");

function reads(): AgentReads {
  return Object.fromEntries(
    (Object.keys(READ_PATHS) as ReadKey[]).map((k) => {
      const file = `${READ_PATHS[k].slice(1).replace(/[/?=&]/g, "_")}.json`;
      const env = JSON.parse(readFileSync(join(AGENTS_DIR, file), "utf8"));
      return [k, { ok: true, fetchedAt: env.fetched_at, data: env.data }];
    }),
  ) as AgentReads;
}

const NOW = new Date("2026-11-21T09:10:00Z");

const agent = (over: Partial<AgentConfig> = {}): AgentConfig => ({
  id: "essai",
  name: "NAS d'essai",
  place: "Salon",
  url: "http://127.0.0.1:18765",
  tokenEnv: "T",
  ...over,
});

function compose(a: AgentConfig, nas: ReturnType<typeof mapNas>) {
  return composeFleet({ agents: [a], agentNas: new Map([[a.id, nas]]) });
}

/** Un agent d'avant l'historique : `metrics.history` lui est inconnu (404). */
function readsWithoutHistory(): AgentReads {
  return {
    ...reads(),
    "metrics.history": {
      ok: false,
      status: 404,
      reason: {
        en: "404 : Opération inconnue : metrics.history",
        fr: "404 : Opération inconnue : metrics.history",
      },
    },
  };
}

describe("composition du parc", () => {
  test("l'agent tient son historique : ses constantes", () => {
    const readAt = new Date("2026-11-09T15:27:00Z");
    const [nas] = compose(
      agent(),
      mapNas(agent(), reads(), readAt, "Europe/Paris", "fr"),
    );
    expect(nas.agentHistory).toBe(true);
    expect(nas.vitals).toMatchObject({
      source: "agent",
      cpu: 9,
      ram: 24,
      temp: 40,
      netBps: 154646,
    });
  });

  test("agent sans historique : ses constantes du moment, état des contrôles", () => {
    const a = agent();
    const [nas] = compose(
      a,
      mapNas(a, readsWithoutHistory(), NOW, "Europe/Paris", "fr"),
    );
    expect(nas.agentHistory).toBe(false);
    expect(nas.vitals).toMatchObject({ source: "agent", cpu: 9, ram: 24 });
    expect(nas.agent.kind).toBe("ok");
    expect(nas.checks).toHaveLength(48);
    expect(nasState(nas)).toBe("failed");
  });

  test("agent injoignable : hors ligne", () => {
    const a = agent();
    const [nas] = compose(a, offlineNas(a, "agent injoignable", "down", "fr"));
    expect(nasState(nas)).toBe("offline");
  });

  test("l'ordre de agents.json, sans les NAS que l'agent n'a pas rendus", () => {
    const a = agent({ id: "a" });
    const b = agent({ id: "b" });
    const c = agent({ id: "c" });
    const fleet = composeFleet({
      agents: [c, a, b],
      agentNas: new Map([
        ["a", offlineNas(a, "x", "down", "fr")],
        ["c", offlineNas(c, "x", "down", "fr")],
      ]),
    });
    expect(fleet.map((n) => n.id)).toEqual(["c", "a"]);
  });

  test("un 401 de l'agent donne Accès refusé, pas injoignable", () => {
    const a = agent();
    const denied = Object.fromEntries(
      (Object.keys(READ_PATHS) as ReadKey[]).map((k) => [
        k,
        {
          ok: false,
          status: 401,
          reason: { en: "401: unauthorized", fr: "401 : jeton refusé" },
        },
      ]),
    ) as AgentReads;
    const [nas] = compose(a, mapNas(a, denied, NOW, "Europe/Paris", "fr"));
    expect(nas.agent).toEqual({
      kind: "denied",
      reason: "401 : jeton refusé",
      lastReadAt: null,
    });
    expect(nasState(nas)).toBe("denied");
  });
});
