import { expect, test, vi } from "vitest";

// Construite sans agent à côté d'elle, l'image ne doit pas figer « pas d'agent dans ce projet » :
// jusqu'à la 0.2.5, /setup renvoyait vers / (qui renvoyait vers /setup) et /nas/add disait que la
// console n'avait pas d'agent (défaut trouvé le 2026-12-03). L'état se lit à la requête, donc
// après `connection()`, y compris quand l'environnement ne nomme aucun agent.
const order: string[] = [];

vi.mock("next/server", () => ({
  connection: async () => {
    order.push("connection");
    // À la construction, `connection()` ne rend jamais la main ; à la requête, l'agent est là.
    process.env.NAS_CONSOLE_AGENT_URL = "http://agent:8765";
    process.env.NAS_CONSOLE_AGENT_TOKEN_FILE = "/nonexistent/console-token";
  },
}));

delete process.env.NAS_CONSOLE_AGENT_URL;
delete process.env.NAS_CONSOLE_AGENT_TOKEN_FILE;

const { localSetupStatus } = await import("./setup");

test("l'état de l'installation se lit à la requête, jamais à la construction", async () => {
  const status = await localSetupStatus();
  expect(order).toEqual(["connection"]);
  expect(status.kind).toBe("unreachable");
});
