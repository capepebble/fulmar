import { describe, expect, test } from "vitest";
import { makeCheck, makeNas } from "@/test/nas";
import { parked } from "./parked";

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
