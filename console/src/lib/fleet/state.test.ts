import { describe, expect, it, test } from "vitest";
import { STATE_TONE } from "@/components/ui/tone";
import { makeCheck, makeNas } from "@/test/nas";
import {
  byState,
  checkCounts,
  NAS_STATE_LABEL,
  NAS_STATE_ORDER,
  type NasState,
  nasState,
  sidebarMark,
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
      "unlinked",
      "unknown",
      "pending",
      "ok",
    ]));

  test("un NAS en premier relevé n'est pas hors ligne, et le dit d'un mot", () => {
    const nas = makeNas({ agent: { kind: "pending" }, checks: [] });
    expect(nasState(nas)).toBe("pending");
    expect(NAS_STATE_LABEL.pending.fr).toBe("Premier relevé en cours");
    expect(STATE_TONE.pending).toBe("off");
    expect(sidebarMark("pending", 0)).toEqual({
      kind: "word",
      word: "waiting",
    });
  });

  // « agent_down » n'est plus produit : sans autre source que l'agent, un agent muet donne
  // « Hors ligne ».
  test("le tri suit cet ordre", () => {
    const states: NasState[] = [
      "ok",
      "warning",
      "offline",
      "denied",
      "failed",
      "pending",
      "unlinked",
      "unknown",
    ];
    const make = (s: NasState) => {
      switch (s) {
        case "offline":
          return makeNas({ id: s, agent: agentDown });
        case "pending":
          return makeNas({ id: s, agent: { kind: "pending" } });
        case "unlinked":
          return makeNas({ id: s, agent: { kind: "unlinked" } });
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

  test("agent muet : hors ligne", () =>
    expect(nasState(makeNas({ agent: agentDown }))).toBe("offline"));

  test("ajouté mais jamais relié : ce n'est pas une panne", () => {
    const nas = makeNas({ agent: { kind: "unlinked" }, checks: [] });
    expect(nasState(nas)).toBe("unlinked");
    expect(NAS_STATE_LABEL.unlinked.fr).toBe("Pas encore relié");
    expect(STATE_TONE.unlinked).toBe("off");
    expect(sidebarMark("unlinked", 1)).toEqual({
      kind: "word",
      word: "waiting",
    });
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

describe("la marque d'un NAS dans la barre latérale", () => {
  // Vu le 2026-12-16 : un NAS jamais relié s'affichait en rouge avec « 1 », comme un NAS
  // relié qui aurait une erreur. Hors ligne ne se compte pas et ne se colore pas comme un échec.
  it("un NAS lu montre le nombre de ses points à traiter, ou rien", () => {
    expect(sidebarMark("failed", 18)).toEqual({ kind: "count", n: 18 });
    expect(sidebarMark("warning", 2)).toEqual({ kind: "count", n: 2 });
    expect(sidebarMark("ok", 0)).toBeNull();
  });

  it("un NAS hors ligne le dit en un mot, jamais par un nombre", () => {
    expect(sidebarMark("offline", 1)).toEqual({
      kind: "word",
      word: "offline",
    });
  });

  it("hors ligne n'a pas la teinte d'un échec", () => {
    expect(STATE_TONE.offline).toBe("off");
    expect(STATE_TONE.failed).toBe("crit");
  });
});
