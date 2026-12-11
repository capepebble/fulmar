import { describe, expect, it } from "vitest";
import {
  accessError,
  demoAccess,
  mapAccess,
  rightsWords,
  scopeWords,
  tokenName,
} from "./access";

// La forme de agent.access (conception 2026-11-26-carte-sur-table), telle que la rend l'agent
// au jeton de la console du projet, depuis le bloc 1 du 2026-12-08 : le NAS se lit par son
// releveur, sans compte de DSM ni écriture.
const ACCESS = {
  agent_version: "0.9.0",
  link: "releveur",
  reads: { "system:read": 12, "storage:read": 6, "backup:read": 4 },
  tokens: [
    {
      id: "abcd1234",
      label: "console-projet",
      scopes: ["devices:pair", "system:read"],
      networks: ["172.29.54.0/24"],
      created_at: "2026-11-20T10:00:00+00:00",
      expires_at: "2027-11-20T10:00:00+00:00",
      last_used_at: "2026-11-26T09:58:00+00:00",
    },
    {
      id: "efgh5678",
      label: "claude-mcp\u0007",
      scopes: ["system:read"],
      networks: [],
      created_at: "2026-11-21T10:00:00+00:00",
      expires_at: "2027-02-19T10:00:00+00:00",
      last_used_at: null,
    },
    { id: "bad", label: "x" },
  ],
  tokens_others: 0,
  phones: 2,
  outbound: [
    { to: "www.synology.com", why: "synology_advisories" },
    { to: "api.nasrelay.com", why: "phones_relay" },
    { to: "evil.example", why: "exfiltrate" },
  ],
  fleet_members: null,
  journal_ok: true,
  journal_all: true,
  journal: [
    {
      ts: "2026-11-26T09:58:00+00:00",
      channel: "rest",
      op: "system.info",
      outcome: "ok",
      token: "console-projet",
    },
    { ts: "2026-11-26T09:57:00+00:00", channel: "?", outcome: "nope" },
  ],
};

describe("mapAccess", () => {
  it("reads the table and drops what it does not recognise", () => {
    const view = mapAccess(ACCESS);
    expect(view.link).toBe("releveur");
    expect(view.reads).toEqual([
      { scope: "system:read", count: 12 },
      { scope: "storage:read", count: 6 },
      { scope: "backup:read", count: 4 },
    ]);
    expect(view.tokens.map((t) => t.id)).toEqual(["abcd1234", "efgh5678"]);
    // Un nom venu de l'agent : une donnée, ses caractères de contrôle effacés.
    expect(view.tokens[1].label).toBe("claude-mcp");
    expect(view.tokens[0].isConsole).toBe(true);
    expect(view.outbound).toEqual([
      { to: "www.synology.com", why: "synology_advisories" },
      { to: "api.nasrelay.com", why: "phones_relay" },
    ]);
    expect(view.phones).toBe(2);
    expect(view.fleetMembers).toBeNull();
    expect(view.journal).toHaveLength(1);
    expect(view.journal[0]).toMatchObject({ op: "system.info", outcome: "ok" });
  });

  it("never takes an unknown way of reading the NAS at its word", () => {
    expect(mapAccess({ ...ACCESS, link: "password" }).link).toBe("none");
    expect(mapAccess(null).link).toBe("none");
    expect(mapAccess(null).tokens).toEqual([]);
  });
});

describe("words", () => {
  it("says each right and each token plainly", () => {
    expect(scopeWords("devices:pair", "fr")).toBe("appairer des téléphones");
    expect(scopeWords("made:up", "fr")).toBe("made:up");
    expect(tokenName("console-projet", "fr")).toBe("Console du projet");
    expect(tokenName("claude-mcp", "fr")).toBe("claude-mcp");
    expect(
      rightsWords(["audit:checks", "system:read", "devices:pair"], "fr"),
    ).toBe("lit contrôles, système · peut appairer des téléphones");
  });

  it("keeps quiet about the rights that wrote in DSM, held by an older token", () => {
    expect(
      rightsWords(["system:read", "dsm:update", "access:close"], "en"),
    ).toBe("reads system");
  });

  it("explains an old agent and a missing right", () => {
    expect(accessError(404, "x", "fr").kind).toBe("old");
    expect(accessError(403, "x", "fr").kind).toBe("denied");
    expect(accessError(undefined, "injoignable", "fr")).toEqual({
      kind: "down",
      reason: "injoignable",
    });
  });
});

describe("demoAccess", () => {
  it("is an example of a NAS linked by its task, without any gesture", () => {
    const view = demoAccess("fr");
    expect(view.demo).toBe(true);
    expect(view.link).toBe("releveur");
    expect(view.tokens.length).toBeGreaterThan(0);
  });
});
