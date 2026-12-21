import { describe, expect, test } from "vitest";
import { makeCheck, makeNas } from "@/test/nas";
import {
  activeSnooze,
  applySnooze,
  cleanNote,
  situationKey,
  untilFrom,
} from "./snooze";

// « Plus tard » (2026-12-21) : une ligne de « À faire » mise en pause jusqu'à une date ; elle
// revient d'elle-même à l'échéance, et tout de suite si la situation change (un état qui empire,
// un sujet de plus), pour qu'une pause ne cache jamais ce qu'on n'a pas vu.

const NOW = new Date("2026-12-21T10:00:00Z");
const disk = (status: "failed" | "warning", items: string[]) =>
  makeCheck({ id: "disks.health", status, items });

describe("la situation d'un contrôle", () => {
  test("les sujets en cause comptent, pas leurs valeurs", () => {
    expect(situationKey(disk("warning", ["/volume1: 83.4 %"]))).toBe(
      situationKey(disk("warning", ["/volume1: 84.1 %"])),
    );
    expect(
      situationKey(disk("warning", ["nas.example.com : expire dans 21 jours"])),
    ).toBe(
      situationKey(disk("warning", ["nas.example.com : expire dans 9 jours"])),
    );
  });

  test("un état qui change ou un sujet de plus, c'est une autre situation", () => {
    const one = situationKey(disk("warning", ["Disk 2: degraded"]));
    expect(situationKey(disk("failed", ["Disk 2: degraded"]))).not.toBe(one);
    expect(
      situationKey(disk("warning", ["Disk 2: degraded", "Disk 3: degraded"])),
    ).not.toBe(one);
  });
});

test("la mémoire n'en garde que l'empreinte, jamais les sujets", () => {
  const key = situationKey(
    disk("warning", ["nas.client.example: expires in 9 days"]),
  );
  expect(key).toMatch(/^[0-9a-f]{64}$/);
  expect(key).not.toContain("client");
});

describe("une pause", () => {
  const rule = {
    nasId: "n1",
    checkId: "disks.health",
    until: "2027-03-01T00:00:00Z",
    note: "pas de budget avant mars",
    key: situationKey(disk("warning", ["Disk 2: degraded"])),
  };

  test("tient tant que l'échéance n'est pas passée et que la situation est la même", () => {
    expect(
      activeSnooze([rule], "n1", disk("warning", ["Disk 2: degraded"]), NOW),
    ).toEqual(rule);
  });

  test("tombe à l'échéance, si la situation change, ou sur un autre NAS", () => {
    const check = disk("warning", ["Disk 2: degraded"]);
    expect(
      activeSnooze([rule], "n1", check, new Date("2027-03-02T00:00:00Z")),
    ).toBeNull();
    expect(
      activeSnooze([rule], "n1", disk("failed", ["Disk 2: degraded"]), NOW),
    ).toBeNull();
    expect(activeSnooze([rule], "n2", check, NOW)).toBeNull();
  });

  test("un contrôle en pause ne compte plus, et garde son échéance et sa note", () => {
    const nas = applySnooze(
      makeNas({
        id: "n1",
        checks: [
          disk("warning", ["Disk 2: degraded"]),
          makeCheck({ id: "ups.configured" }),
        ],
      }),
      [rule],
      NOW,
    );
    const [paused, other] = nas.checks;
    expect(paused.followed).toBe(false);
    expect(paused.snoozed).toEqual({ until: rule.until, note: rule.note });
    expect(other.followed).not.toBe(false);
    expect(other.snoozed).toBeUndefined();
  });
});

describe("l'échéance choisie", () => {
  test("une semaine, un mois, trois mois", () => {
    expect(untilFrom("1w", NOW)).toBe("2026-12-28T10:00:00.000Z");
    expect(untilFrom("1m", NOW)).toBe("2027-01-21T10:00:00.000Z");
    expect(untilFrom("3m", NOW)).toBe("2027-03-21T10:00:00.000Z");
  });

  test("une date : au matin de ce jour, ni passée ni à plus d'un an", () => {
    expect(untilFrom("2027-03-01", NOW)).toBe("2027-03-01T00:00:00.000Z");
    expect(untilFrom("2026-12-21", NOW)).toBeNull();
    expect(untilFrom("2028-01-01", NOW)).toBeNull();
    expect(untilFrom("demain", NOW)).toBeNull();
  });
});

test("la note : courte, sans caractère de contrôle", () => {
  expect(cleanNote("  pas de budget\navant mars  ")).toBe(
    "pas de budget avant mars",
  );
  expect(cleanNote("x".repeat(300))).toHaveLength(140);
});
