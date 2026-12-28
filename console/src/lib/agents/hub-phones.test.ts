import { describe, expect, test } from "vitest";
import { mapHubOffer, mapHubPhones, readsLine, settledBy } from "./hub-phones";
import { demoPhones } from "./phones";

const A = "a".repeat(32);
const B = "b".repeat(32);
const phone = (id: string, nas: string[], more = {}) => ({
  id,
  name: "iPhone",
  paired_at: "2026-12-20T08:00:00+00:00",
  last_read_at: null,
  nas,
  ...more,
});

describe("les téléphones du hub", () => {
  test("lus sans confiance, dans l'ordre du hub", () => {
    const view = mapHubPhones(
      {
        available: true,
        nas: 3,
        pairing: "2026-12-27T10:00:00+00:00",
        phones: [
          phone(A, ["n1", "n2", 4 as never], {
            name: "Tel\u0007 de Marc",
            rings: false,
          }),
          phone("faux", ["n1"]),
          phone(B, [], { name: "" }),
          { id: "c".repeat(32) },
        ],
      },
      "fr",
    );
    expect(view).toEqual({
      nas: 3,
      pairing: "2026-12-27T10:00:00+00:00",
      phones: [
        {
          id: A,
          name: "Tel  de Marc",
          pairedAt: "2026-12-20T08:00:00+00:00",
          lastReadAt: null,
          nas: ["n1", "n2"],
          rings: false,
        },
        {
          id: B,
          name: "Téléphone",
          pairedAt: "2026-12-20T08:00:00+00:00",
          lastReadAt: null,
          nas: [],
          rings: null,
        },
      ],
    });
  });

  test("un moteur sans téléphones, ou d'avant : rien à proposer", () => {
    expect(mapHubPhones({ available: false, nas: 0 }, "fr")).toBeNull();
    expect(mapHubPhones({}, "fr")).toBeNull();
    expect(mapHubPhones(null, "fr")).toBeNull();
  });

  test("l'offre dit combien de NAS arrivent, et si le compte vient avec", () => {
    const modules = Array.from({ length: 21 }, () => `${"10".repeat(10)}1`);
    const offer = {
      uri: "nasrelay://pair?v=1",
      modules,
      expires_at: "2026-12-27T10:00:00+00:00",
      nas: 3,
      account: true,
    };
    expect(mapHubOffer(offer)).toEqual({
      uri: "nasrelay://pair?v=1",
      modules,
      expiresAt: "2026-12-27T10:00:00+00:00",
      nas: 3,
      account: true,
    });
    expect(mapHubOffer({ ...offer, uri: "https://ailleurs" })).toBeNull();
    expect(mapHubOffer({ ...offer, nas: "3" })?.nas).toBe(1);
  });
});

describe("le téléphone qui vient de lire le code", () => {
  const view = (ids: string[], pairing: string | null) => ({
    nas: 3,
    pairing,
    phones: demoPhones(new Date(0), "fr")
      .phones.slice(0, ids.length)
      .map((p, i) => ({ ...p, id: ids[i], nas: ["n1"], rings: null })),
  });

  test("un nouveau se nomme", () => {
    expect(settledBy(new Set([A]), view([A, B], null))?.name).toBe(
      "Pixel (fictif)",
    );
  });

  test("un téléphone déjà connu a relu le code : fini aussi, sans nom", () => {
    expect(settledBy(new Set([A]), view([A], null))).toEqual({ name: null });
  });

  test("le code est encore ouvert : on attend", () => {
    expect(
      settledBy(new Set([A]), view([A], "2026-12-27T10:00:00Z")),
    ).toBeNull();
  });
});

test("ce que lit un téléphone, en clair", () => {
  const names = new Map([["n1", "Bureau"]]);
  expect(readsLine(["n1", "n2", "n3"], 3, names, "fr")).toBe("tous vos NAS");
  expect(readsLine(["n1"], 1, names, "fr")).toBe("Bureau");
  expect(readsLine(["n1"], 3, names, "fr")).toBe("Bureau seulement");
  expect(readsLine(["n1", "n2"], 3, names, "fr")).toBe("2 NAS sur 3");
  expect(readsLine(["n1", "n2"], 3, names, "en")).toBe("2 of 3 NAS");
  expect(readsLine([], 3, names, "en")).toBe("no NAS");
});
