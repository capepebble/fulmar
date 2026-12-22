import { describe, expect, test } from "vitest";
import { readableItem } from "./items";

describe("éléments en cause", () => {
  test("un code de DSM se lit en mots, dans les deux langues", () => {
    expect(readableItem("Essai en échec : failed_checking", "fr")).toMatch(
      /^Essai en échec : échec de la vérification avant sauvegarde/,
    );
    expect(readableItem("Failing test: partial", "en")).toBe(
      "Failing test: partial backup",
    );
    expect(readableItem("ruleDB.Terminal.SSH.sshPortCheck (risk)", "fr")).toBe(
      "Port SSH par défaut (22)",
    );
  });
  test("le reste ne bouge pas", () => {
    expect(readableItem("Volume 1 : 83 %", "fr")).toBe("Volume 1 : 83 %");
    expect(readableItem("photos: made_up", "en")).toBe("photos: made_up");
  });
});
