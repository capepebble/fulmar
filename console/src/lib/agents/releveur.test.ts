import { describe, expect, it } from "vitest";
import {
  addedReleveur,
  depositAddress,
  depositState,
  validDeposit,
} from "./releveur";

describe("l'adresse de dépôt proposée", () => {
  it("reprend l'hôte de la console, suivi du port du dépôt", () => {
    expect(depositAddress("nas.local:3410", 3420)).toBe("nas.local:3420");
    expect(depositAddress("192.168.1.20", 3420)).toBe("192.168.1.20:3420");
  });

  it("reste vide quand l'hôte ne se joint pas tel quel", () => {
    expect(depositAddress(null, 3420)).toBe("");
    expect(depositAddress("[fd7a::1]:3410", 3420)).toBe("");
    expect(depositAddress("nas.local:3410", 0)).toBe("");
    expect(depositAddress("bad host:3410", 3420)).toBe("");
  });

  it("ne propose pas une adresse de bouclage : le NAS n'y joindrait que lui-même", () => {
    expect(depositAddress("localhost:3410", 3420)).toBe("");
    expect(depositAddress("127.0.0.1:3410", 3420)).toBe("");
    expect(depositAddress("localhost.:3410", 3420)).toBe("");
  });

  it("s'accorde avec ce que l'agent admet", () => {
    expect(validDeposit("nas.local:3420")).toBe(true);
    expect(validDeposit("nas.local")).toBe(false);
    expect(validDeposit("nas.local:0")).toBe(false);
    expect(validDeposit("nas.local:70000")).toBe(false);
    expect(validDeposit("-nas:3420")).toBe(false);
    expect(validDeposit("nas'; rm:3420")).toBe(false);
  });
});

describe("la réponse du hub à l'ajout", () => {
  const body = {
    nas: { id: "3f9a2c10", kind: "releveur", name: "Bureau" },
    text: "#!/bin/sh\nH='nas.local:3420'\n",
    fingerprint: "ab".repeat(32),
    characters: 7127,
    expires_at: "2026-12-09T10:00:00+00:00",
  };

  it("donne le texte, son empreinte, sa taille et son échéance", () => {
    expect(addedReleveur(201, body)).toEqual({
      ok: true,
      id: "3f9a2c10",
      text: body.text,
      fingerprint: body.fingerprint,
      characters: 7127,
      expiresAt: "2026-12-09T10:00:00+00:00",
    });
  });

  it("refuse une réponse incomplète plutôt que d'afficher un texte faux", () => {
    expect(addedReleveur(201, { ...body, text: "" }).ok).toBe(false);
    expect(addedReleveur(201, { ...body, nas: { id: "../x" } }).ok).toBe(false);
    expect(addedReleveur(201, { ...body, fingerprint: "zz" }).ok).toBe(false);
  });

  it("traduit le refus du hub", () => {
    const got = addedReleveur(503, { code: "deposit_certificate_missing" });
    expect(got.ok).toBe(false);
    if (!got.ok)
      expect(got.error.fr).toBe(
        "L'adresse de dépôt n'a pas encore de certificat : la console est-elle démarrée ?",
      );
  });
});

describe("où en est un NAS relié", () => {
  const fleet = {
    nas: [
      {
        id: "3f9a2c10",
        kind: "releveur",
        deposit: {
          last_at: "2026-12-08T10:01:00+00:00",
          refused: null,
          text: "ab".repeat(32),
          text_current: true,
        },
      },
      { id: "0123abcd", host: "nas.local", port: 5001 },
    ],
  };

  it("lit le dernier dépôt, le dernier refus et si le texte est celui de la version", () => {
    expect(depositState(fleet, "3f9a2c10")).toEqual({
      lastAt: "2026-12-08T10:01:00+00:00",
      refused: null,
      textCurrent: true,
      restSince: null,
    });
  });

  it("dit le refus d'un dépôt trop gros ou mal formé", () => {
    const refused = {
      nas: [
        {
          id: "3f9a2c10",
          deposit: {
            last_at: null,
            refused: { kind: "survey", code: 413, at: "2026-12-08T10:02:00Z" },
            text: null,
            text_current: null,
          },
        },
      ],
    };
    expect(depositState(refused, "3f9a2c10")).toEqual({
      lastAt: null,
      refused: { kind: "survey", code: 413, at: "2026-12-08T10:02:00Z" },
      textCurrent: null,
      restSince: null,
    });
  });

  it("dit depuis quand les disques sont au repos, relevé complet en attente", () => {
    const resting = {
      nas: [
        {
          id: "3f9a2c10",
          deposit: {
            last_at: "2026-12-09T14:30:00+00:00",
            refused: null,
            text: null,
            text_current: true,
            rest_since: "2026-12-09T13:05:00+00:00",
          },
        },
      ],
    };
    expect(depositState(resting, "3f9a2c10")?.restSince).toBe(
      "2026-12-09T13:05:00+00:00",
    );
  });

  it("ne dit rien d'un NAS absent ou sans dépôt", () => {
    expect(depositState(fleet, "0123abcd")).toBeNull();
    expect(depositState(fleet, "ffffffff")).toBeNull();
    expect(depositState({ nas: "x" }, "3f9a2c10")).toBeNull();
  });
});
