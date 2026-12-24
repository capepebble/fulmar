import { describe, expect, it } from "vitest";
import { hashPassword, passwordProblem, verifyPassword } from "./password";

describe("mot de passe", () => {
  it("se vérifie par son empreinte scrypt, jamais en clair", async () => {
    const stored = await hashPassword("un mot de passe solide");
    expect(stored.startsWith("scrypt$")).toBe(true);
    expect(stored).not.toContain("solide");
    expect(await verifyPassword("un mot de passe solide", stored)).toBe(true);
    expect(await verifyPassword("un mot de passe faux!", stored)).toBe(false);
  });

  it("refuse une empreinte illisible sans lever", async () => {
    expect(await verifyPassword("x", "n'importe quoi")).toBe(false);
  });

  it("exige douze caractères et la même saisie deux fois", () => {
    const short = passwordProblem("court", "court");
    expect(short?.error.fr).toMatch(/12 caractères/);
    expect(short?.error.en).toMatch(/12 characters/);
    // La page mène au champ à corriger.
    expect(short?.field).toBe("password");
    const other = passwordProblem("assez long ici", "assez long là");
    expect(other?.error.fr).toMatch(/identiques/);
    expect(other?.field).toBe("confirm");
    expect(passwordProblem("assez long ici", "assez long ici")).toBeNull();
  });
});
