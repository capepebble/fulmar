import { describe, expect, test } from "vitest";
import { makeCheck, makeNas, makeTask } from "@/test/nas";
import { fleetIssues } from "./issues";

const down = (lastReadAt: string | null = null) =>
  ({ kind: "down", reason: "agent injoignable", lastReadAt }) as const;

describe("points à traiter", () => {
  test("l'accessibilité passe avant les échecs, puis gravité, puis ancienneté", () => {
    const fleet = [
      makeNas({
        id: "a",
        checks: [
          makeCheck({ id: "w", status: "warning", severity: "high" }),
          makeCheck({ id: "m", status: "failed", severity: "medium" }),
          makeCheck({ id: "h-new", status: "failed", severity: "high" }),
          makeCheck({ id: "h-old", status: "failed", severity: "high" }),
          makeCheck({ id: "i", status: "failed", severity: "info" }),
          makeCheck({ id: "u", status: "unknown" }),
          makeCheck({ id: "ok" }),
        ],
        seen: {
          "h-new": "2026-11-20T10:00:00Z",
          "h-old": "2026-11-09T10:00:00Z",
        },
      }),
      makeNas({
        id: "denied",
        agent: { kind: "denied", reason: "401", lastReadAt: null },
      }),
      makeNas({ id: "off", agent: down() }),
    ];
    const issues = fleetIssues(fleet, "fr");
    expect(issues.map((i) => [i.nas.id, i.level, i.checkId])).toEqual([
      ["off", "offline", null],
      ["denied", "denied", null],
      ["a", "failed", "h-old"],
      ["a", "failed", "h-new"],
      ["a", "failed", "m"],
      ["a", "warning", "w"],
    ]);
  });

  test("à gravité égale, ce qui peut faire perdre des données d'abord", () => {
    const issues = fleetIssues(
      [
        makeNas({
          checks: [
            makeCheck({ id: "ssh", status: "failed" }),
            makeCheck({ id: "disk", category: "storage", status: "failed" }),
            makeCheck({ id: "copy", category: "backup", status: "failed" }),
          ],
        }),
      ],
      "fr",
    );
    expect(issues.map((i) => i.checkId)).toEqual(["copy", "disk", "ssh"]);
  });

  test("un NAS jamais relié : un geste à finir, après les vraies pannes", () => {
    const issues = fleetIssues(
      [
        makeNas({ id: "new", name: "Bureau", agent: { kind: "unlinked" } }),
        makeNas({ id: "off", agent: down() }),
      ],
      "fr",
    );
    expect(issues.map((i) => i.nas.id)).toEqual(["off", "new"]);
    expect(issues[1]).toMatchObject({
      level: "warning",
      title: "Bureau n'est pas encore relié",
      checkId: null,
    });
  });

  test("textes exacts de l'accessibilité", () => {
    const byId = (id: string, nas: Parameters<typeof makeNas>[0]) =>
      fleetIssues([makeNas({ id, ...nas })], "fr")[0];
    expect(byId("c", { agent: down() })).toMatchObject({
      title: "NAS ne répond plus",
      about: null,
      todo: "Plus aucun relevé de ce NAS. Vérifier le courant et la connexion du site.",
    });
    expect(
      byId("e", { agent: { kind: "denied", reason: "401", lastReadAt: null } }),
    ).toMatchObject({
      title: "L'agent refuse la console",
      todo: "Jeton expiré, révoqué ou adresse non admise : renouveler le jeton de la console.",
    });
  });

  test("hors ligne depuis la dernière lecture de l'agent", () => {
    const [issue] = fleetIssues(
      [makeNas({ agent: down("2026-11-21T08:00:00Z") })],
      "fr",
    );
    expect(issue.since).toEqual({
      label: "depuis",
      at: "2026-11-21T08:00:00Z",
    });
  });

  test("une sauvegarde en échec dit depuis sa dernière réussite", () => {
    const [issue] = fleetIssues(
      [
        makeNas({
          checks: [
            makeCheck({
              id: "backup.last_result",
              category: "backup",
              status: "failed",
              items: ["Essai en échec : failed"],
              advice: "Ouvrir Hyper Backup.",
            }),
          ],
          tasks: [
            makeTask({
              name: "Essai local",
              lastSuccessAt: "2026-11-21T02:00:00.000Z",
            }),
            makeTask({
              name: "Essai en échec",
              result: { status: "failed", text: "x" },
              lastSuccessAt: "2026-11-08T15:57:38.000Z",
            }),
          ],
          seen: { "backup.last_result": "2026-11-09T10:00:00Z" },
        }),
      ],
      "fr",
    );
    expect(issue.since).toEqual({
      label: "depuis",
      at: "2026-11-08T15:57:38.000Z",
    });
    expect(issue.todo).toBe("Ouvrir Hyper Backup.");
  });

  test("les autres points disent vu le, d'après la mémoire", () => {
    const [seen, unseen] = fleetIssues(
      [
        makeNas({
          checks: [
            makeCheck({ id: "a", status: "failed" }),
            makeCheck({ id: "b", status: "failed" }),
          ],
          seen: { a: "2026-11-09T10:00:00Z" },
        }),
      ],
      "fr",
    );
    expect(seen.since).toEqual({ label: "vu le", at: "2026-11-09T10:00:00Z" });
    expect(unseen.since).toBeNull();
  });
});
