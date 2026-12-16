import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Passkey } from "./webauthn";
import { keyPrefix, rawKey, writerKeys } from "./writer-keys";

// Les clés d'accès qui peuvent signer un ordre, au format de la ligne K du texte collé
// (conception 2026-12-11-ecritures-ordre-signe, section 5) : ES256 et Ed25519, quatre au plus.

function passkey(
  type: "ec" | "ed25519" | "rsa",
  created: string,
  origin = "https://console.test:3410",
): Passkey {
  const pair =
    type === "ec"
      ? generateKeyPairSync("ec", { namedCurve: "P-256" })
      : type === "ed25519"
        ? generateKeyPairSync("ed25519")
        : generateKeyPairSync("rsa", { modulusLength: 2048 });
  const spki = pair.publicKey.export({ type: "spki", format: "der" });
  return {
    id: `id-${created}`,
    publicKey: Buffer.from(spki).toString("base64url"),
    alg: type === "ec" ? -7 : type === "ed25519" ? -8 : -257,
    counter: 0,
    rpId: new URL(origin).hostname,
    origin,
    name: "Mac",
    created,
  };
}

describe("writerKeys", () => {
  it("writes ES256 as its 64 raw bytes and Ed25519 as its 32", () => {
    const es = passkey("ec", "2026-12-01");
    const ed = passkey("ed25519", "2026-12-02");
    const [first, second] = writerKeys([es, ed]);
    const [alg, origin, raw] = first.split(" ");
    expect([alg, origin]).toEqual(["ed25519", "https://console.test:3410"]);
    expect(raw).toHaveLength(43);
    expect(second.split(" ")[0]).toBe("es256");
    expect(second.split(" ")[2]).toHaveLength(86);
    expect(rawKey(es)?.length).toBe(64);
  });

  it("leaves out RS256 keys and consoles without HTTPS", () => {
    expect(writerKeys([passkey("rsa", "2026-12-01")])).toEqual([]);
    expect(
      writerKeys([passkey("ec", "2026-12-01", "http://localhost:3410")]),
    ).toEqual([]);
  });

  it("keeps the four most recent", () => {
    const keys = ["01", "02", "03", "04", "05"].map((d) =>
      passkey("ec", `2026-12-${d}`),
    );
    const kept = writerKeys(keys);
    expect(kept).toHaveLength(4);
    expect(kept).not.toContain(writerKeys([keys[0]])[0]);
  });

  it("shows the same first sixteen characters as the verify page", () => {
    const es = passkey("ec", "2026-12-01");
    expect(keyPrefix(es)).toBe(writerKeys([es])[0].split(" ")[2].slice(0, 16));
    expect(keyPrefix(passkey("rsa", "2026-12-01"))).toBeNull();
  });
});
