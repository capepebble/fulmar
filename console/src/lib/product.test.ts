import { describe, expect, it } from "vitest";
import { MADE_WITH_URL, SOURCE_URL } from "./product";

describe("le produit", () => {
  it("le bilan du mois mène au site avec le repère de provenance « rapport »", () => {
    const url = new URL(MADE_WITH_URL);
    expect(url.origin).toBe("https://fulmar.watch");
    // Le site n'accepte que des minuscules, chiffres et tirets (site/src/waitlist.ts, normalizeSource).
    expect(url.searchParams.get("source")).toMatch(/^[a-z0-9][a-z0-9-]{0,31}$/);
    expect(url.searchParams.get("source")).toBe("rapport");
  });

  it("le code source de cette version est celui de son étiquette", () => {
    expect(SOURCE_URL).toMatch(
      /^https:\/\/github\.com\/capepebble\/fulmar\/tree\/v\d+\.\d+\.\d+$/,
    );
  });
});
