import { describe, expect, it } from "vitest";
import { setupProblem } from "./setup-errors";

describe("refus du hub", () => {
  it("garde le texte de l'agent, en anglais, pour un code inconnu", () => {
    const texts = setupProblem({
      status: 418,
      code: "teapot",
      detail: "I am a teapot.",
    });
    expect(texts.en).toBe("I am a teapot.");
    expect(texts.fr).toBe("L'agent a refusé cette demande (418).");
  });

  it("n'affiche jamais un corps qui n'est pas un texte", () => {
    const texts = setupProblem({ status: 500, detail: { x: 1 } });
    expect(texts.en).toBe("The agent refused this request (500).");
    expect(texts.fr).toBe("L'agent a refusé cette demande (500).");
  });

  it("dit les refus du parc du hub", () => {
    expect(setupProblem({ status: 409, code: "fleet_full" }).en).toMatch(
      /NAS_AGENT_FLEET_MAX/,
    );
    expect(setupProblem({ status: 404, code: "not_found" }).en).toBe(
      "This hub does not follow this NAS.",
    );
    expect(
      setupProblem({ status: 503, code: "deposit_certificate_missing" }).fr,
    ).toMatch(/certificat/);
    // Nom ou adresse refusés par l'agent (validation de la requête) : sans le détail technique.
    expect(
      setupProblem({ status: 422, detail: [{ loc: ["body", "deposit"] }] }).fr,
    ).toBe("Le nom ou l'adresse de dépôt n'est pas valide.");
  });

  it("ne parle plus de mot de passe ni de DSM injoignable", () => {
    for (const code of ["login_failed", "otp_required", "dsm_unreachable"]) {
      const texts = setupProblem({ status: 400, code });
      expect(texts.fr).toBe("L'agent a refusé cette demande (400).");
    }
  });
});
