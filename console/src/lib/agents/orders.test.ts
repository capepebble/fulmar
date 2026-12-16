import { describe, expect, it } from "vitest";
import {
  ORDER_REASONS,
  orderRows,
  prepared,
  reasonText,
  submitted,
} from "./orders";

// Les ordres signés dans la console (conception 2026-12-11-ecritures-ordre-signe, section 9) :
// chaque raison se dit en anglais et en français, jamais en code brut.

describe("les raisons d'un refus ou d'un échec", () => {
  it("ont chacune leurs deux langues", () => {
    for (const [code, texts] of Object.entries(ORDER_REASONS)) {
      expect(texts.en, code).not.toBe("");
      expect(texts.fr, code).not.toBe("");
      expect(texts.fr, code).not.toMatch(/^\d{3}/);
    }
  });

  it("disent l'horloge décalée en clair", () => {
    expect(reasonText("time", "fr")).toBe(
      "L'horloge du NAS est décalée de plus de cinq minutes, ou l'ordre a expiré",
    );
    expect(reasonText("time", "en")).toContain("NAS clock");
  });

  it("gardent la précision après les deux-points", () => {
    expect(reasonText("not_offered:TextEditor", "fr")).toBe(
      "Synology ne propose pas cette version à ce NAS (TextEditor)",
    );
    expect(reasonText("warning:4556:Hyper Backup is running", "en")).toBe(
      "DSM warns before the action (4556: Hyper Backup is running)",
    );
    expect(reasonText("blocked:Not enough space", "fr")).toBe(
      "DSM refuse l'action : Not enough space",
    );
  });

  it("disent une raison inconnue sans la cacher", () => {
    expect(reasonText("strange", "fr")).toBe("Raison inconnue (strange)");
  });
});

describe("les réponses du hub", () => {
  it("lisent un ordre préparé", () => {
    const got = prepared({
      order: '{"act":"dsm.update"}',
      challenge: "abc",
      plan: [{ nas: "abcd1234", args: "7.2.2-72806 Update 3" }],
      refused: [{ nas: "ffff0000", reason: "not_allowed" }],
    });
    expect(got).toEqual({
      order: '{"act":"dsm.update"}',
      challenge: "abc",
      plan: [{ nas: "abcd1234", args: "7.2.2-72806 Update 3" }],
      refused: [{ nas: "ffff0000", reason: "not_allowed" }],
    });
    expect(
      prepared({ order: null, challenge: null, plan: [], refused: [] })?.order,
    ).toBeNull();
    expect(prepared({ nope: 1 })).toBeNull();
  });

  it("lisent un ordre envoyé", () => {
    expect(
      submitted({ id: "0d".repeat(32), queued: ["abcd1234"], refused: [] }),
    ).toEqual({ id: "0d".repeat(32), queued: ["abcd1234"], refused: [] });
    expect(submitted({ id: 3 })).toBeNull();
  });

  it("lisent les ordres d'un NAS", () => {
    const rows = orderRows(
      {
        orders: [
          {
            id: "0d".repeat(32),
            act: "access.close",
            created: 1_800_000_000,
            targets: [
              { nas: "abcd1234", state: "done", code: null, detail: "closed" },
              { nas: "ffff0000", state: "queued", code: null, detail: null },
            ],
          },
        ],
      },
      "abcd1234",
    );
    expect(rows).toEqual([
      {
        id: "0d".repeat(32),
        act: "access.close",
        at: new Date(1_800_000_000_000).toISOString(),
        state: "done",
        code: null,
        detail: "closed",
      },
    ]);
  });
});

describe("refus de licence (actions payantes)", () => {
  it("dit chaque raison du jeton en mots", () => {
    expect(reasonText("licence", "fr")).toMatch(/Perso ou Pro/);
    expect(reasonText("licence:nas", "fr")).toMatch(/place/);
    expect(reasonText("licence:time", "fr")).toMatch(/expiré/);
    expect(reasonText("licence:time", "en")).toMatch(/expired/);
  });
});
