import { describe, expect, test } from "vitest";
import { readableItem } from "./items";

describe("éléments en cause", () => {
  test("un code de DSM se lit en mots, dans les deux langues", () => {
    expect(readableItem("Essai en échec : failed_checking", "fr")).toMatch(
      /^Essai en échec : échec de la vérification avant sauvegarde/,
    );
    expect(readableItem("Failing test: partial", "en")).toBe(
      "Failing test: partial backup",
    );
    expect(readableItem("ruleDB.Terminal.SSH.sshPortCheck (risk)", "fr")).toBe(
      "Port SSH par défaut (22)",
    );
  });
  test("les règles vues sur de vrais NAS se lisent en mots", () => {
    const fr = (id: string) => readableItem(`${id} (risk)`, "fr");
    expect(fr("ruleDB.FileService.FTP.ftpUnixPermCheck")).toBe(
      "FTP : autorisations UNIX par défaut actives",
    );
    expect(fr("ruleDB.Update.Package.check_latest_pkg")).toBe(
      "Paquets pas à jour",
    );
    expect(fr("ruleDB.DirectoryService.LDAP.disable_admin")).toMatch(/LDAP/);
    expect(fr("ruleDB.User.Availability.disable_admin")).toBe(
      "Compte administrateur",
    );
    expect(readableItem("Essai : cancel", "fr")).toBe(
      "Essai : sauvegarde annulée",
    );
  });
  test("le reste ne bouge pas", () => {
    expect(readableItem("Volume 1 : 83 %", "fr")).toBe("Volume 1 : 83 %");
    expect(readableItem("photos: made_up", "en")).toBe("photos: made_up");
  });
});
