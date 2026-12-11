import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  type Alg,
  authenticator,
  ORIGIN,
  RP_ID,
  UP,
  UV,
} from "./authenticator.testkit";
import {
  b64url,
  type Passkey,
  rpIdFor,
  verifyAssertion,
  verifyRegistration,
} from "./webauthn";

const CHALLENGE = b64url(randomBytes(32));
const EXPECT = { challenge: CHALLENGE, origin: ORIGIN, rpId: RP_ID };

function registered(alg: Alg = -7) {
  const a = authenticator(alg);
  const result = verifyRegistration(a.create(CHALLENGE), EXPECT);
  if (!result.ok) throw new Error(result.reason);
  const key: Passkey = {
    ...result.passkey,
    name: "Mac",
    created: "2026-12-08T00:00:00Z",
  };
  return { a, key };
}

describe("l'identifiant de site", () => {
  it("est le nom de la page, jamais une adresse IP", () => {
    expect(rpIdFor("https://nas.example.com:3411")).toBe("nas.example.com");
    expect(rpIdFor("https://nas.local:3410")).toBe("nas.local");
    expect(rpIdFor("https://localhost:3410")).toBe("localhost");
    expect(rpIdFor("https://192.168.1.10:3410")).toBeNull();
    expect(rpIdFor("https://[fd00::1]:3410")).toBeNull();
    expect(rpIdFor("http://nas.example.com")).toBeNull();
    expect(rpIdFor("pas une adresse")).toBeNull();
  });
});

describe("l'enregistrement d'une clé d'accès", () => {
  it.each([-7, -257, -8] as const)(
    "garde la clé publique (algorithme %i)",
    (alg) => {
      const a = authenticator(alg);
      const result = verifyRegistration(a.create(CHALLENGE), EXPECT);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.passkey).toMatchObject({
        id: a.id,
        alg,
        counter: 0,
        rpId: RP_ID,
        origin: ORIGIN,
      });
    },
  );

  it.each([
    ["un autre défi", { challenge: b64url(randomBytes(32)) }, {}, "challenge"],
    ["une autre origine", {}, { origin: "https://evil.example.net" }, "origin"],
    ["un autre site", {}, { rpId: "evil.example.net" }, "rp"],
    ["une assertion à la place", {}, { type: "webauthn.get" }, "type"],
    ["une personne non vérifiée", {}, { flags: UP }, "verification"],
    ["une personne absente", {}, { flags: UV }, "presence"],
  ])("refuse %s", (_name, exp, opts, reason) => {
    const a = authenticator();
    const result = verifyRegistration(a.create(CHALLENGE, opts), {
      ...EXPECT,
      ...exp,
    });
    expect(result).toEqual({ ok: false, reason });
  });

  it("refuse un identifiant qui n'est pas celui de l'authentificateur", () => {
    const a = authenticator();
    const input = { ...a.create(CHALLENGE), id: b64url(randomBytes(16)) };
    expect(verifyRegistration(input, EXPECT)).toEqual({
      ok: false,
      reason: "credential",
    });
  });

  it("refuse une clé publique d'un autre type que l'algorithme annoncé", () => {
    const a = authenticator(-7);
    const input = { ...a.create(CHALLENGE), alg: -257 };
    expect(verifyRegistration(input, EXPECT)).toEqual({
      ok: false,
      reason: "algorithm",
    });
  });

  it("refuse un algorithme inconnu", () => {
    const a = authenticator(-7);
    const input = { ...a.create(CHALLENGE), alg: -35 };
    expect(verifyRegistration(input, EXPECT)).toEqual({
      ok: false,
      reason: "algorithm",
    });
  });

  it("refuse des données illisibles sans lever d'erreur", () => {
    const a = authenticator();
    for (const broken of [
      { ...a.create(CHALLENGE), clientDataJSON: b64url(Buffer.from("{")) },
      { ...a.create(CHALLENGE), authenticatorData: b64url(Buffer.alloc(10)) },
      { ...a.create(CHALLENGE), publicKey: b64url(Buffer.from("nope")) },
      { ...a.create(CHALLENGE), id: 42 as unknown as string },
    ]) {
      const result = verifyRegistration(broken, EXPECT);
      expect(result.ok).toBe(false);
    }
  });
});

describe("le geste (assertion)", () => {
  it.each([-7, -257, -8] as const)(
    "vaut avec la bonne clé (algorithme %i)",
    (alg) => {
      const { a, key } = registered(alg);
      expect(verifyAssertion(a.get(CHALLENGE), key, EXPECT)).toEqual({
        ok: true,
        counter: 0,
      });
    },
  );

  it("rend le compteur de l'authentificateur", () => {
    const { a, key } = registered();
    expect(
      verifyAssertion(a.get(CHALLENGE, { counter: 7 }), key, EXPECT),
    ).toEqual({
      ok: true,
      counter: 7,
    });
  });

  it.each([
    ["un autre défi", { challenge: b64url(randomBytes(32)) }, {}, "challenge"],
    ["une autre origine", { origin: "https://evil.example.net" }, {}, "origin"],
    [
      "une origine à laquelle la clé n'a pas été créée",
      {},
      { origin: "https://nas.local:3410" },
      "origin",
    ],
    ["un autre site", {}, { rpId: "evil.example.net" }, "rp"],
    ["un enregistrement à la place", {}, { type: "webauthn.create" }, "type"],
    ["une personne non vérifiée", {}, { flags: UP }, "verification"],
    ["une personne absente", {}, { flags: UV }, "presence"],
    ["une signature fausse", {}, { tamper: true }, "signature"],
  ])("refuse %s", (_name, exp, opts, reason) => {
    const { a, key } = registered();
    const result = verifyAssertion(a.get(CHALLENGE, opts), key, {
      ...EXPECT,
      ...exp,
    });
    expect(result).toEqual({ ok: false, reason });
  });

  it("refuse la signature d'une autre clé", () => {
    const { key } = registered();
    const other = authenticator();
    const input = { ...other.get(CHALLENGE), id: key.id };
    expect(verifyAssertion(input, key, EXPECT)).toEqual({
      ok: false,
      reason: "signature",
    });
  });

  it("refuse une assertion pour une autre clé", () => {
    const { key } = registered();
    const other = authenticator();
    expect(verifyAssertion(other.get(CHALLENGE), key, EXPECT)).toEqual({
      ok: false,
      reason: "credential",
    });
  });

  it("refuse un compteur qui recule (authentificateur copié)", () => {
    const { a, key } = registered();
    const stored = { ...key, counter: 9 };
    expect(
      verifyAssertion(a.get(CHALLENGE, { counter: 9 }), stored, EXPECT),
    ).toEqual({
      ok: false,
      reason: "counter",
    });
    expect(
      verifyAssertion(a.get(CHALLENGE, { counter: 10 }), stored, EXPECT),
    ).toEqual({
      ok: true,
      counter: 10,
    });
  });

  it("admet un compteur toujours nul (clés d'accès synchronisées)", () => {
    const { a, key } = registered();
    expect(
      verifyAssertion(a.get(CHALLENGE, { counter: 0 }), key, EXPECT).ok,
    ).toBe(true);
    expect(
      verifyAssertion(a.get(CHALLENGE, { counter: 0 }), key, EXPECT).ok,
    ).toBe(true);
  });

  it("refuse des données illisibles sans lever d'erreur", () => {
    const { a, key } = registered();
    for (const broken of [
      { ...a.get(CHALLENGE), signature: "" },
      { ...a.get(CHALLENGE), clientDataJSON: b64url(Buffer.from("[]")) },
      { ...a.get(CHALLENGE), authenticatorData: "%%%" },
      { ...a.get(CHALLENGE), signature: null as unknown as string },
    ]) {
      expect(verifyAssertion(broken, key, EXPECT).ok).toBe(false);
    }
  });
});
