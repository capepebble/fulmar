import { describe, expect, test } from "vitest";
import type { NasRights } from "@/lib/agents/actions-ready";
import {
  OPEN_SSH,
  orderButton,
  todoAct,
  todoBatches,
  todoButton,
} from "./todo";

// « À faire » (2026-12-21) : chaque ligne porte le bouton qui la règle, ou dit ce qui manque et y
// mène ; jamais de bouton absent ni grisé.

const NAS = { id: "abcd1234", name: "Atelier" };
const rights = (r: Partial<NasRights>): NasRights => ({
  mode: "write",
  allow: ["access.close", "packages.update", "dsm.update"],
  missing: null,
  ...r,
});

describe("ouvrir SSH pour un temps", () => {
  test("se propose quand le texte de ce NAS le permet, sinon mène à l'autoriser", () => {
    expect(orderButton(OPEN_SSH, rights({}), NAS)).toMatchObject({
      kind: "link",
      href: "/nas/abcd1234/settings#droits",
      why: { fr: expect.stringMatching(/collez-en un nouveau/) },
    });
    const r = rights({ allow: ["access.close", "access.open"] });
    expect(orderButton(OPEN_SSH, r, NAS)).toEqual({
      kind: "order",
      act: OPEN_SSH,
    });
  });
});

describe("un NAS dont les droits se changent d'ici", () => {
  test("rien à recoller : la phrase parle du délai, pas d'un texte", () => {
    const b = orderButton(OPEN_SSH, rights({ allow: ["rights.change"] }), NAS);
    expect(b).toMatchObject({
      kind: "link",
      href: "/nas/abcd1234/settings#droits",
      why: {
        en: expect.stringMatching(/24 hours/),
        fr: expect.not.stringMatching(/collez/),
      },
    });
  });
});

describe("les conteneurs", () => {
  test("un conteneur en difficulté mène à sa ligne, où il se redémarre", () => {
    expect(todoButton("containers.state", rights({}), NAS)).toMatchObject({
      kind: "link",
      href: "/nas/abcd1234/system#conteneurs",
    });
    expect(todoButton("containers.state", null, NAS)).toBeNull();
  });
});

describe("le bouton d'une ligne à faire", () => {
  test("quatre contrôles se règlent par un ordre signé, les autres non", () => {
    expect(todoAct("updates.dsm")?.act).toBe("dsm.update");
    expect(todoAct("updates.packages")?.act).toBe("packages.update");
    expect(todoAct("access.ssh")).toMatchObject({
      act: "access.close",
      service: "ssh",
    });
    expect(todoAct("access.telnet")).toMatchObject({
      act: "access.close",
      service: "telnet",
    });
    expect(todoAct("backup.last_result")).toBeNull();
    expect(todoAct(null)).toBeNull();
  });

  test("tout est prêt : l'ordre lui-même", () => {
    const b = todoButton("updates.dsm", rights({}), NAS);
    expect(b).toMatchObject({ kind: "order", act: { act: "dsm.update" } });
  });

  test("en gratuit : passer à Perso ou Pro, dans Réglages › Actions", () => {
    const b = todoButton(
      "updates.dsm",
      rights({ mode: "read", allow: [], missing: "plan" }),
      NAS,
    );
    expect(b).toEqual({
      kind: "link",
      href: "/settings/actions",
      label: { en: "Switch to Personal or Pro…", fr: "Passer à Perso ou Pro…" },
    });
  });

  test("le texte du NAS ne permet pas cette action : l'autoriser sur ce NAS", () => {
    for (const r of [
      rights({ mode: "read", allow: [], missing: "text" }),
      rights({ allow: ["dsm.update"] }),
    ]) {
      expect(todoButton("access.ssh", r, NAS)).toMatchObject({
        kind: "link",
        href: "/nas/abcd1234/settings#droits",
        label: { en: "Allow on Atelier…", fr: "Autoriser sur Atelier…" },
      });
    }
  });

  test("permise, mais sans clé qui signe : en créer une", () => {
    expect(
      todoButton(
        "updates.packages",
        rights({ mode: "held", missing: "key" }),
        NAS,
      ),
    ).toMatchObject({ kind: "link", href: "/settings/security#cles" });
  });

  test("permise, mais le NAS attend une place : Réglages › Actions", () => {
    expect(
      todoButton(
        "updates.packages",
        rights({ mode: "held", missing: "place" }),
        NAS,
      ),
    ).toMatchObject({ kind: "link", href: "/settings/actions" });
  });

  test("la tâche Fulmar d'une version précédente : remplacer son texte, dans les réglages du NAS", () => {
    for (const r of [
      rights({}),
      rights({ mode: "read", allow: [], missing: "plan" }),
    ])
      expect(todoButton("system.releveur", r, NAS)).toEqual({
        kind: "link",
        href: "/nas/abcd1234/settings#remplacer",
        label: { en: "Replace the text…", fr: "Remplacer le texte…" },
      });
  });

  test("sans hub ou pour un contrôle sans action : pas de bouton, la ligne mène au contrôle", () => {
    expect(todoButton("updates.dsm", null, NAS)).toBeNull();
    expect(todoButton("backup.last_result", rights({}), NAS)).toBeNull();
  });
});

describe("tout mettre à jour d'un geste", () => {
  test("les NAS dont la mise à jour peut partir, par sorte, sans doublon", () => {
    const a = { id: "aaaa0001", name: "A" };
    const b = { id: "bbbb0002", name: "B" };
    const c = { id: "cccc0003", name: "C" };
    const lu = rights({ mode: "read", allow: [], missing: "text" });
    expect(
      todoBatches([
        { checkId: "updates.dsm", nas: a, rights: rights({}) },
        { checkId: "updates.dsm", nas: b, rights: rights({}) },
        { checkId: "updates.dsm", nas: c, rights: lu },
        { checkId: "updates.packages", nas: a, rights: rights({}) },
        { checkId: "updates.packages", nas: a, rights: rights({}) },
        { checkId: "access.ssh", nas: b, rights: rights({}) },
        { checkId: "updates.dsm", nas: b, rights: null },
      ]),
    ).toEqual({ "dsm.update": [a.id, b.id], "packages.update": [a.id] });
  });
});
