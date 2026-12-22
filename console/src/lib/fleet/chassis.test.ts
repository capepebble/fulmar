import { describe, expect, test } from "vitest";
import { makeNas } from "@/test/nas";
import { bayCount, front } from "./chassis";
import type { Disk } from "./types";

const disk = (bay: number, over: Partial<Disk> = {}): Disk => ({
  bay,
  healthy: true,
  size: "4 To",
  temp: 38,
  smart: "normal",
  status: "normal",
  device: `sata${bay}`,
  model: null,
  hours: null,
  sizeBytes: null,
  ...over,
});

describe("le châssis d'un NAS", () => {
  test.each([
    ["DS124", 1],
    ["DS224+", 2],
    ["DS420+", 4],
    ["DS620slim", 6],
    ["DS723+", 2],
    ["DS923+", 4],
    ["DS1019+", 5],
    ["DS1621+", 6],
    ["DS1821+", 8],
    ["DS1823xs+", 8],
    ["DS2422+", 12],
    ["DS3622xs+", 12],
    ["RS822+", 4],
    ["RS1221+", 8],
    ["RS1619xs+", 4],
    ["RS2423RP+II", 12],
    ["RS2821RP+", 16],
    ["RS11626xs+", 20],
  ])("%s : %i baies", (model, count) => {
    expect(bayCount(model)).toBe(count);
  });

  test("un modèle inconnu n'a pas de nombre de baies", () => {
    for (const m of ["", "–", "VirtualDSM", "DS9923+", "HD6500"])
      expect(bayCount(m)).toBeNull();
  });

  test("chaque disque à sa baie, les autres vides", () => {
    const nas = makeNas({
      model: "DS923+",
      disks: [disk(2), disk(4, { healthy: false })],
    });
    expect(front(nas, true)).toEqual({
      bays: [null, "ok", null, "crit"],
      rack: false,
      perRow: 4,
    });
  });

  test("un NAS qui ne répond plus : ses disques, sans leur état", () => {
    const nas = makeNas({ model: "DS224+", disks: [disk(1), disk(2)] });
    expect(front(nas, false).bays).toEqual(["off", "off"]);
  });

  test("ni le cache M.2 ni une unité d'extension ne prennent une baie", () => {
    const nas = makeNas({
      model: "DS923+",
      disks: [disk(1), disk(2, { slot: "m2" }), disk(3, { slot: "unit" })],
    });
    expect(front(nas, true).bays).toEqual(["ok", null, null, null]);
  });

  test("modèle absent de la table : les disques lus, rien d'inventé", () => {
    const nas = makeNas({ model: "XX99", disks: [disk(1), disk(2), disk(3)] });
    expect(front(nas, true).bays).toEqual(["ok", "ok", "ok"]);
  });

  test("les grands modèles se dessinent en rangées", () => {
    expect(front(makeNas({ model: "RS1221+" }), true)).toMatchObject({
      rack: true,
      perRow: 4,
    });
    expect(front(makeNas({ model: "DS2422+" }), true).perRow).toBe(6);
  });
});
