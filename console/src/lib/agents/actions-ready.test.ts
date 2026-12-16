import { describe, expect, test } from "vitest";
import { actionsReadiness } from "./actions-ready";
import type { LicenceState } from "./licence";

const licence = (over: Partial<LicenceState> = {}): LicenceState => ({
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
  ...over,
});

const nas = [
  { id: "aaaaaaaa", name: "Bureau" },
  { id: "bbbbbbbb", name: "Maison" },
];

describe("où en sont les actions", () => {
  test("rien de fait : l'abonnement d'abord", () => {
    const r = actionsReadiness({ licence: null, writers: 0, nas, allow: {} });
    expect(r.next).toBe("plan");
    expect(r.ready).toBe(false);
    expect(r.left).toBe(3);
    expect(r.plan.done).toBe(false);
  });

  test("un hub sans service de licence n'a pas d'abonnement", () =>
    expect(
      actionsReadiness({
        licence: licence({ active: false, plan: null }),
        writers: 1,
        nas,
        allow: {},
      }).next,
    ).toBe("plan"));

  test("abonnement pris, pas de clé qui signe : la clé ensuite", () => {
    const r = actionsReadiness({
      licence: licence(),
      writers: 0,
      nas,
      allow: {},
    });
    expect(r.plan).toEqual({ done: true, name: "Pro", used: 0, limit: 25 });
    expect(r.next).toBe("key");
    expect(r.left).toBe(2);
  });

  test("abonnement et clé, aucun NAS autorisé : le texte d'un NAS", () => {
    const r = actionsReadiness({
      licence: licence(),
      writers: 2,
      nas,
      allow: { aaaaaaaa: [] },
    });
    expect(r.key).toEqual({ done: true, count: 2 });
    expect(r.next).toBe("nas");
    expect(r.left).toBe(1);
    expect(r.nas.map((n) => n.state)).toEqual(["read-only", "read-only"]);
  });

  test("un NAS autorisé suffit : prêt, et le reste se voit NAS par NAS", () => {
    const r = actionsReadiness({
      licence: licence({ granted: ["aaaaaaaa"], waiting: ["bbbbbbbb"] }),
      writers: 1,
      nas,
      allow: {
        aaaaaaaa: ["dsm.update", "packages.update"],
        bbbbbbbb: ["access.close"],
      },
    });
    expect(r.ready).toBe(true);
    expect(r.next).toBeNull();
    expect(r.left).toBe(0);
    expect(r.plan.used).toBe(1);
    expect(r.nas).toEqual([
      {
        id: "aaaaaaaa",
        name: "Bureau",
        allow: ["dsm.update", "packages.update"],
        state: "ready",
      },
      {
        id: "bbbbbbbb",
        name: "Maison",
        allow: ["access.close"],
        state: "waiting",
      },
    ]);
  });

  test("un texte qui permet, sans abonnement : pas prêt, l'abonnement manque", () => {
    const r = actionsReadiness({
      licence: null,
      writers: 1,
      nas,
      allow: { aaaaaaaa: ["dsm.update"] },
    });
    expect(r.ready).toBe(false);
    expect(r.next).toBe("plan");
    expect(r.left).toBe(1);
    expect(r.nas[0]?.state).toBe("ready");
  });

  test("aucun NAS dans le parc : l'étape des NAS reste à faire", () => {
    const r = actionsReadiness({
      licence: licence(),
      writers: 1,
      nas: [],
      allow: {},
    });
    expect(r.next).toBe("nas");
    expect(r.ready).toBe(false);
  });
});
