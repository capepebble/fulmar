import { describe, expect, test } from "vitest";
import {
  ago,
  formatPct,
  formatRate,
  formatTemp,
  frenchSpaces,
  plural,
} from "./format";

describe("nombres à la française", () => {
  test("pourcentages, espace fine insécable", () => {
    expect(formatPct(1.06, "fr")).toBe("1\u202f%");
    expect(formatPct(43.71, "fr", 1)).toBe("43,7\u202f%");
    expect(formatPct(null, "fr")).toBe("–");
  });
  test("températures", () => {
    expect(formatTemp(35, "fr")).toBe("35\u202f°C");
    expect(formatTemp(null, "fr")).toBe("–");
  });
  test("débits", () => {
    expect(formatRate(2051, "fr")).toBe("2\u202fKo/s");
    expect(formatRate(1_850_000, "fr")).toBe("1,8\u202fMo/s");
    expect(formatRate(null, "fr")).toBe("–");
  });
  test("durées et accords", () => {
    expect(ago(0, "fr")).toBe("à l'instant");
    expect(ago(4, "fr")).toBe("il y a 4 min");
    expect(ago(192, "fr")).toBe("il y a 3 h 12");
    // Au-delà de deux jours, plus d'heures : « 14 123 h » se lisait mal (2026-12-21).
    expect(ago(47 * 60, "fr")).toBe("il y a 47 h");
    expect(ago(72 * 60 + 21, "fr")).toBe("il y a 3 jours");
    expect(ago(59 * 24 * 60, "fr")).toBe("il y a 59 jours");
    expect(ago(14_123 * 60, "fr")).toBe("il y a 19 mois");
    expect(ago(3 * 365 * 24 * 60, "fr")).toBe("il y a 3 ans");
    expect(ago(400 * 24 * 60 * 2, "fr")).toBe("il y a 2 ans");
    expect(plural(0, "NAS", "NAS", "fr")).toBe("0 NAS");
    expect(plural(1, "contrôle", "contrôles", "fr")).toBe("1 contrôle");
    expect(plural(0, "contrôle", "contrôles", "fr")).toBe("0 contrôle");
  });
});

describe("numbers in English", () => {
  test("percentages, temperatures, rates", () => {
    expect(formatPct(43.71, "en", 1)).toBe("43.7%");
    expect(formatTemp(35, "en")).toBe("35 °C");
    expect(formatRate(1_850_000, "en")).toBe("1.8 MB/s");
  });
  test("durations and plurals", () => {
    expect(ago(0, "en")).toBe("just now");
    expect(ago(4, "en")).toBe("4 min ago");
    expect(ago(192, "en")).toBe("3 h 12 min ago");
    expect(ago(72 * 60 + 21, "en")).toBe("3 days ago");
    expect(ago(14_123 * 60, "en")).toBe("19 months ago");
    expect(ago(13 * 30 * 24 * 60, "en")).toBe("13 months ago");
    expect(ago(3 * 365 * 24 * 60, "en")).toBe("3 years ago");
    expect(plural(0, "check", "checks", "en")).toBe("0 checks");
    expect(plural(1, "check", "checks", "en")).toBe("1 check");
    expect(plural(1200, "check", "checks", "en")).toBe("1,200 checks");
  });
});

describe("espaces du français", () => {
  test("une ligne ne commence jamais par une ponctuation double", () => {
    expect(
      frenchSpaces("Fulmar n'a pas de compte : rien « ici » à 83 %", "fr"),
    ).toBe(
      "Fulmar n'a pas de compte\u00a0: rien «\u00a0ici\u00a0» à 83\u00a0%",
    );
    expect(frenchSpaces("at 83 %: fine", "en")).toBe("at 83 %: fine");
  });
});
