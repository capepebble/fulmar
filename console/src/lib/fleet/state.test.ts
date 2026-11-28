import { describe, expect, test } from "vitest";
import { makeCheck, makeNas } from "@/test/nas";
import {
  byState,
  checkCounts,
  NAS_STATE_LABEL,
  NAS_STATE_ORDER,
  type NasState,
  nasState,
} from "./state";

const agentDown = {
  kind: "down",
  reason: "agent injoignable",
  lastReadAt: null,
} as const;

describe("état d'un NAS", () => {
  test("ordre des états", () =>
    expect(NAS_STATE_ORDER).toEqual([
      "offline",
      "failed",
      "denied",
      "agent_down",
      "warning",
      "unknown",
      "ok",
    ]));

  // « agent_down » n'est plus produit : sans autre source que l'agent, un agent muet donne
  // « Hors ligne ».
  test("le tri suit cet ordre", () => {
    const states: NasState[] = [
      "ok",
      "warning",
      "offline",
      "denied",
      "failed",
      "unknown",
    ];
    const make = (s: NasState) => {
      switch (s) {
        case "offline":
          return makeNas({ id: s, agent: agentDown });
        case "denied":
          return makeNas({
            id: s,
            agent: { kind: "denied", reason: "401", lastReadAt: null },
          });
        case "ok":
          return makeNas({ id: s, checks: [makeCheck()] });
        default:
          return makeNas({
            id: s,
            checks: [
              makeCheck({ status: s as "warning" | "failed" | "unknown" }),
            ],
          });
      }
    };
    const sorted = states.map(make).sort(byState).map(nasState);
    expect(sorted).toEqual(NAS_STATE_ORDER.filter((s) => s !== "agent_down"));
  });

  test("agent muet, ou absent : hors ligne", () => {
    expect(nasState(makeNas({ agent: agentDown }))).toBe("offline");
    expect(nasState(makeNas({ agent: { kind: "none" } }))).toBe("offline");
  });
  test("les contrôles à titre indicatif ne comptent pas", () =>
    expect(
      nasState(
        makeNas({
          checks: [
            makeCheck({ severity: "info", status: "failed" }),
            makeCheck(),
          ],
        }),
      ),
    ).toBe("ok"));
  test("un contrôle inconnu rend le NAS inconnu", () =>
    expect(
      nasState(
        makeNas({ checks: [makeCheck(), makeCheck({ status: "unknown" })] }),
      ),
    ).toBe("unknown"));
  test("libellés", () => {
    expect(NAS_STATE_LABEL.agent_down.fr).toBe("Agent injoignable");
    expect(NAS_STATE_LABEL.agent_down.en).toBe("Agent unreachable");
  });
});

test("comptes des contrôles, les mêmes partout : l'indicatif à part", () =>
  expect(
    checkCounts(
      makeNas({
        checks: [
          makeCheck({ status: "failed" }),
          makeCheck({ id: "b", status: "warning" }),
          makeCheck({ id: "c", status: "warning", severity: "info" }),
          makeCheck({ id: "d" }),
          makeCheck({ id: "e", status: "unknown" }),
        ],
      }),
    ),
  ).toEqual({ failed: 1, warning: 1, ok: 1, unknown: 1, info: 1, muted: 0 }));
