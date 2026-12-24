import { describe, expect, test } from "vitest";
import { signLabel } from "./passkey-words";

describe("le bouton qui signe", () => {
  test("Touch ID sur un Mac, la clé d'accès ailleurs", () => {
    expect(signLabel("MacIntel", 0, "fr")).toBe("Signer avec Touch ID");
    expect(signLabel("iPhone", 5, "fr")).toBe("Signer avec la clé d'accès");
    expect(signLabel("Win32", 0, "en")).toBe("Sign with your passkey");
    // Un iPad se présente comme un Mac, mais il se touche.
    expect(signLabel("MacIntel", 5, "en")).toBe("Sign with your passkey");
  });
});
