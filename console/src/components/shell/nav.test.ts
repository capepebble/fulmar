import { describe, expect, test } from "vitest";
import {
  FLEET_PAGES,
  movedTo,
  NAS_SECTIONS,
  nasHref,
  nasSettingsHref,
  SETTINGS_PAGES,
  settingsHref,
} from "./nav";

describe("navigation de la console", () => {
  test("le parc : cinq pages, la vue d'ensemble en tête", () =>
    expect(FLEET_PAGES.map((p) => p.href)).toEqual([
      "/",
      "/issues",
      "/backups",
      "/updates",
      "/reports",
    ]));

  test("un NAS : sept onglets de lecture, rien qui gère", () =>
    expect(NAS_SECTIONS.map((s) => s.slug)).toEqual([
      "",
      "checks",
      "storage",
      "backups",
      "security",
      "activity",
      "system",
    ]));

  test("les réglages : général, sécurité, actions, groupes", () => {
    expect(SETTINGS_PAGES.map((p) => p.slug)).toEqual([
      "",
      "security",
      "actions",
      "groups",
    ]);
    expect(settingsHref()).toBe("/settings");
    expect(settingsHref("security")).toBe("/settings/security");
  });

  test("les réglages d'un NAS et leurs sous-pages", () => {
    expect(nasSettingsHref("abc")).toBe("/nas/abc/settings");
    expect(nasSettingsHref("abc", "access")).toBe("/nas/abc/settings/access");
    expect(nasHref("abc", "storage")).toBe("/nas/abc/storage");
  });
});

describe("les anciennes adresses mènent aux nouvelles", () => {
  test.each([
    ["/account", "/settings/security"],
    ["/groups", "/settings/groups"],
    ["/nas/abc/access", "/nas/abc/settings"],
    ["/nas/abc/phones", "/nas/abc/settings"],
  ])("%s", (from, to) => expect(movedTo(from)).toBe(to));

  test.each([
    "/",
    "/settings",
    "/nas/abc",
    "/nas/abc/settings/access",
    "/nas/add",
    "/accounting",
    "/nas/abc/accessories",
  ])("%s ne bouge pas", (path) => expect(movedTo(path)).toBeNull());
});
