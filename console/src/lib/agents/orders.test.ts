import { describe, expect, it } from "vitest";
import {
  ORDER_REASONS,
  type OrderRow,
  orderRows,
  outcomeText,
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

describe("l'issue d'un ordre, en mots", () => {
  const row = (
    act: string,
    state: string,
    detail: string | null,
  ): OrderRow => ({ id: "0d", act, at: "", state, code: null, detail });
  const said = (r: OrderRow, lang: "en" | "fr" = "fr") =>
    outcomeText(r, lang, "Europe/Paris");

  it("SSH ouvert pour un temps : jusqu'à quelle heure, et par quel port", () => {
    // 1 800 000 000 : le 15 janvier 2027 à 9 h, à Paris.
    const r = row("access.open", "done", "open:1800000000:6922");
    expect(said(r)).toBe(
      "Ouvert, port 6922 ; le NAS le referme lui-même à 9:00",
    );
    expect(said(r, "en")).toBe(
      "Open, port 6922; the NAS closes it by itself at 9:00 AM",
    );
  });

  it("la suite d'une ouverture se dit aussi", () => {
    expect(said(row("access.open", "done", "closed"))).toBe("Refermé");
    expect(said(row("access.open", "done", "extended"))).toMatch(/Prolongé/);
    expect(said(row("access.open", "done", "stopped"))).toMatch(
      /Refermé avant l'heure/,
    );
    expect(said(row("access.close", "done", "closed"))).toBe("Fermé");
    expect(said(row("access.open", "failed", "still_open"))).toMatch(
      /réessaie chaque minute/,
    );
    expect(said(row("access.open", "failed", "already_open"))).toMatch(
      /déjà ouvert dans DSM/,
    );
  });

  it("les autres issues gardent leurs mots, rien ne se dit de rien", () => {
    expect(said(row("dsm.update", "done", "7.2.2-72806"))).toBe("7.2.2-72806");
    expect(said(row("dsm.update", "expired", null))).toMatch(/pas répondu/);
    expect(said(row("dsm.update", "queued", null))).toBeNull();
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

describe("un NAS qui ne permet pas encore l'action", () => {
  it("la phrase envoie au réglage du NAS, pas à un texte à recoller", () => {
    for (const reason of ["not_allowed", "not_writer"]) {
      expect(reasonText(reason, "fr")).toMatch(/Réglages de ce NAS/);
      expect(reasonText(reason, "fr")).not.toMatch(/remplacez/);
      expect(reasonText(reason, "en")).toMatch(/this NAS's Settings/);
    }
  });
});
