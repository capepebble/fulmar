import { describe, expect, test } from "vitest";
import { actionsReadiness } from "./actions-ready";
import type { LicenceState } from "./licence";
import { hubLine, MODE_LABEL, TIER_LABEL } from "./rights-words";

const pro: LicenceState = {
  active: true,
  label: "Bureau",
  plan: "pro",
  nasLimit: 25,
  granted: [],
  waiting: [],
  until: null,
  valid: true,
  program: null,
  error: null,
  version: null,
  latest: null,
  newer: false,
};
const nas = [
  { id: "aaaaaaaa", name: "Bureau" },
  { id: "bbbbbbbb", name: "Maison" },
  { id: "cccccccc", name: "Papa" },
];

describe("les mots des droits, les mêmes partout", () => {
  test("l'abonnement et le droit d'un NAS d'un mot", () => {
    expect(TIER_LABEL.free.fr).toBe("Gratuit");
    expect(TIER_LABEL.pro.fr).toBe("Pro");
    expect(MODE_LABEL.read.fr).toBe("Lecture seule");
    expect(MODE_LABEL.write.fr).toBe("Lecture et écriture");
    expect(MODE_LABEL.held.fr).toBe("Écriture en attente");
  });

  test("gratuit : lecture seule sur tous les NAS", () =>
    expect(
      hubLine(actionsReadiness({ licence: null, writers: 1, nas, allow: {} }))
        .fr,
    ).toBe("Lecture seule sur tous vos NAS"));

  test("Pro sans NAS autorisé : lecture seule pour l'instant, et ce qui reste", () =>
    expect(
      hubLine(actionsReadiness({ licence: pro, writers: 0, nas, allow: {} }))
        .fr,
    ).toBe("Lecture seule pour l'instant : encore 2 étapes"));

  test("Pro et un NAS autorisé : écriture sur 1 NAS sur 3", () => {
    const r = actionsReadiness({
      licence: pro,
      writers: 1,
      nas,
      allow: { aaaaaaaa: ["dsm.update"] },
    });
    expect(hubLine(r)).toEqual({
      en: "Write on 1 of 3 NAS",
      fr: "Écriture sur 1 NAS sur 3",
    });
  });
});
