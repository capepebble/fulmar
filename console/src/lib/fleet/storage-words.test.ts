import { describe, expect, test } from "vitest";
import { storageStatus } from "./storage-words";

describe("l'état d'un volume ou d'un groupe, tel que DSM l'écrit", () => {
  test("ses codes se disent en mots, comme dans les contrôles", () => {
    expect(storageStatus("degrade", "fr")).toBe("dégradé");
    expect(storageStatus("degraded", "en")).toBe("degraded");
    expect(storageStatus("crash", "fr")).toBe("en panne");
    expect(storageStatus("repairing", "fr")).toBe("en réparation");
    expect(storageStatus("expanding", "fr")).toBe("en agrandissement");
    expect(storageStatus("background_scrubbing", "fr")).toBe(
      "nettoyage des données en cours",
    );
    expect(storageStatus("read_only", "en")).toBe("read-only");
    expect(storageStatus("almost_full", "fr")).toBe("volume presque plein");
  });

  test("un code inconnu reste tel quel : jamais « normal » par défaut", () => {
    expect(storageStatus("something_new", "fr")).toBe("something_new");
  });
});
