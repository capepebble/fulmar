import { describe, expect, test } from "vitest";
import { makeCheck, makeNas } from "@/test/nas";
import { parked, parkedCounts } from "./parked";

// Les filtres de « À faire » (2026-12-21) : ce qui est en pause (« Plus tard ») et ce qu'on ne
// suit plus (« Ignorés »), pour que rien de ce qu'on a écarté ne disparaisse sans trace.

describe("ce qu'on a écarté de « À faire »", () => {
  const paused = makeCheck({
    id: "disks.health",
    title: "Disk health",
    status: "warning",
    followed: false,
    snoozed: { until: "2027-03-01T00:00:00.000Z", note: "en mars" },
  });
  const a = makeNas({
    id: "a",
    name: "Atelier",
    checks: [
      paused,
      makeCheck({
        id: "access.firewall",
        title: "Firewall",
        status: "failed",
        followed: false,
      }),
      makeCheck({ id: "ups.configured", title: "UPS", status: "ok" }),
    ],
  });
  const b = makeNas({
    id: "b",
    name: "Bureau",
    checks: [
      makeCheck({
        id: "shares.recycle_bin",
        title: "Recycle bin",
        status: "warning",
        followed: false,
      }),
    ],
  });

  test("« Plus tard » : les contrôles en pause, avec leur échéance et leur note, la plus proche d'abord", () => {
    expect(parked([a, b], []).later).toEqual([
      {
        nas: a,
        checkId: "disks.health",
        title: "Disk health",
        level: "warning",
        until: "2027-03-01T00:00:00.000Z",
        note: "en mars",
      },
    ]);
  });

  test("un disque mis de côté seul a sa ligne, et le contrôle n'est pas compté deux fois (2026-12-23)", () => {
    const wear = (over: object) =>
      makeNas({
        id: "c",
        name: "Cave",
        checks: [
          makeCheck({
            id: "storage.disk_wear",
            title: "Disks that weaken",
            status: "failed",
            ...over,
          }),
        ],
      });
    const until = "2027-01-23T00:00:00.000Z";
    const item = (name: string, kind: "ignored" | "later") => ({
      name,
      kind,
      level: "failed" as const,
      until: kind === "later" ? until : null,
      note: "",
    });
    // Un disque sur deux : le contrôle compte toujours pour l'autre.
    const one = wear({
      items: ["Drive 1: 4 cable errors"],
      itemsAside: [item("Drive 7", "later")],
    });
    expect(parked([one], []).later).toMatchObject([
      { checkId: "storage.disk_wear", item: "Drive 7", level: "failed", until },
    ]);
    expect(parkedCounts(one)).toEqual({ later: 1, ignored: 0 });
    // Tous : le hub met le contrôle entier de côté, les lignes restent celles des disques.
    const all = wear({
      items: ["Drive 1: 4 cable errors", "Drive 7: 15 uncorrectable sectors"],
      itemsAside: [item("Drive 1", "ignored"), item("Drive 7", "later")],
      followed: false,
      snoozed: { until, note: "" },
    });
    const seen = parked([all], []);
    expect(seen.later.map((r) => r.item)).toEqual(["Drive 7"]);
    expect(seen.ignored.map((r) => [r.scope, r.item])).toEqual([
      ["c", "Drive 1"],
    ]);
    expect(parkedCounts(all)).toEqual({ later: 1, ignored: 1 });
  });

  test("« Ignorés » : une ligne par règle, sur un NAS ou sur tout le parc, avec ce qu'elle cache", () => {
    const { ignored } = parked(
      [a, b],
      [
        { scope: "a", checkId: "access.firewall" },
        { scope: "*", checkId: "shares.recycle_bin" },
      ],
    );
    expect(ignored).toEqual([
      {
        scope: "a",
        nasName: "Atelier",
        checkId: "access.firewall",
        title: "Firewall",
        hidden: 1,
      },
      {
        scope: "*",
        nasName: null,
        checkId: "shares.recycle_bin",
        title: "Recycle bin",
        hidden: 1,
      },
    ]);
  });
});
