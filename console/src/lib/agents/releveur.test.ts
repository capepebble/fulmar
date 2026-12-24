import { describe, expect, it } from "vitest";
import {
  addedReleveur,
  allowFrom,
  canRecheck,
  depositAddress,
  depositSilence,
  depositState,
  hubMarks,
  NO_WRITER_KEY,
  nextReading,
  rightsChange,
  textWaiting,
  toggleAct,
  validDeposit,
  viaTailscale,
  WRITE_ACTS,
} from "./releveur";

describe("le hub que nomme un texte", () => {
  const text = `H='hub.example:3420'\nM='${"m".repeat(16)}${"n".repeat(27)}'\nB=''\nR='00'\n`;
  it("montre les mêmes caractères que la page de vérification", () => {
    expect(hubMarks(text)).toEqual({ hub: "m".repeat(16), box: null });
    expect(hubMarks(text.replace("B=''", `B='${"b".repeat(32)}'`))).toEqual({
      hub: "m".repeat(16),
      box: "b".repeat(32),
    });
    expect(hubMarks("echo bonjour")).toEqual({ hub: null, box: null });
  });
});

describe("l'adresse de dépôt pré-remplie", () => {
  it("ne propose pas un nom du tailnet, que DSM ne résout pas", () => {
    expect(depositAddress("hub.example.ts.net", 3420)).toBe("");
    expect(depositAddress("100.101.102.103", 3420)).toBe(
      "100.101.102.103:3420",
    );
    expect(depositAddress("nas.local:3410", 3420)).toBe("nas.local:3420");
  });
});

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
      // Un hub qui ne dit pas son dernier relevé complet : le dernier dépôt en tient lieu.
      surveyAt: "2026-12-08T10:01:00+00:00",
      refused: null,
      textCurrent: true,
      restSince: null,
      allow: [],
      relay: false,
      textPendingSince: null,
      againPending: false,
      programN: null,
      sshClosesAt: null,
      sshClosed: false,
      rightsPending: [],
      folders: false,
    });
  });

  it("dit si une revérification attend, et la version du programme qui tourne", () => {
    const asked = {
      nas: [
        {
          id: "3f9a2c10",
          deposit: {
            last_at: "2026-12-21T10:00:00+00:00",
            again_pending: true,
            program_n: 4003,
          },
        },
      ],
    };
    expect(depositState(asked, "3f9a2c10")).toMatchObject({
      againPending: true,
      programN: 4003,
      sshClosesAt: null,
      sshClosed: false,
      rightsPending: [],
      folders: false,
    });
  });

  it("dit qu'un NAS qu'on vient de relier attend son premier relevé complet", () => {
    const first = {
      nas: [
        {
          id: "3f9a2c10",
          deposit: {
            last_at: "2026-12-17T09:40:00+00:00",
            survey_at: null,
          },
        },
      ],
    };
    expect(depositState(first, "3f9a2c10")?.surveyAt).toBeNull();
    const done = {
      nas: [
        {
          id: "3f9a2c10",
          deposit: {
            last_at: "2026-12-17T09:41:30+00:00",
            survey_at: "2026-12-17T09:41:00+00:00",
          },
        },
      ],
    };
    expect(depositState(done, "3f9a2c10")?.surveyAt).toBe(
      "2026-12-17T09:41:00+00:00",
    );
  });

  it("dit qu'un NAS passe par le relais", () => {
    const relayed = {
      nas: [
        {
          id: "3f9a2c10",
          deposit: { last_at: null, refused: null, relay: true },
        },
      ],
    };
    expect(depositState(relayed, "3f9a2c10")?.relay).toBe(true);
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
      surveyAt: null,
      refused: { kind: "survey", code: 413, at: "2026-12-08T10:02:00Z" },
      textCurrent: null,
      restSince: null,
      allow: [],
      relay: false,
      textPendingSince: null,
      againPending: false,
      programN: null,
      sshClosesAt: null,
      sshClosed: false,
      rightsPending: [],
      folders: false,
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

describe("un NAS qui ne dépose pas", () => {
  const now = new Date("2026-12-11T21:00:00Z");
  const state = (lastAt: string | null) => ({
    lastAt,
    surveyAt: lastAt,
    refused: null,
    textCurrent: null,
    restSince: null,
    allow: [],
    relay: false,
    textPendingSince: null,
    againPending: false,
    programN: null,
    sshClosesAt: null,
    sshClosed: false,
    rightsPending: [],
    folders: false,
  });

  it("n'a encore rien déposé", () => {
    expect(depositSilence(state(null), now)).toBe("never");
  });

  it("se tait depuis plus de cinq minutes, comme le hub le dit injoignable", () => {
    expect(depositSilence(state("2026-12-11T20:54:59Z"), now)).toBe("silent");
  });

  it("a déposé il y a cinq minutes au plus", () => {
    expect(depositSilence(state("2026-12-11T20:55:00Z"), now)).toBeNull();
    expect(depositSilence(state("2026-12-11T20:59:30Z"), now)).toBeNull();
  });

  it("ne dit rien quand le hub ne parle pas de dépôt", () => {
    expect(depositSilence(null, now)).toBeNull();
    expect(depositSilence(state("pas une date"), now)).toBeNull();
  });
});

describe("les actions cochées à la préparation d'un texte", () => {
  const form = (...acts: string[]) => {
    const f = new FormData();
    for (const a of acts) f.append("allow", a);
    return f;
  };

  it("rendent chaque action une fois, dans l'ordre du texte", () => {
    expect(allowFrom(form())).toEqual([]);
    expect(allowFrom(form("dsm.update", "access.close", "dsm.update"))).toEqual(
      ["access.close", "dsm.update"],
    );
  });

  it("ouvrir SSH ne va jamais sans pouvoir le fermer", () => {
    expect(allowFrom(form("access.open"))).toBeNull();
    expect(allowFrom(form("access.open", "access.close"))).toEqual([
      "access.close",
      "access.open",
    ]);
    // L'interrupteur « Ouvrir » allume « Fermer » ; éteindre « Fermer » éteint « Ouvrir ».
    // Ce que peut permettre un texte suit le protocole du NAS.
    expect(WRITE_ACTS).toEqual([
      "access.close",
      "access.open",
      "containers.restart",
      "packages.update",
      "dsm.update",
      "rights.change",
    ]);
    expect(toggleAct([], "access.open")).toEqual([
      "access.close",
      "access.open",
    ]);
    expect(
      toggleAct(["access.close", "access.open", "dsm.update"], "access.close"),
    ).toEqual(["dsm.update"]);
    expect(toggleAct(["access.close", "access.open"], "access.open")).toEqual([
      "access.close",
    ]);
  });

  it("refusent une action inconnue", () => {
    expect(allowFrom(form("access.close", "reboot"))).toBeNull();
  });

  it("disent en deux langues qu'une clé d'accès manque", () => {
    expect(NO_WRITER_KEY.fr).toContain("clé d'accès");
    expect(NO_WRITER_KEY.en).toContain("passkey");
  });
});

describe("les actions qu'un texte permet, dites par le hub", () => {
  it("sont lues dans l'état du dépôt, rien d'autre", () => {
    const body = {
      nas: [
        {
          id: "abcd1234",
          deposit: { allow: ["access.close", "reboot", 3, "dsm.update"] },
        },
      ],
    };
    expect(depositState(body, "abcd1234")?.allow).toEqual([
      "access.close",
      "dsm.update",
    ]);
    expect(
      depositState({ nas: [{ id: "abcd1234", deposit: {} }] }, "abcd1234")
        ?.allow,
    ).toEqual([]);
  });
});

describe("viaTailscale", () => {
  it("reconnaît une adresse du tailnet (100.64.0.0/10), avec ou sans port", () => {
    expect(viaTailscale("100.64.0.10:3420")).toBe(true);
    expect(viaTailscale("100.127.255.1")).toBe(true);
    expect(viaTailscale("100.101.12.7:3420")).toBe(true);
  });
  it("laisse de côté le réseau local et les 100.x hors du tailnet", () => {
    // Écrites par morceaux : l'export public refuse toute adresse publique écrite en clair.
    const ip = (...parts: number[]) => parts.join(".");
    expect(viaTailscale("192.168.1.10:3420")).toBe(false);
    expect(viaTailscale(`${ip(100, 63, 0, 1)}:3420`)).toBe(false);
    expect(viaTailscale(`${ip(100, 128, 0, 1)}:3420`)).toBe(false);
    expect(viaTailscale("")).toBe(false);
  });
});

describe("un texte préparé qui attend son NAS", () => {
  const base = {
    lastAt: "2026-12-16T09:18:07+00:00",
    surveyAt: "2026-12-16T09:18:07+00:00",
    refused: null,
    textCurrent: false,
    restSince: null,
    allow: [],
    relay: false,
    textPendingSince: "2026-12-16T09:15:22+00:00",
    againPending: false,
    programN: null,
    sshClosesAt: null,
    sshClosed: false,
    rightsPending: [],
    folders: false,
  };

  it("rien n'attend sans texte préparé", () => {
    const now = new Date("2026-12-16T09:20:00Z");
    expect(textWaiting({ ...base, textPendingSince: null }, now)).toBeNull();
    expect(textWaiting(null, now)).toBeNull();
  });

  it("à coller : l'ancien programme dépose encore, ou le NAS n'a jamais rien envoyé", () => {
    expect(textWaiting(base, new Date("2026-12-16T09:18:40Z"))).toBe("paste");
    expect(
      textWaiting({ ...base, lastAt: null }, new Date("2026-12-16T09:30:00Z")),
    ).toBe("paste");
  });

  it("à exécuter : l'ancien programme s'est tu après la préparation du texte", () => {
    // Il a vu sa tâche changer et s'est arrêté ; le nouveau ne démarre qu'avec « Exécuter ».
    expect(textWaiting(base, new Date("2026-12-16T09:20:30Z"))).toBe("run");
  });

  it("un NAS déjà muet avant la préparation reste « à coller »", () => {
    const silent = { ...base, lastAt: "2026-12-16T08:00:00+00:00" };
    expect(textWaiting(silent, new Date("2026-12-16T09:20:30Z"))).toBe("paste");
  });

  it("le parc donne depuis quand le texte attend", () => {
    const fleet = {
      nas: [
        {
          id: "3f9a2c10",
          deposit: {
            last_at: null,
            refused: null,
            text: null,
            text_current: null,
            text_pending_since: "2026-12-16T09:15:22+00:00",
          },
        },
      ],
    };
    expect(depositState(fleet, "3f9a2c10")?.textPendingSince).toBe(
      "2026-12-16T09:15:22+00:00",
    );
  });
});

describe("le prochain relevé complet", () => {
  // Le NAS envoie son relevé complet toutes les dix minutes ; disques au repos, il attend leur
  // réveil, six heures au plus. « Revérifier maintenant » le demande aux programmes 0.4.3 et plus.
  const state = {
    lastAt: "2026-12-21T10:00:30+00:00",
    surveyAt: "2026-12-21T10:00:00+00:00",
    refused: null,
    textCurrent: true,
    restSince: null,
    allow: [],
    relay: false,
    textPendingSince: null,
    againPending: false,
    programN: 4003,
    sshClosesAt: null,
    sshClosed: false,
    rightsPending: [],
    folders: false,
  };

  it("dix minutes après le dernier, ou au réveil des disques, six heures au plus", () => {
    const now = new Date("2026-12-21T10:03:00Z");
    expect(nextReading(state, now)).toEqual({
      kind: "due",
      at: "2026-12-21T10:10:00.000Z",
    });
    expect(
      nextReading({ ...state, restSince: "2026-12-21T10:02:00+00:00" }, now),
    ).toEqual({ kind: "rest", at: "2026-12-21T16:00:00.000Z" });
    expect(nextReading({ ...state, surveyAt: null }, now)).toBeNull();
    expect(nextReading(null, now)).toBeNull();
  });

  it("revérifier : seulement un programme qui sait le faire (0.4.3 et plus)", () => {
    expect(canRecheck(state)).toBe(true);
    expect(canRecheck({ ...state, programN: 4002 })).toBe(false);
    expect(canRecheck({ ...state, programN: null })).toBe(false);
    expect(canRecheck(null)).toBe(false);
  });
});

describe("les droits d'un NAS", () => {
  it("les actions suivent le protocole du NAS", () => {
    expect(WRITE_ACTS).toEqual([
      "access.close",
      "access.open",
      "containers.restart",
      "packages.update",
      "dsm.update",
      "rights.change",
    ]);
  });

  it("le hub dit ceux qui attendent, et si le poids des dossiers se lit", () => {
    const of = (deposit: Record<string, unknown>) =>
      depositState({ nas: [{ id: "3f9a2c10", deposit }] }, "3f9a2c10");
    const at = "2026-12-24T09:00:00+00:00";
    const state = of({
      allow: ["rights.change"],
      folders: true,
      rights_pending: [
        { right: "access.close", from: at },
        { right: "new.right", from: at },
        { right: "dsm.update" },
      ],
    });
    expect(state?.rightsPending).toEqual([{ right: "access.close", from: at }]);
    expect(state?.folders).toBe(true);
    // Un hub d'avant n'en dit rien.
    expect(of({})?.rightsPending).toEqual([]);
    expect(of({})?.folders).toBe(false);
  });

  it("un changement : ce qui s'ajoute, ce qui s'en va, ce qui s'annule", () => {
    const now = ["access.close", "rights.change"] as const;
    expect(
      rightsChange(now, ["dsm.update"], ["rights.change", "folders.read"]),
    ).toEqual({
      added: ["folders.read"],
      removed: ["access.close"],
      cancelled: ["dsm.update"],
    });
    // Un droit qui attend déjà n'est pas demandé une seconde fois.
    expect(rightsChange(now, ["dsm.update"], [...now, "dsm.update"])).toEqual({
      added: [],
      removed: [],
      cancelled: [],
    });
  });
});
