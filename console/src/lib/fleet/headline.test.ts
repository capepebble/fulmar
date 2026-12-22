import { describe, expect, it } from "vitest";
import { makeCheck, makeNas } from "@/test/nas";
import { demoFleetAt } from "./demo";
import { adviceSteps, headline, todoSentence } from "./headline";
import { fleetIssues } from "./issues";

const NOW = new Date(Date.UTC(2026, 10, 25, 10, 0));

describe("le constat d'un contrôle", () => {
  it("fait un titre de sa première phrase, sans son point", () => {
    expect(
      headline(
        "Quelqu'un essaie des mots de passe. 25 échecs en 24 h.",
        "Connexions",
      ),
    ).toEqual({
      title: "Quelqu'un essaie des mots de passe",
      rest: "25 échecs en 24 h.",
    });
    expect(headline("Pare-feu coupé.", "Pare-feu")).toEqual({
      title: "Pare-feu coupé",
      rest: "",
    });
  });

  it("ne coupe ni un numéro de version ni un nombre", () => {
    expect(
      headline(
        "Update available: DSM 7.4.2-90100. Installed version: DSM 7.4.1.",
        "x",
      ).title,
    ).toBe("Update available: DSM 7.4.2-90100");
    expect(headline("Volume 1 is 84% full, 1.6 TB free.", "x").title).toBe(
      "Volume 1 is 84% full, 1.6 TB free",
    );
  });

  it("se rabat sur le nom du contrôle quand le hub n'a rien écrit", () => {
    expect(headline("", "Pare-feu")).toEqual({ title: "Pare-feu", rest: "" });
  });
});

describe("les étapes d'un conseil", () => {
  it("se séparent quand le conseil est numéroté", () => {
    expect(
      adviceSteps("1. Ouvrir DSM 7.2. 2. Cocher la case. 3. Appliquer."),
    ).toEqual(["Ouvrir DSM 7.2.", "Cocher la case.", "Appliquer."]);
  });

  it("restent une phrase quand il ne l'est pas", () => {
    expect(adviceSteps("Ouvrir Hyper Backup.")).toBeNull();
  });
});

describe("la phrase de « À faire »", () => {
  const nas = (id: string, name: string, over = {}) =>
    makeNas({ id, name, ...over });

  it("compte, puis dit par quoi commencer", () => {
    const fleet = [
      nas("a", "Cabinet", {
        checks: [
          makeCheck({
            id: "backup.last_result",
            category: "backup",
            status: "failed",
          }),
        ],
      }),
    ];
    expect(todoSentence(fleetIssues(fleet, "fr"), "fr")).toBe(
      "1 point sur 1 NAS. Commencez par les sauvegardes.",
    );
    expect(todoSentence(fleetIssues(fleet, "en"), "en")).toBe(
      "1 item on 1 NAS. Start with the backups.",
    );
  });

  it("rassure quand rien n'est en échec", () => {
    const fleet = [
      nas("a", "Cabinet", {
        checks: [
          makeCheck({
            id: "storage.scrubbing",
            category: "storage",
            status: "warning",
          }),
        ],
      }),
    ];
    expect(todoSentence(fleetIssues(fleet, "fr"), "fr")).toBe(
      "1 point sur 1 NAS. Rien d'urgent.",
    );
  });

  it("commence par le NAS qui se tait", () => {
    expect(todoSentence(fleetIssues(demoFleetAt(NOW, "fr"), "fr"), "fr")).toBe(
      "18 points sur 3 NAS. Commencez par Entrepôt, qui ne répond plus.",
    );
  });
});

describe("les titres du parc de démonstration", () => {
  it("disent le problème, court, dans chaque langue", () => {
    for (const lang of ["fr", "en"] as const) {
      const issues = fleetIssues(demoFleetAt(NOW, lang), lang);
      for (const i of issues) {
        expect(i.title.length, i.title).toBeLessThanOrEqual(80);
        if (i.checkId) expect(i.about, i.title).toBeTruthy();
      }
    }
    const fr = fleetIssues(demoFleetAt(NOW, "fr"), "fr").map((i) => i.title);
    expect(fr).toContain("Pare-feu coupé");
    expect(fr).toContain("1 sauvegarde sur 2 en retard");
    expect(fr).toContain("Volume 1 rempli à 83 %, 2,7 To libres");
    expect(fr).toContain("Un certificat expire dans 21 jours");
  });
});
