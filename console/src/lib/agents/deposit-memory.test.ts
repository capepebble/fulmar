import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  forgetDeposit,
  proposedDeposit,
  rememberDeposit,
} from "./deposit-memory";

const dir = () => mkdtempSync(join(tmpdir(), "fulmar-deposit-"));

describe("l'adresse de dépôt retenue", () => {
  test("rien de retenu : l'adresse tirée de la page", () =>
    expect(proposedDeposit(dir(), null, "nas.local:3420")).toBe(
      "nas.local:3420",
    ));

  test("la dernière adresse employée est proposée au NAS suivant", () => {
    const d = dir();
    rememberDeposit(d, "aaaaaaaa", "100.80.1.2:3420");
    expect(proposedDeposit(d, null, "nas.local:3420")).toBe("100.80.1.2:3420");
    expect(proposedDeposit(d, "bbbbbbbb", "")).toBe("100.80.1.2:3420");
  });

  test("un NAS retrouve la sienne, même si un autre en a pris une autre depuis", () => {
    const d = dir();
    rememberDeposit(d, "aaaaaaaa", "100.80.1.2:3420");
    rememberDeposit(d, "bbbbbbbb", "192.168.1.10:3420");
    expect(proposedDeposit(d, "aaaaaaaa", "")).toBe("100.80.1.2:3420");
    expect(proposedDeposit(d, "bbbbbbbb", "")).toBe("192.168.1.10:3420");
    expect(proposedDeposit(d, null, "")).toBe("192.168.1.10:3420");
  });

  test("un NAS retiré est oublié, la dernière adresse reste", () => {
    const d = dir();
    rememberDeposit(d, "aaaaaaaa", "100.80.1.2:3420");
    forgetDeposit(d, "aaaaaaaa");
    const kept = JSON.parse(readFileSync(join(d, "deposit.json"), "utf8"));
    expect(kept.nas).toEqual({});
    expect(proposedDeposit(d, "aaaaaaaa", "")).toBe("100.80.1.2:3420");
  });

  test("une adresse mal écrite n'est ni retenue ni proposée", () => {
    const d = dir();
    rememberDeposit(d, "aaaaaaaa", "pas une adresse");
    expect(proposedDeposit(d, "aaaaaaaa", "nas.local:3420")).toBe(
      "nas.local:3420",
    );
    writeFileSync(
      join(d, "deposit.json"),
      JSON.stringify({ last: "<script>", nas: { aaaaaaaa: 12 } }),
    );
    expect(proposedDeposit(d, "aaaaaaaa", "nas.local:3420")).toBe(
      "nas.local:3420",
    );
  });

  test("un fichier illisible ne casse rien", () => {
    const d = dir();
    writeFileSync(join(d, "deposit.json"), "{");
    expect(proposedDeposit(d, null, "nas.local:3420")).toBe("nas.local:3420");
    rememberDeposit(d, "aaaaaaaa", "100.80.1.2:3420");
    expect(proposedDeposit(d, null, "")).toBe("100.80.1.2:3420");
  });

  test("le fichier n'est lisible que par la console", () => {
    const d = dir();
    rememberDeposit(d, "aaaaaaaa", "100.80.1.2:3420");
    expect(statSync(join(d, "deposit.json")).mode & 0o777).toBe(0o600);
  });

  test("un identifiant de NAS étrange n'entre pas dans le fichier", () => {
    const d = dir();
    rememberDeposit(d, "__proto__", "100.80.1.2:3420");
    const kept = JSON.parse(readFileSync(join(d, "deposit.json"), "utf8"));
    expect(kept.nas).toEqual({});
    expect(kept.last).toBe("100.80.1.2:3420");
  });
});
