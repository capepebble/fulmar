import { describe, expect, test } from "vitest";
import nextConfig from "../../next.config";

describe("les en-têtes de toutes les réponses", () => {
  test("la console ne s'affiche dans le cadre d'aucune page, et ne dit pas ce qui la sert", async () => {
    const rules = (await nextConfig.headers?.()) ?? [];
    const all = rules.find((r) => r.source === "/:path*");
    const by = Object.fromEntries(
      (all?.headers ?? []).map((h) => [h.key.toLowerCase(), h.value]),
    );
    expect(by["x-frame-options"]).toBe("DENY");
    expect(by["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(by["content-security-policy"]).toContain("form-action 'self'");
    expect(by["x-content-type-options"]).toBe("nosniff");
    expect(by["referrer-policy"]).toBe("same-origin");
    expect(nextConfig.poweredByHeader).toBe(false);
  });
});
