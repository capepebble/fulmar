import { mkdtempSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AuthStore, formatInstallCode } from "./store";

function fresh(): { dir: string; store: AuthStore } {
  const dir = mkdtempSync(join(tmpdir(), "auth-"));
  return { dir, store: new AuthStore(dir) };
}

describe("compte de la console", () => {
  it("se crée une seule fois, en fichier privé", async () => {
    const { dir, store } = fresh();
    expect(store.hasAccount()).toBe(false);
    await store.createAccount("un mot de passe solide");
    expect(store.hasAccount()).toBe(true);
    expect(statSync(join(dir, "account.json")).mode & 0o777).toBe(0o600);
    await expect(
      store.createAccount("un autre mot de passe"),
    ).rejects.toThrow();
    expect(await store.checkPassword("un mot de passe solide")).toBe(true);
    expect(await store.checkPassword("un autre mot de passe")).toBe(false);
  });

  it("change de clé de session avec le mot de passe", async () => {
    const { store } = fresh();
    await store.createAccount("un mot de passe solide");
    const before = store.sessionKey();
    expect(store.sessionKey().equals(before)).toBe(true);
    await store.changePassword("un nouveau mot de passe");
    expect(store.sessionKey().equals(before)).toBe(false);
    expect(await store.checkPassword("un nouveau mot de passe")).toBe(true);
  });

  it("garde sa clé de session dans un fichier privé", () => {
    const { dir, store } = fresh();
    expect(store.sessionKey()).toHaveLength(32);
    expect(statSync(join(dir, "session.key")).mode & 0o777).toBe(0o600);
  });
});

describe("code d'installation", () => {
  it("dix chiffres, stables jusqu'à leur emploi, qui ne servent qu'une fois", () => {
    const { dir, store } = fresh();
    const code = store.installCode() ?? "";
    expect(code).toMatch(/^\d{10}$/);
    expect(store.installCode()).toBe(code);
    expect(statSync(join(dir, "install-code")).mode & 0o777).toBe(0o600);
    expect(store.consumeInstallCode("0000000000")).toBe(code === "0000000000");
    expect(store.consumeInstallCode(formatInstallCode(code))).toBe(true);
    expect(store.consumeInstallCode(code)).toBe(false);
    expect(readdirSync(dir)).not.toContain("install-code");
  });

  it("n'existe plus une fois le compte créé", async () => {
    const { store } = fresh();
    await store.createAccount("un mot de passe solide");
    expect(store.installCode()).toBeNull();
  });

  it("s'écrit en deux groupes et se relit avec ou sans espaces", () => {
    expect(formatInstallCode("1234567890")).toBe("12345 67890");
  });
});

const KEY = {
  id: "a1b2",
  publicKey: "c3d4",
  alg: -7,
  counter: 0,
  rpId: "nas.example.com",
  origin: "https://nas.example.com:3411",
  name: "Mac",
  created: "2026-12-08T10:00:00.000Z",
};

describe("clés d'accès et verrou", () => {
  it("le verrou est actif tant qu'on ne l'a pas coupé", () => {
    const { dir, store } = fresh();
    expect(store.lockEnabled()).toBe(true);
    store.setLock(false);
    expect(store.lockEnabled()).toBe(false);
    expect(statSync(join(dir, "lock.json")).mode & 0o777).toBe(0o600);
    store.setLock(true);
    expect(store.lockEnabled()).toBe(true);
  });

  it("garde les clés d'accès en fichier privé, sans doublon", () => {
    const { dir, store } = fresh();
    expect(store.passkeys()).toEqual([]);
    store.addPasskey(KEY);
    store.addPasskey({ ...KEY, name: "Autre nom" });
    expect(store.passkeys()).toEqual([KEY]);
    expect(statSync(join(dir, "passkeys.json")).mode & 0o777).toBe(0o600);
  });

  it("note l'emploi d'une clé et son compteur, et en retire une", () => {
    const { store } = fresh();
    store.addPasskey(KEY);
    store.addPasskey({ ...KEY, id: "e5f6", name: "iPhone" });
    store.usedPasskey("a1b2", 4, "2026-12-08T11:00:00.000Z");
    expect(store.passkeys()[0]).toMatchObject({
      counter: 4,
      lastUsed: "2026-12-08T11:00:00.000Z",
    });
    expect(store.removePasskey("a1b2")).toBe(true);
    expect(store.removePasskey("a1b2")).toBe(false);
    expect(store.passkeys().map((k) => k.id)).toEqual(["e5f6"]);
  });

  it("ignore un fichier abîmé ou des entrées mal formées", () => {
    const { dir, store } = fresh();
    store.addPasskey(KEY);
    writeFileSync(
      join(dir, "passkeys.json"),
      JSON.stringify({ v: 1, keys: [KEY, { id: 3 }, null] }),
    );
    expect(store.passkeys()).toEqual([KEY]);
    writeFileSync(join(dir, "passkeys.json"), "{");
    expect(store.passkeys()).toEqual([]);
    writeFileSync(join(dir, "lock.json"), "{");
    expect(store.lockEnabled()).toBe(true);
  });

  it("un nouveau compte repart sans clé et verrou actif", async () => {
    const { store } = fresh();
    store.addPasskey(KEY);
    store.setLock(false);
    await store.createAccount("un mot de passe solide");
    expect(store.passkeys()).toEqual([]);
    expect(store.lockEnabled()).toBe(true);
  });
});
