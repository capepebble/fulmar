import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { authenticator, ORIGIN, RP_ID, UP } from "./authenticator.testkit";
import {
  Challenges,
  canRemovePasskey,
  checkGesture,
  checkSignIn,
  finishCreation,
  type GestureContext,
  gestureOptions,
  openCreation,
  passwordSignInAllowed,
  SignInChallenges,
  signInOptions,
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
    signIn: new SignInChallenges(),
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
      "nas.text:5481b0bd",
      "ai.token:5481b0bd",
      "phones.pair",
      `phones.forget:${"a1".repeat(16)}`,
      "phone.pair:atelier",
      "alerts.set:email",
      "alerts.remove:ntfy",
      "phone.forget:5481b0bd:Ab-3_x",
      "lock.off",
      "passkey.add",
      "passkey.remove:a1b2-C3_d",
    ])
      expect(validPurpose(ok)).toBe(true);
    for (const no of [
      "",
      "nas.remove",
      "nas.text",
      "rm -rf",
      "lock.on",
      "nas.add:x",
      "phones.pair:x",
      "phones.forget",
      "phones.forget:../nas",
      "alerts.set:sms",
      "alerts.set",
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

describe("se connecter par une clé d'accès", () => {
  /** La page de connexion : les options, puis l'assertion sur le défi rendu. */
  function knock(ctx: GestureContext, a: ReturnType<typeof authenticator>) {
    const o = signInOptions(ctx);
    if (!o.available) throw new Error("connexion par clé attendue");
    return {
      kind: "passkey" as const,
      challengeId: o.challengeId,
      assertion: a.get(o.challenge),
    };
  }

  it("Touch ID ouvre la console, sans mot de passe", async () => {
    const ctx = await context();
    const a = enroll(ctx);
    const o = signInOptions(ctx);
    expect(o).toMatchObject({ available: true, rpId: RP_ID, keys: [a.id] });
    expect(checkSignIn(knock(ctx, a), ctx)).toBe(true);
    expect(ctx.store.passkeys()[0].lastUsed).toBeTruthy();
  });

  it("n'est proposée que s'il y a une clé sous ce nom, et un compte", async () => {
    const ctx = await context();
    expect(signInOptions(ctx)).toEqual({ available: false });
    enroll(ctx);
    expect(
      signInOptions({ ...ctx, origin: "https://192.168.1.10:3410" }),
    ).toEqual({
      available: false,
    });
    expect(signInOptions({ ...ctx, origin: "https://autre.example" })).toEqual({
      available: false,
    });
    expect(signInOptions({ ...ctx, enabled: false })).toEqual({
      available: false,
    });
  });

  it("reste ouverte quand les essais de mot de passe sont bloqués par un autre", async () => {
    const ctx = await context();
    const a = enroll(ctx);
    // Vingt mots de passe faux, de vingt adresses : la limite globale est atteinte.
    for (let i = 0; i < 20; i++) ctx.attempts.begin(`203.0.113.${i}`, ctx.now);
    expect(ctx.attempts.begin(ctx.client, ctx.now)).toBeNull();
    expect(checkSignIn(knock(ctx, a), ctx)).toBe(true);
  });

  it("le défi d'un geste n'ouvre pas la console, ni celui de la connexion un geste", async () => {
    const ctx = await context();
    const a = enroll(ctx);
    expect(checkSignIn(touch(ctx, a, "nas.add"), ctx)).toBe(false);
    const result = await checkGesture(knock(ctx, a), "nas.add", ctx);
    expect(result).toEqual({ ok: false, reason: "wrong" });
  });

  it("un défi ne sert qu'une fois, deux minutes, et à la bonne clé", async () => {
    const ctx = await context();
    const a = enroll(ctx);
    const proof = knock(ctx, a);
    expect(checkSignIn(proof, ctx)).toBe(true);
    expect(checkSignIn(proof, ctx)).toBe(false);
    const late = knock(ctx, a);
    expect(checkSignIn(late, { ...ctx, now: ctx.now + 121_000 })).toBe(false);
    const stranger = authenticator();
    const o = signInOptions(ctx);
    if (!o.available) throw new Error("connexion par clé attendue");
    expect(
      checkSignIn(
        {
          kind: "passkey",
          challengeId: o.challengeId,
          assertion: stranger.get(o.challenge),
        },
        ctx,
      ),
    ).toBe(false);
    expect(checkSignIn(undefined, ctx)).toBe(false);
    expect(checkSignIn({ kind: "password", password: PASSWORD }, ctx)).toBe(
      false,
    );
  });

  it("une personne non vérifiée n'entre pas", async () => {
    const ctx = await context();
    const a = enroll(ctx);
    const o = signInOptions(ctx);
    if (!o.available) throw new Error("connexion par clé attendue");
    const assertion = a.get(o.challenge, { flags: UP });
    expect(
      checkSignIn(
        { kind: "passkey", challengeId: o.challengeId, assertion },
        ctx,
      ),
    ).toBe(false);
  });
});

describe("exiger une clé d'accès pour se connecter", () => {
  it("le mot de passe ouvre la console tant que rien n'est exigé", async () => {
    const ctx = await context();
    enroll(ctx);
    expect(ctx.store.passkeyRequired()).toBe(false);
    expect(passwordSignInAllowed(ctx.store)).toBe(true);
  });

  it("exigée, le mot de passe seul n'ouvre plus rien ; la clé, si", async () => {
    const ctx = await context();
    const a = enroll(ctx);
    ctx.store.setPasskeyRequired(true);
    expect(passwordSignInAllowed(ctx.store)).toBe(false);
    const o = signInOptions(ctx);
    if (!o.available) throw new Error("connexion par clé attendue");
    expect(
      checkSignIn(
        {
          kind: "passkey",
          challengeId: o.challengeId,
          assertion: a.get(o.challenge),
        },
        ctx,
      ),
    ).toBe(true);
  });

  it("sans plus aucune clé, le mot de passe revient : personne ne reste dehors", async () => {
    const ctx = await context();
    const a = enroll(ctx);
    ctx.store.setPasskeyRequired(true);
    ctx.store.removePasskey(a.id);
    expect(passwordSignInAllowed(ctx.store)).toBe(true);
    expect(ctx.store.passkeyRequired()).toBe(true);
  });

  it("un compte refait (mot de passe oublié) repart sans clé exigée", async () => {
    const dir = mkdtempSync(join(tmpdir(), "geste-"));
    const store = new AuthStore(dir);
    await store.createAccount(PASSWORD);
    const ctx = await context({ store });
    enroll(ctx);
    ctx.store.setPasskeyRequired(true);
    rmSync(join(dir, "account.json"));
    await ctx.store.createAccount(PASSWORD);
    expect(ctx.store.passkeyRequired()).toBe(false);
    expect(passwordSignInAllowed(ctx.store)).toBe(true);
  });

  it("exigée, le mot de passe ne confirme plus aucun geste, pas même pour la couper", async () => {
    const ctx = await context();
    const a = enroll(ctx);
    ctx.store.setPasskeyRequired(true);
    for (const purpose of [
      "nas.add",
      "passkey.add",
      "signin.strict",
      "lock.off",
    ]) {
      const refused = await checkGesture(
        { kind: "password", password: PASSWORD },
        purpose,
        ctx,
      );
      expect(refused).toEqual({ ok: false, reason: "passkey" });
      expect(await checkGesture(touch(ctx, a, purpose), purpose, ctx)).toEqual({
        ok: true,
      });
    }
    // Refusé sans compter d'essai : le mot de passe n'a pas été regardé.
    expect(ctx.attempts.blocked(ctx.client, ctx.now)).toBe(false);
  });

  it("exigée, chaque action demande la clé, verrou coupé ou non", async () => {
    const ctx = await context();
    const a = enroll(ctx);
    ctx.store.setLock(false);
    expect(gestureOptions("nas.add", ctx)).toEqual({ locked: false });
    ctx.store.setPasskeyRequired(true);
    expect(gestureOptions("nas.add", ctx)).toMatchObject({ locked: true });
    expect(
      await checkGesture({ kind: "none" }, `passkey.remove:${a.id}`, ctx),
    ).toEqual({
      ok: false,
      reason: "required",
    });
  });

  it("exigée, le retrait d'une clé s'arrête à la dernière, d'un seul geste", async () => {
    const ctx = await context();
    const a = enroll(ctx);
    const b = enroll(ctx);
    ctx.store.setPasskeyRequired(true);
    // Deux retraits partis ensemble : chacun voyait deux clés ; le second s'arrête.
    expect(ctx.store.removePasskeyUnlessLast(a.id)).toBe("removed");
    expect(ctx.store.removePasskeyUnlessLast(b.id)).toBe("last");
    expect(ctx.store.passkeys().map((k) => k.id)).toEqual([b.id]);
    expect(ctx.store.removePasskeyUnlessLast("inconnue")).toBe("missing");
    ctx.store.setPasskeyRequired(false);
    expect(ctx.store.removePasskeyUnlessLast(b.id)).toBe("removed");
  });

  it("exigée, la dernière clé d'accès ne se retire pas", async () => {
    const ctx = await context();
    const a = enroll(ctx);
    const b = enroll(ctx);
    expect(canRemovePasskey(ctx.store, a.id)).toBe(true);
    ctx.store.setPasskeyRequired(true);
    expect(canRemovePasskey(ctx.store, a.id)).toBe(true);
    ctx.store.removePasskey(a.id);
    expect(canRemovePasskey(ctx.store, b.id)).toBe(false);
    ctx.store.setPasskeyRequired(false);
    expect(canRemovePasskey(ctx.store, b.id)).toBe(true);
  });

  it("le but du réglage est un geste connu", () => {
    expect(validPurpose("signin.strict")).toBe(true);
  });
});

describe("les défis de la connexion", () => {
  it("ne se laissent pas chasser par un flot de demandes", async () => {
    const ctx = await context();
    const a = enroll(ctx);
    const o = signInOptions(ctx);
    if (!o.available) throw new Error("connexion par clé attendue");
    // Quelqu'un demande dix mille défis pendant que le propriétaire pose son doigt.
    for (let i = 0; i < 10_000; i++) ctx.signIn.issue(ctx.now);
    expect(
      checkSignIn(
        {
          kind: "passkey",
          challengeId: o.challengeId,
          assertion: a.get(o.challenge),
        },
        ctx,
      ),
    ).toBe(true);
  });

  it("ne valent que pour cette console, deux minutes, et une fois servis plus du tout", () => {
    const here = new SignInChallenges();
    const elsewhere = new SignInChallenges();
    const { id, challenge } = here.issue(1_000);
    expect(here.check(id, 1_000)).toBe(challenge);
    expect(elsewhere.check(id, 1_000)).not.toBe(challenge);
    expect(here.check(id, 1_000 + 120_001)).toBeNull();
    expect(
      here.check(`${1_000 + 999_999_999}.${id.split(".")[1]}`, 1_000),
    ).toBeNull();
    expect(here.check("pas un défi", 1_000)).toBeNull();
    expect(here.check(undefined, 1_000)).toBeNull();
    here.spend(id, 1_000);
    expect(here.check(id, 1_000)).toBeNull();
  });

  it("un essai manqué ne consomme rien : seul un succès retire le défi", async () => {
    const ctx = await context();
    const a = enroll(ctx);
    const o = signInOptions(ctx);
    if (!o.available) throw new Error("connexion par clé attendue");
    const stranger = authenticator();
    expect(
      checkSignIn(
        {
          kind: "passkey",
          challengeId: o.challengeId,
          assertion: stranger.get(o.challenge),
        },
        ctx,
      ),
    ).toBe(false);
    expect(
      checkSignIn(
        {
          kind: "passkey",
          challengeId: o.challengeId,
          assertion: a.get(o.challenge),
        },
        ctx,
      ),
    ).toBe(true);
  });
});
