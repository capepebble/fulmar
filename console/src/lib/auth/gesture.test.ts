import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { authenticator, ORIGIN, RP_ID, UP } from "./authenticator.testkit";
import {
  Challenges,
  checkGesture,
  finishCreation,
  type GestureContext,
  gestureOptions,
  openCreation,
  validPurpose,
} from "./gesture";
import { AuthStore } from "./store";
import { LoginAttempts } from "./throttle";

const PASSWORD = "un mot de passe solide";

async function context(
  over: Partial<GestureContext> = {},
): Promise<GestureContext> {
  const store = new AuthStore(mkdtempSync(join(tmpdir(), "geste-")));
  await store.createAccount(PASSWORD);
  return {
    store,
    attempts: new LoginAttempts(),
    challenges: new Challenges(),
    origin: ORIGIN,
    client: "192.168.1.20",
    enabled: true,
    now: 1_000_000,
    ...over,
  };
}

/** Une clé d'accès créée comme le ferait la page « Votre accès ». */
function enroll(ctx: GestureContext, a = authenticator()) {
  const creation = openCreation(ctx);
  if (!creation.ok) throw new Error("création impossible");
  const done = finishCreation(
    creation.challengeId,
    a.create(creation.challenge),
    "Mac de test",
    ctx,
  );
  if (!done.ok) throw new Error(done.reason);
  return a;
}

/** Un geste fait avec la clé : les options, puis l'assertion sur le défi rendu. */
function touch(
  ctx: GestureContext,
  a: ReturnType<typeof authenticator>,
  purpose: string,
  opts: Parameters<ReturnType<typeof authenticator>["get"]>[1] = {},
) {
  const o = gestureOptions(purpose, ctx);
  if (!o.locked) throw new Error("verrou attendu");
  return {
    kind: "passkey" as const,
    challengeId: o.challengeId,
    assertion: a.get(o.challenge, opts),
  };
}

describe("les actions couvertes", () => {
  it("ne connaissent que des buts écrits", () => {
    for (const ok of [
      "nas.add",
      "nas.remove:5481b0bd",
      "phone.pair:atelier",
      "phone.forget:5481b0bd:Ab-3_x",
      "lock.off",
      "passkey.add",
      "passkey.remove:a1b2-C3_d",
    ])
      expect(validPurpose(ok)).toBe(true);
    for (const no of [
      "",
      "nas.remove",
      "rm -rf",
      "lock.on",
      "nas.add:x",
      "passkey.create",
    ])
      expect(validPurpose(no)).toBe(false);
  });
});

describe("sans verrou", () => {
  it("rien n'est demandé quand le verrou est coupé", async () => {
    const ctx = await context();
    ctx.store.setLock(false);
    expect(gestureOptions("nas.add", ctx)).toEqual({ locked: false });
    expect(await checkGesture({ kind: "none" }, "nas.add", ctx)).toEqual({
      ok: true,
    });
  });

  it("sauf pour ajouter une clé d'accès : un intrus ne s'en garde pas une pour plus tard", async () => {
    const ctx = await context();
    ctx.store.setLock(false);
    expect(gestureOptions("passkey.add", ctx)).toMatchObject({ locked: true });
    expect(await checkGesture({ kind: "none" }, "passkey.add", ctx)).toEqual({
      ok: false,
      reason: "required",
    });
    expect(
      await checkGesture(
        { kind: "password", password: PASSWORD },
        "passkey.add",
        ctx,
      ),
    ).toEqual({ ok: true });
  });

  it("ni hors de la console du projet (pas de mot de passe)", async () => {
    const ctx = await context({ enabled: false });
    expect(await checkGesture(undefined, "nas.add", ctx)).toEqual({ ok: true });
  });
});

describe("avec le mot de passe de la console", () => {
  it("le bon mot de passe confirme le geste", async () => {
    const ctx = await context();
    const o = gestureOptions("nas.add", ctx);
    expect(o).toMatchObject({ locked: true, rpId: RP_ID, keys: [] });
    expect(
      await checkGesture(
        { kind: "password", password: PASSWORD },
        "nas.add",
        ctx,
      ),
    ).toEqual({ ok: true });
  });

  it("rien, ou un autre mot de passe, ne suffit pas", async () => {
    const ctx = await context();
    expect(await checkGesture(undefined, "nas.add", ctx)).toEqual({
      ok: false,
      reason: "required",
    });
    expect(await checkGesture({ kind: "none" }, "nas.add", ctx)).toEqual({
      ok: false,
      reason: "required",
    });
    expect(
      await checkGesture(
        { kind: "password", password: "faux" },
        "nas.add",
        ctx,
      ),
    ).toEqual({ ok: false, reason: "wrong" });
  });

  it("un bon mot de passe ne compte pas comme un essai", async () => {
    const ctx = await context();
    for (let i = 0; i < 8; i++)
      expect(
        await checkGesture(
          { kind: "password", password: PASSWORD },
          "nas.add",
          ctx,
        ),
      ).toEqual({ ok: true });
  });

  it("partage les compteurs de la connexion : cinq échecs, puis l'attente", async () => {
    const ctx = await context();
    for (let i = 0; i < 5; i++)
      await checkGesture(
        { kind: "password", password: "faux" },
        "nas.add",
        ctx,
      );
    expect(
      await checkGesture(
        { kind: "password", password: PASSWORD },
        "nas.add",
        ctx,
      ),
    ).toEqual({ ok: false, reason: "blocked" });
  });
});

describe("avec une clé d'accès", () => {
  it("Touch ID confirme le geste, et la clé est proposée à la page", async () => {
    const ctx = await context();
    const a = enroll(ctx);
    expect(gestureOptions("nas.remove:5481b0bd", ctx)).toMatchObject({
      locked: true,
      keys: [a.id],
    });
    const proof = touch(ctx, a, "nas.remove:5481b0bd");
    expect(await checkGesture(proof, "nas.remove:5481b0bd", ctx)).toEqual({
      ok: true,
    });
    expect(ctx.store.passkeys()[0].lastUsed).toBeDefined();
  });

  it("le geste ne vaut que pour l'action et la cible demandées", async () => {
    const ctx = await context();
    const a = enroll(ctx);
    const proof = touch(ctx, a, "nas.remove:5481b0bd");
    expect(await checkGesture(proof, "nas.remove:0000aaaa", ctx)).toEqual({
      ok: false,
      reason: "wrong",
    });
  });

  it("un défi ne sert qu'une fois", async () => {
    const ctx = await context();
    const a = enroll(ctx);
    const proof = touch(ctx, a, "lock.off");
    expect(await checkGesture(proof, "lock.off", ctx)).toEqual({ ok: true });
    expect(await checkGesture(proof, "lock.off", ctx)).toEqual({
      ok: false,
      reason: "wrong",
    });
  });

  it("un défi vaut deux minutes", async () => {
    const ctx = await context();
    const a = enroll(ctx);
    const proof = touch(ctx, a, "lock.off");
    const late = { ...ctx, now: ctx.now + 2 * 60_000 + 1 };
    expect(await checkGesture(proof, "lock.off", late)).toEqual({
      ok: false,
      reason: "wrong",
    });
  });

  it("une personne non vérifiée ne confirme rien", async () => {
    const ctx = await context();
    const a = enroll(ctx);
    const proof = touch(ctx, a, "lock.off", { flags: UP });
    expect(await checkGesture(proof, "lock.off", ctx)).toEqual({
      ok: false,
      reason: "wrong",
    });
  });

  it("une clé créée sous un autre nom n'est ni proposée ni admise", async () => {
    const ctx = await context();
    const a = enroll(ctx);
    const other = { ...ctx, origin: "https://nas.local:3410" };
    expect(gestureOptions("lock.off", other)).toMatchObject({
      locked: true,
      rpId: "nas.local",
      keys: [],
    });
    const o = gestureOptions("lock.off", other);
    if (!o.locked) throw new Error("verrou attendu");
    const proof = {
      kind: "passkey" as const,
      challengeId: o.challengeId,
      assertion: a.get(o.challenge, {
        origin: "https://nas.local:3410",
        rpId: "nas.local",
      }),
    };
    expect(await checkGesture(proof, "lock.off", other)).toEqual({
      ok: false,
      reason: "wrong",
    });
  });

  it("le mot de passe reste admis : perdre l'appareil ne ferme pas la console", async () => {
    const ctx = await context();
    enroll(ctx);
    expect(
      await checkGesture(
        { kind: "password", password: PASSWORD },
        "lock.off",
        ctx,
      ),
    ).toEqual({ ok: true });
  });
});

describe("créer une clé d'accès", () => {
  it("impossible par une adresse IP : la page le dit", async () => {
    const ctx = await context({ origin: "https://192.168.1.10:3410" });
    expect(openCreation(ctx)).toEqual({ ok: false, reason: "name" });
    expect(gestureOptions("nas.add", ctx)).toMatchObject({
      locked: true,
      rpId: null,
    });
  });

  it("le défi de création ne sert qu'à créer, une fois", async () => {
    const ctx = await context();
    const a = authenticator();
    const creation = openCreation(ctx);
    if (!creation.ok) throw new Error("création impossible");
    expect(creation).toMatchObject({ rpId: RP_ID, exclude: [] });
    const input = a.create(creation.challenge);
    expect(finishCreation(creation.challengeId, input, "Mac", ctx)).toEqual({
      ok: true,
    });
    expect(finishCreation(creation.challengeId, input, "Mac", ctx)).toEqual({
      ok: false,
      reason: "challenge",
    });
    const gesture = gestureOptions("passkey.add", ctx);
    if (!gesture.locked) throw new Error("verrou attendu");
    const b = authenticator();
    expect(
      finishCreation(
        gesture.challengeId,
        b.create(gesture.challenge),
        "Mac",
        ctx,
      ),
    ).toEqual({ ok: false, reason: "challenge" });
  });

  it("garde un nom propre, court, et la clé dans le fichier privé", async () => {
    const ctx = await context();
    enroll(ctx);
    const [key] = ctx.store.passkeys();
    expect(key).toMatchObject({
      name: "Mac de test",
      rpId: RP_ID,
      origin: ORIGIN,
    });
    const creation = openCreation(ctx);
    if (!creation.ok) throw new Error("création impossible");
    expect(creation.exclude).toEqual([key.id]);
    const b = authenticator();
    finishCreation(
      creation.challengeId,
      b.create(creation.challenge),
      `  <b>${"x".repeat(90)}`,
      ctx,
    );
    expect(ctx.store.passkeys()[1].name).toBe(`<b>${"x".repeat(61)}`);
  });
});
