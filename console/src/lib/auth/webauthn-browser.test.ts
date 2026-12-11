import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { fromB64url, passkeysPossible, toB64url } from "./webauthn-browser";

describe("base64url du navigateur", () => {
  it("se lit comme celui du serveur, dans les deux sens", () => {
    for (const n of [0, 1, 2, 3, 31, 32, 33, 64, 65]) {
      const bytes = randomBytes(n);
      const text = toB64url(
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + n),
      );
      expect(text).toBe(bytes.toString("base64url"));
      expect(Buffer.from(fromB64url(text)).equals(bytes)).toBe(true);
    }
  });

  it("sans navigateur, pas de clé d'accès", () => {
    expect(passkeysPossible()).toBe(false);
  });
});
