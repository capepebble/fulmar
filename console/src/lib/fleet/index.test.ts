import { describe, expect, test, vi } from "vitest";

// Ordre des appels : Next.js exige que la page soit déclarée « à la requête » (`connection()`)
// avant toute lecture qui prend l'heure, sans quoi il le signale à chaque rendu.
const order: string[] = [];

vi.mock("next/server", () => ({
  connection: async () => {
    order.push("connection");
  },
}));

// Aucun agent : le parc de démonstration.
process.env.NAS_CONSOLE_AGENTS_FILE = "/nonexistent/agents.json";

const { getFleet, listNasIds } = await import("./index");

describe("sans agent", () => {
  test("le parc de démonstration, lu à la requête", async () => {
    const fleet = await getFleet("fr");
    expect(order[0]).toBe("connection");
    expect(fleet.length).toBeGreaterThan(0);
    expect(fleet.every((n) => !n.live)).toBe(true);
    expect(new Set(listNasIds())).toEqual(new Set(fleet.map((n) => n.id)));
  });
});
