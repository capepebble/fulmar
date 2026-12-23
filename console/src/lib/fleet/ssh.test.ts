import { describe, expect, test } from "vitest";
import { sshView } from "./ssh";

// La carte « SSH » de l'onglet Sécurité (conception 2026-12-22-ouvrir-ssh, section 6).
const NOW = new Date("2026-12-22T20:00:00Z");
const at = (minutes: number) =>
  new Date(NOW.getTime() + minutes * 60_000).toISOString();

describe("l'état de SSH, d'un mot", () => {
  test("illisible, fermé, ouvert dans DSM", () => {
    expect(sshView(null, NOW).kind).toBe("unknown");
    expect(sshView({ open: null, port: 22, closesAt: null }, NOW).kind).toBe(
      "unknown",
    );
    expect(sshView({ open: false, port: 22, closesAt: null }, NOW).kind).toBe(
      "closed",
    );
    expect(sshView({ open: true, port: 22, closesAt: null }, NOW).kind).toBe(
      "open",
    );
  });

  test("ouvert pour un temps : les minutes qui restent, arrondies au-dessus", () => {
    const ssh = { open: true, port: 22, closesAt: at(41.2) };
    expect(sshView(ssh, NOW)).toEqual({ kind: "timed", left: 42 });
    expect(sshView({ ...ssh, closesAt: at(0.3) }, NOW)).toEqual({
      kind: "timed",
      left: 1,
    });
  });

  test("l'heure passée : le NAS referme ; dix minutes après, il aurait dû", () => {
    const ssh = { open: true, port: 22, closesAt: at(-3) };
    expect(sshView(ssh, NOW)).toEqual({ kind: "timed", left: 0 });
    expect(sshView({ ...ssh, closesAt: at(-11) }, NOW)).toEqual({
      kind: "late",
    });
  });
});
