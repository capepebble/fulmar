import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { openMemory } from "@/lib/store/memory";
import { makeCheck, makeNas } from "@/test/nas";
import { situationKey } from "./snooze";

// « Ignorer » et « Plus tard » vivent au hub (revue du 2026-12-21, étape 3) : le téléphone et les
// alertes les suivent. La mémoire de la console ne sert plus qu'aux NAS que le hub ne tient pas
// (démonstration, agents d'un fichier), et les choix faits avant y sont portés d'eux-mêmes.

const store = {
  memory: openMemory(join(mkdtempSync(join(tmpdir(), "aside-")), "m.db")),
};
const hub = {
  everywhere: [] as string[],
  nas: {} as Record<string, { ignored: string[] }>,
};
const calls: string[] = [];
let up = true;
const down = { ok: false as const, error: { en: "down", fr: "muet" } };

vi.mock("@/lib/store/memory", async (original) => ({
  ...(await original<typeof import("@/lib/store/memory")>()),
  memory: () => store.memory,
}));
vi.mock("@/lib/agents/config", () => ({
  isHub: () => true,
  fleetMembers: () => [{ id: "aaaaaaaa" }, { id: "bbbbbbbb" }],
}));
vi.mock("@/lib/agents/read", () => ({
  dropReads: (ids: string[] | null) => calls.push(`drop ${ids ?? "*"}`),
}));
vi.mock("@/lib/agents/setup", () => ({
  readAside: async () => hub,
  saveIgnored: async (scope: string, checkId: string, ignored: boolean) => {
    calls.push(`${ignored ? "ignore" : "follow"} ${scope} ${checkId}`);
    return up ? { ok: true } : down;
  },
  saveLater: async (
    id: string,
    checkId: string,
    until: string,
    note: string,
  ) => {
    calls.push(`later ${id} ${checkId} ${until.slice(0, 10)} ${note}`);
    return up ? { ok: true } : down;
  },
  endLater: async (id: string, checkId: string) => {
    calls.push(`resume ${id} ${checkId}`);
    return up ? { ok: true } : down;
  },
}));

const aside = await import("./aside");
const { applyAside, ignoredRules, ignoreCheck, postponeCheck, resumeCheck } =
  aside;

const NOW = new Date("2026-12-22T08:00:00Z");
const UNTIL = "2027-01-22T08:00:00.000Z";
const ssh = makeCheck({ id: "access.ssh", status: "warning", items: ["SSH"] });

beforeEach(() => {
  store.memory = openMemory(
    join(mkdtempSync(join(tmpdir(), "aside-")), "m.db"),
  );
  hub.everywhere = [];
  hub.nas = {};
  calls.length = 0;
  up = true;
});

describe("un NAS du hub", () => {
  test("Ignorer, Plus tard et Reprendre passent par le hub, et la lecture gardée s'oublie", async () => {
    expect((await ignoreCheck("aaaaaaaa", "access.ssh", true)).ok).toBe(true);
    expect((await ignoreCheck("*", "ups.configured", true)).ok).toBe(true);
    expect((await postponeCheck("bbbbbbbb", ssh, UNTIL, "budget")).ok).toBe(
      true,
    );
    expect((await resumeCheck("bbbbbbbb", "access.ssh")).ok).toBe(true);
    expect(calls).toEqual([
      "ignore aaaaaaaa access.ssh",
      "drop aaaaaaaa",
      "ignore * ups.configured",
      "drop *",
      "later bbbbbbbb access.ssh 2027-01-22 budget",
      "drop bbbbbbbb",
      "resume bbbbbbbb access.ssh",
      "drop bbbbbbbb",
    ]);
    expect(store.memory.unfollowed()).toEqual([]);
    expect(store.memory.snoozes()).toEqual([]);
  });

  test("le hub muet : le refus est dit, rien n'est retenu à moitié", async () => {
    up = false;
    const r = await ignoreCheck("aaaaaaaa", "access.ssh", true);
    expect(r).toEqual({ ok: false, reason: { en: "down", fr: "muet" } });
    expect(store.memory.unfollowed()).toEqual([]);
  });

  test("ce que le hub a mis de côté n'est jamais repris par une règle locale", async () => {
    store.memory.setFollow("essai", "ups.configured", false);
    const nas = makeNas({
      id: "aaaaaaaa",
      checks: [{ ...ssh, followed: false }],
    });
    const [seen] = await applyAside([nas], NOW);
    expect(seen.checks[0].followed).toBe(false);
  });
});

describe("les choix gardés par la console avant", () => {
  test("partent au hub une fois, puis quittent la mémoire", async () => {
    store.memory.setFollow("*", "ups.configured", false);
    store.memory.setFollow("aaaaaaaa", "access.ssh", false);
    store.memory.setFollow("essai", "access.ssh", false);
    const held = { nasId: "bbbbbbbb", until: UNTIL, note: "budget" };
    store.memory.setSnooze({
      ...held,
      checkId: "access.ssh",
      key: situationKey(ssh),
    });
    store.memory.setSnooze({ ...held, checkId: "access.telnet", key: "autre" });
    const fleet = [
      makeNas({ id: "aaaaaaaa", checks: [ssh] }),
      makeNas({
        id: "bbbbbbbb",
        checks: [ssh, makeCheck({ id: "access.telnet", status: "failed" })],
      }),
    ];
    const seen = await applyAside(fleet, NOW);
    // Dès cette page, rien ne revient dans « À faire ».
    expect(seen[0].checks[0].followed).toBe(false);
    expect(seen[1].checks[0].snoozed?.note).toBe("budget");
    expect(calls.filter((c) => !c.startsWith("drop")).sort()).toEqual([
      "ignore * ups.configured",
      "ignore aaaaaaaa access.ssh",
      "later bbbbbbbb access.ssh 2027-01-22 budget",
    ]);
    // Restent ceux d'un NAS fictif, et la pause dont la situation a changé.
    expect(store.memory.unfollowed()).toEqual([
      { scope: "essai", checkId: "access.ssh" },
    ]);
    expect(store.memory.snoozes().map((s) => s.checkId)).toEqual([
      "access.telnet",
    ]);
    calls.length = 0;
    await applyAside(fleet, NOW);
    expect(calls).toEqual([]);
  });

  test("restent en mémoire tant que le hub ne les a pas pris", async () => {
    up = false;
    store.memory.setFollow("aaaaaaaa", "access.telnet", false);
    await applyAside([makeNas({ id: "aaaaaaaa", checks: [ssh] })], NOW);
    expect(store.memory.unfollowed()).toHaveLength(1);
  });
});

describe("un NAS que le hub ne tient pas", () => {
  test("ses choix restent dans la console, et suivent ceux de tout le parc", async () => {
    hub.everywhere = ["ups.configured"];
    const ups = makeCheck({ id: "ups.configured", status: "warning" });
    expect((await ignoreCheck("essai", "access.ssh", true)).ok).toBe(true);
    const [seen] = await applyAside(
      [makeNas({ id: "essai", checks: [ssh, ups] })],
      NOW,
    );
    expect(seen.checks.map((c) => c.followed)).toEqual([false, false]);
    expect(calls).toEqual([]);
  });

  test("la liste « Ignorés » réunit le hub et la console", async () => {
    hub.everywhere = ["ups.configured"];
    hub.nas = { aaaaaaaa: { ignored: ["access.ssh"] } };
    store.memory.setFollow("essai", "access.ssh", false);
    store.memory.setFollow("*", "ups.configured", false);
    expect(await ignoredRules()).toEqual([
      { scope: "*", checkId: "ups.configured" },
      { scope: "aaaaaaaa", checkId: "access.ssh" },
      { scope: "essai", checkId: "access.ssh" },
    ]);
  });
});
