import { describe, expect, test } from "vitest";
import { makeNas, makeTask } from "@/test/nas";
import { nasSections, sectionHref } from "./sections";

// Les onglets d'un NAS (2026-12-21) : les constantes d'abord, comme Beszel, puis ce qu'il y a à
// faire ; seulement ceux qui ont quelque chose à dire pour ce NAS.

describe("les sections de la page d'un NAS", () => {
  test("un NAS lu par son agent : tous, les constantes en tête", () =>
    expect(nasSections(makeNas({ tasks: [makeTask()] }))).toEqual([
      "vitals",
      "todo",
      "storage",
      "backups",
      "security",
      "system",
      "activity",
      "checks",
    ]));

  test("sans Hyper Backup : pas de section des sauvegardes", () =>
    expect(nasSections(makeNas({ tasks: [], packages: [] }))).not.toContain(
      "backups",
    ));

  test("sans agent : ce qu'on sait sans lui", () =>
    expect(nasSections(makeNas({ agent: { kind: "none" } }))).toEqual([
      "vitals",
      "todo",
      "storage",
      "system",
    ]));

  test("muet et sans rien de gardé : pas d'onglets vides", () => {
    const silent = {
      agent: { kind: "down", reason: "", lastReadAt: null },
      disks: [],
      volumes: [],
    } as const;
    expect(nasSections(makeNas({ ...silent, disks: [], volumes: [] }))).toEqual(
      ["vitals", "todo"],
    );
  });
});

test("chaque onglet a son adresse ; les constantes, celle du NAS", () => {
  expect(sectionHref("abc", "vitals")).toBe("/nas/abc");
  expect(sectionHref("abc", "todo")).toBe("/nas/abc/todo");
  expect(sectionHref("abc", "checks")).toBe("/nas/abc/checks");
});
