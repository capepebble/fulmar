import { describe, expect, it } from "vitest";
import { agentProblem } from "./problems";

describe("refus de l'API d'un agent", () => {
  it("garde le code en anglais et le traduit en français", () => {
    expect(agentProblem(403, "forbidden")).toEqual({
      en: "403: forbidden",
      fr: "403 : droit manquant",
    });
    expect(agentProblem(503, "dsm_unreachable")).toEqual({
      en: "503: dsm unreachable",
      fr: "503 : DSM ne répond pas",
    });
  });

  it("dit qu'un NAS qu'on vient de relier attend son premier relevé", () => {
    expect(agentProblem(503, "first_reading").fr).toBe(
      "503 : premier relevé en route",
    );
  });

  it("dit qu'une lecture gardée en mémoire seulement revient au relevé suivant", () => {
    expect(agentProblem(503, "not_kept")).toEqual({
      en: "503: not kept",
      fr: "503 : pas encore relu depuis le redémarrage du hub",
    });
  });

  it("montre un code inconnu tel quel, dans les deux langues", () => {
    expect(agentProblem(418, "teapot_mode")).toEqual({
      en: "418: teapot mode",
      fr: "418 : teapot mode",
    });
  });

  it("traduit chaque refus que le moteur de l'agent peut rendre", () => {
    for (const code of [
      "unauthorized",
      "rate_limited",
      "not_found",
      "invalid_params",
      "unsupported",
      "not_kept",
      "dsm_certificate",
      "dsm_error",
      "internal",
      "not_configured",
    ]) {
      expect(agentProblem(400, code).fr).not.toContain("_");
      // Traduit, pas seulement débarrassé de ses tirets bas.
      expect(agentProblem(400, code).fr).not.toBe(
        `400 : ${code.replace(/_/g, " ")}`,
      );
    }
  });
});
