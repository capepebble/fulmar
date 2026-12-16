import { describe, expect, it } from "vitest";
import { licenceState } from "./licence";

describe("licenceState", () => {
  it("lit l'état d'une licence active", () => {
    const got = licenceState({
      active: true,
      label: "Bureau",
      plan: "pro",
      nas_limit: 5,
      granted: ["aaaa0001"],
      waiting: ["aaaa0002"],
      until: "2026-12-26T10:00:00+00:00",
      valid: true,
      program: { version: "0.4.0", r: "a".repeat(64) },
      checked_at: null,
      error: null,
      version: "0.4.0",
      latest: "0.4.1",
      newer: true,
    });
    expect(got).toEqual({
      active: true,
      label: "Bureau",
      plan: "pro",
      nasLimit: 5,
      granted: ["aaaa0001"],
      waiting: ["aaaa0002"],
      until: "2026-12-26T10:00:00+00:00",
      valid: true,
      program: { version: "0.4.0", r: "a".repeat(64) },
      error: null,
      version: "0.4.0",
      latest: "0.4.1",
      newer: true,
    });
  });

  it("ne dit pas « plus récent » sans version lisible", () => {
    const got = licenceState({
      active: true,
      latest: "0.4.1; rm",
      newer: true,
    });
    expect(got?.latest).toBeNull();
    expect(got?.newer).toBe(false);
  });

  it("ne garde rien d'étrange", () => {
    const got = licenceState({
      active: true,
      plan: "gold",
      granted: ["../x", 3],
      program: { r: "x" },
    });
    expect(got?.plan).toBeNull();
    expect(got?.granted).toEqual([]);
    expect(got?.program).toBeNull();
  });

  it("sans licence", () => {
    expect(licenceState({ active: false })?.active).toBe(false);
    expect(licenceState("nope")).toBeNull();
  });
});
