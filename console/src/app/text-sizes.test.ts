import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

// L'échelle du texte tient dans les jetons de `globals.css` : une taille écrite à la main, et la
// hiérarchie se perd de nouveau (vingt tailles relevées le 2026-12-21).

const SRC = join(__dirname, "..");
const files = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter(
  (f) => f.endsWith(".tsx") || f.endsWith(".css"),
);

test("aucune taille de texte hors de l'échelle", () => {
  const strays = files.flatMap((f) =>
    [
      ...readFileSync(join(SRC, f), "utf8").matchAll(
        /text-\[[\d.]+(?:px|rem|em)\]|font-size:\s*[\d.]+|\btext-(?:xs|sm|base|lg|xl|\dxl)\b/g,
      ),
    ].map((m) => `${f} : ${m[0]}`),
  );
  expect(strays).toEqual([]);
});
