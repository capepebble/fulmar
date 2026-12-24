import { describe, expect, test } from "vitest";
import { makeCheck, makeNas, makeVolume } from "@/test/nas";
import { boardItem, stateGroup } from "./board";

describe("la vue du parc", () => {
  test("quatre groupes d'état, du rouge au vert", () => {
    expect(stateGroup("failed")).toBe("failed");
    expect(stateGroup("warning")).toBe("watch");
    expect(stateGroup("unknown")).toBe("watch");
    expect(stateGroup("pending")).toBe("watch");
    expect(stateGroup("offline")).toBe("unreachable");
    expect(stateGroup("agent_down")).toBe("unreachable");
    expect(stateGroup("denied")).toBe("unreachable");
    expect(stateGroup("ok")).toBe("ok");
  });

  const NOW = new Date("2026-11-21T21:00:00.000Z");
  const item = (over: Parameters<typeof makeNas>[0]) =>
    boardItem(makeNas(over), "fr", NOW, "Europe/Paris");

  test("une ligne dit le problème principal en clair, et combien d'autres", () => {
    const row = item({
      id: "essai",
      checks: [
        makeCheck({
          id: "a",
          status: "warning",
          observed: "SSH ouvert. Port 22.",
        }),
        makeCheck({
          id: "b",
          status: "failed",
          observed: "Pare-feu coupé. Tout le réseau entre.",
        }),
      ],
    });
    expect(row).toMatchObject({
      state: "failed",
      group: "failed",
      rank: 1,
      trouble: "Pare-feu coupé",
      more: "et 1 autre point",
    });
  });

  test("un NAS sans point : tout va bien", () => {
    expect(item({ checks: [makeCheck({ status: "ok" })] })).toMatchObject({
      trouble: "Tout va bien",
      more: "",
    });
  });

  test("un contrôle ignoré n'est pas le problème principal", () => {
    const row = item({
      checks: [
        makeCheck({ status: "failed", observed: "Coupé.", followed: false }),
      ],
    });
    expect(row.trouble).toBe("Tout va bien");
  });

  test("un NAS muet dit depuis quand, sans répéter son nom", () => {
    const row = item({
      name: "Entrepôt",
      agent: {
        kind: "down",
        lastReadAt: "2026-11-21T19:09:00.000Z",
        reason: "",
      },
    });
    expect(row.group).toBe("unreachable");
    expect(row.trouble).toBe("Ne répond plus depuis 20:09");
  });

  test("un NAS jamais relié ne se dit pas en panne", () => {
    const row = item({ agent: { kind: "unlinked" }, checks: [] });
    expect(row.trouble).toBe("Pas encore relié");
    expect(row.group).toBe("watch");
  });

  test("la place libre du volume le plus rempli", () => {
    const TB = 1024 ** 4;
    const row = item({
      volumes: [
        makeVolume({ pct: 83, totalBytes: 16 * TB, usedBytes: 13.3 * TB }),
      ],
    });
    expect(row).toMatchObject({ volume: 83, free: "2,7 To libres" });
  });
});
