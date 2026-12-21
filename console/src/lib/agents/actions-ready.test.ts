import { describe, expect, test } from "vitest";
import { actionsReadiness, nasRights } from "./actions-ready";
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

// Retour d'essai du 2026-12-17 : « je ne comprends pas si j'ai l'option Pro et si je peux écrire ». Un
// mot pour le hub (gratuit, Perso, Pro) et un mot par NAS (lecture seule, lecture et écriture,
// écriture en attente), les mêmes partout, avec ce qui manque.
describe("droits du hub et de chaque NAS", () => {
  test("gratuit : tout en lecture seule, l'abonnement manque", () => {
    const r = actionsReadiness({ licence: null, writers: 1, nas, allow: {} });
    expect(r.tier).toBe("free");
    expect(r.writable).toBe(0);
    expect(nasRights(r, "aaaaaaaa")).toEqual({
      mode: "read",
      allow: [],
      missing: "plan",
    });
  });

  test("Pro, clé, un NAS autorisé : il écrit, l'autre reste en lecture seule", () => {
    const r = actionsReadiness({
      licence: licence({ plan: "pro" }),
      writers: 1,
      nas,
      allow: { aaaaaaaa: ["dsm.update", "packages.update"] },
    });
    expect(r.tier).toBe("pro");
    expect(r.writable).toBe(1);
    expect(nasRights(r, "aaaaaaaa")).toEqual({
      mode: "write",
      allow: ["dsm.update", "packages.update"],
      missing: null,
    });
    expect(nasRights(r, "bbbbbbbb")).toEqual({
      mode: "read",
      allow: [],
      missing: "text",
    });
  });

  test("un texte qui permet, sans clé qui signe : écriture en attente de la clé", () => {
    const r = actionsReadiness({
      licence: licence({ plan: "perso" }),
      writers: 0,
      nas,
      allow: { aaaaaaaa: ["access.close"] },
    });
    expect(r.tier).toBe("perso");
    expect(r.writable).toBe(0);
    expect(nasRights(r, "aaaaaaaa")).toMatchObject({
      mode: "held",
      missing: "key",
    });
  });

  test("un texte qui permet, abonnement retiré : en attente de l'abonnement", () => {
    const r = actionsReadiness({
      licence: null,
      writers: 1,
      nas,
      allow: { aaaaaaaa: ["access.close"] },
    });
    expect(nasRights(r, "aaaaaaaa")).toMatchObject({
      mode: "held",
      missing: "plan",
    });
  });

  test("un NAS sans place dans l'abonnement : en attente d'une place", () => {
    const r = actionsReadiness({
      licence: licence({ waiting: ["aaaaaaaa"] }),
      writers: 1,
      nas,
      allow: { aaaaaaaa: ["dsm.update"] },
    });
    expect(nasRights(r, "aaaaaaaa")).toMatchObject({
      mode: "held",
      missing: "place",
    });
  });

  test("un NAS que le hub ne connaît pas est en lecture seule", () =>
    expect(
      nasRights(
        actionsReadiness({ licence: licence(), writers: 1, nas, allow: {} }),
        "cccccccc",
      ).mode,
    ).toBe("read"));
});
