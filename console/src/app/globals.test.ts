import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

// La construction (Lightning CSS) pose elle-même la version de Safari. Écrite à la main à côté de
// la règle standard, elle la remplaçait : plus aucun flou dans Chrome ni Firefox, et le texte
// traversait le menu « ··· » (vu le 2026-12-22).
test("le flou s'écrit sans préfixe : la construction ajoute celui de Safari", () => {
  const css = readFileSync(new URL("./globals.css", import.meta.url), "utf8");
  expect(css).toContain("backdrop-filter: blur(");
  expect(css).not.toContain("-webkit-backdrop-filter");
});
