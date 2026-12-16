import { describe, expect, test } from "vitest";
import {
  programReason,
  programRows,
  programSentence,
  versionOf,
} from "./program";

const A = "a".repeat(64);
const B = "b".repeat(64);

function row(over: Record<string, unknown> = {}) {
  return {
    nas: "abcd1234",
    running: { n: 3001, r: A },
    target: { version: "0.3.2", n: 3002, r: B },
    state: "behind",
    reason: null,
    keys: false,
    ...over,
  };
}

describe("le programme des NAS, tel que le hub le rend", () => {
  test("lit chaque NAS et écarte ce qui n'a pas la bonne forme", () => {
    const rows = programRows({
      members: [
        row(),
        row({ nas: "NOT-HEX", state: "behind" }),
        row({ nas: "ffff0000", state: "weird" }),
        row({ nas: "eeee0000", running: null, target: null, state: "unknown" }),
      ],
    });
    expect(rows.map((r) => r.nas)).toEqual(["abcd1234", "eeee0000"]);
    expect(rows[0]).toMatchObject({
      state: "behind",
      running: { n: 3001, r: A },
      target: { version: "0.3.2", n: 3002, r: B },
      keys: false,
    });
    expect(rows[1].running).toBeNull();
    expect(programRows(null)).toEqual([]);
  });

  test("dit la version d'un numéro", () => {
    expect(versionOf(3002)).toBe("0.3.2");
    expect(versionOf(1012003)).toBe("1.12.3");
  });

  test("résume en une phrase, en français et en anglais", () => {
    const behind = programRows({ members: [row(), row({ nas: "ffff0000" })] });
    expect(programSentence(behind, "fr")).toBe(
      "2 NAS peuvent passer à la version 0.3.2, signée par Cape Pebble.",
    );
    expect(programSentence(behind, "en")).toBe(
      "2 NAS can move to version 0.3.2, signed by Cape Pebble.",
    );
    const current = programRows({
      members: [row({ state: "current", running: { n: 3002, r: B } })],
    });
    expect(programSentence(current, "fr")).toBe(
      "Le NAS a la dernière version de Fulmar (0.3.2).",
    );
    expect(programSentence([], "fr")).toBe("Aucun NAS relié par sa tâche.");
  });

  test("dit pourquoi un NAS a refusé", () => {
    expect(programReason("older", "fr")).toContain("plus ancienne");
    expect(programReason("order-signature", "en")).toContain("passkey");
    expect(programReason("zzz", "fr")).toContain("zzz");
  });
});
