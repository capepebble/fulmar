import { expect, test } from "vitest";
import { makeNas } from "@/test/nas";
import { silence } from "./silent";

const now = new Date("2026-12-22T07:36:00.000Z");
const down = (lastReadAt: string | null) =>
  makeNas({
    name: "Entrepôt",
    agent: { kind: "down", reason: "agent injoignable", lastReadAt },
  });

test("un NAS muet : depuis quand, son dernier relevé, quoi vérifier dans l'ordre", () => {
  const said = silence(
    down("2026-12-22T03:24:00.000Z"),
    now,
    "Europe/Paris",
    "fr",
  );
  expect(said?.title).toBe("Entrepôt ne répond plus depuis 4:24");
  expect(said?.last).toBe("Dernier relevé aujourd'hui, 4:24, il y a 4 h 12.");
  expect(said?.steps).toHaveLength(3);
  expect(said?.steps[0]).toContain("allumé");
  expect(said?.steps[2]).toContain("« Fulmar »");
});

test("jamais lu depuis que la console tourne : aucune heure inventée", () => {
  const said = silence(down(null), now, "Europe/Paris", "en");
  expect(said?.title).toBe("Entrepôt does not answer");
  expect(said?.last).toBeNull();
});

test("un NAS qui répond n'a rien à dire", () => {
  expect(silence(makeNas(), now, "Europe/Paris", "fr")).toBeNull();
});
