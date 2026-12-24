import { describe, expect, test } from "vitest";
import {
  FLEET_PAGES,
  issueHref,
  movedTo,
  NAS_SECTIONS,
  nasHref,
  nasSettingsHref,
  SETTINGS_PAGES,
  settingsHref,
} from "./nav";

describe("navigation de la console", () => {
  test("le parc : deux endroits, le parc et « À faire »", () =>
    expect(FLEET_PAGES.map((p) => p.href)).toEqual(["/", "/issues"]));

  test("un NAS : ses onglets, les constantes d'abord", () => {
    expect(NAS_SECTIONS.map((s) => s.slug)).toEqual([
      "vitals",
      "todo",
      "storage",
      "backups",
      "security",
      "system",
      "activity",
      "checks",
    ]);
  });

  test("un point mène à son contrôle, dans l'onglet des contrôles", () => {
    expect(issueHref("abc", "updates.dsm")).toBe("/nas/abc/checks#updates.dsm");
    expect(issueHref("abc", null)).toBe("/nas/abc");
  });

  test("les réglages : général, alertes, sécurité, actions, groupes", () => {
    expect(SETTINGS_PAGES.map((p) => p.slug)).toEqual([
      "",
      "alerts",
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
