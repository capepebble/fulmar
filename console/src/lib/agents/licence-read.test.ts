import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";

// Une lecture ratée (le hub redémarre, ou tarde) ne dit pas « Gratuit » à un compte Pro : la
// dernière licence lue vaut encore, et sans elle on n'affirme rien (essai du 2026-12-23).
const dir = mkdtempSync(join(tmpdir(), "licence-"));
writeFileSync(join(dir, "console-token"), "x");
writeFileSync(join(dir, "fleet.json"), JSON.stringify({ hub: true, nas: [] }));
process.env.NAS_CONSOLE_AGENT_URL = "http://agent:8765";
process.env.NAS_CONSOLE_AGENT_TOKEN_FILE = join(dir, "console-token");

vi.mock("react", async (real) => ({
  ...(await real<typeof import("react")>()),
  cache: <T>(read: T) => read,
}));

const { licenceStatus, forgetLicence } = await import("./setup");
const { hubReadiness } = await import("./rights");

function hub(status: number, body: unknown = {}) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      status === 204
        ? new Response(null, { status })
        : Response.json(body, { status }),
    ),
  );
}

afterEach(() => vi.unstubAllGlobals());

test("tant que le hub n'a rien dit, l'abonnement est inconnu", async () => {
  hub(503);
  expect(await licenceStatus()).toBeNull();
  expect(await hubReadiness()).toBeNull();
});

test("une lecture ratée garde la dernière licence, jusqu'à ce qu'elle soit retirée", async () => {
  hub(200, { active: true, plan: "pro", granted: [], waiting: [] });
  expect((await hubReadiness())?.tier).toBe("pro");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new TypeError("fetch failed");
    }),
  );
  expect((await hubReadiness())?.tier).toBe("pro");
  hub(204);
  await forgetLicence();
  hub(503);
  expect(await licenceStatus()).toBeNull();
});

test("un hub sans licence reste gratuit", async () => {
  hub(200, { active: false });
  expect((await hubReadiness())?.tier).toBe("free");
});
