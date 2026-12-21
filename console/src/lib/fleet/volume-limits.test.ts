import { describe, expect, test } from "vitest";
import { gbFromTb, limitsBody, tbFromGb } from "./volume-limits";

// Les seuils d'un volume se tapent en To (1 To = 1024 Go, comme DSM) et partent au hub en Go.
describe("seuils d'un volume", () => {
  test("To tapés, Go envoyés", () => {
    expect(gbFromTb("5")).toBe(5120);
    expect(gbFromTb("4,5")).toBe(4608);
    expect(gbFromTb(" 0.5 ")).toBe(512);
    expect(gbFromTb("")).toBeNull();
    expect(gbFromTb("abc")).toBe("invalid");
    expect(gbFromTb("-2")).toBe("invalid");
    expect(tbFromGb(4608, "fr")).toBe("4,5");
    expect(tbFromGb(5120, "en")).toBe("5");
    expect(tbFromGb(null, "fr")).toBe("");
  });

  test("un volume sans seuil n'est pas envoyé ; le rouge reste sous le jaune", () => {
    expect(
      limitsBody({
        "/volume1": { warning: "12", failure: "3" },
        "/volume2": { warning: "", failure: "" },
      }),
    ).toEqual({
      ok: true,
      volumes: {
        "/volume1": { warning_free_gb: 12288, failure_free_gb: 3072 },
      },
    });
    expect(limitsBody({ "/volume1": { warning: "2", failure: "3" } })).toEqual({
      ok: false,
      path: "/volume1",
    });
    expect(limitsBody({ "/volume1": { warning: "x", failure: "" } })).toEqual({
      ok: false,
      path: "/volume1",
    });
  });
});
