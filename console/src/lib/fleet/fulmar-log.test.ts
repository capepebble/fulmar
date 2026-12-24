import { describe, expect, it } from "vitest";
import type { OrderRow } from "@/lib/agents/orders";
import type { Right } from "@/lib/agents/releveur";
import {
  followedText,
  fulmarEvent,
  fulmarLine,
  openOrders,
  orderSolved,
  orderText,
  rightsPlanText,
  withOrders,
} from "./fulmar-log";
import type { ActivityEvent, Package } from "./types";

const pack = (
  id: string,
  name: string,
  update: string | null = null,
): Package => ({
  id,
  name,
  version: "2.8.0-13004",
  running: true,
  system: false,
  update,
  security: false,
});
const PACKAGES = [
  pack("Virtualization", "Virtual Machine Manager"),
  pack("HyperBackupVault", "Hyper Backup Vault", "4.3.0-4324"),
  pack("SynoFinder", "Universal Search"),
];
const TZ = "Europe/Paris";
const row = (over: Partial<OrderRow>): OrderRow => ({
  id: "2f7d28a7".padEnd(64, "0"),
  act: "packages.update",
  at: "2026-12-21T09:56:00.000Z",
  state: "done",
  code: null,
  detail: null,
  args: null,
  updated: "2026-12-21T09:58:00.000Z",
  ...over,
});
const fr = (r: Partial<OrderRow>) => orderText(row(r), PACKAGES, "fr", TZ);
const en = (r: Partial<OrderRow>) => orderText(row(r), PACKAGES, "en", TZ);

describe("ce qu'un ordre a fait, en une phrase", () => {
  it("nomme le paquet qui a échoué, dit pourquoi, et ceux qui n'ont pas été essayés", () => {
    const failed = {
      state: "failed",
      detail: "version:HyperBackupVault",
      args: [
        ["SynoFinder", "1.9.1-0901"],
        ["HyperBackupVault", "4.3.0-4324"],
        ["Virtualization", "2.8.0-13004"],
      ],
    };
    expect(fr(failed)).toBe(
      "Hyper Backup Vault n'a pas pu être mis à jour : DSM n'a pas installé la nouvelle version. Mis à jour avant lui : Universal Search. Pas essayé : Virtual Machine Manager.",
    );
    expect(en(failed)).toBe(
      "Hyper Backup Vault could not be updated: DSM did not install the new version. Updated before it: Universal Search. Not tried: Virtual Machine Manager.",
    );
  });

  it("sans la liste demandée (ordre d'avant), nomme au moins le paquet en cause", () => {
    expect(fr({ state: "failed", detail: "dsm:Virtualization" })).toBe(
      "Virtual Machine Manager n'a pas pu être mis à jour : DSM a refusé la mise à jour.",
    );
  });

  it("dit les paquets mis à jour, d'après l'ordre ou d'après le journal", () => {
    expect(fr({ args: [["SynoFinder", "1.9.1-0901"]] })).toBe(
      "Universal Search mis à jour (1.9.1-0901).",
    );
    expect(fr({ detail: "updated SynoFinder,Virtualization" })).toBe(
      "Paquets mis à jour : Universal Search, Virtual Machine Manager.",
    );
  });

  it("dit DSM, SSH et Telnet", () => {
    expect(fr({ act: "dsm.update", detail: "DSM 7.4.1-90080 Update 2" })).toBe(
      "DSM mis à jour : 7.4.1-90080 Update 2. Le NAS a redémarré.",
    );
    expect(fr({ act: "access.close", detail: "closed", args: "telnet" })).toBe(
      "Telnet fermé.",
    );
    expect(
      fr({ act: "access.open", detail: "closed", args: ["ssh", 60] }),
    ).toBe("SSH ouvert pour 1 heure, puis refermé.");
    expect(
      fr({
        act: "access.open",
        detail: "open:1800000000:22",
        args: ["ssh", 60],
      }),
    ).toBe(
      "SSH ouvert jusqu'à 9:00, port 22, puis refermé par le NAS lui-même.",
    );
  });

  it("dit un conteneur redémarré, par son nom", () => {
    const act = "containers.restart";
    expect(fr({ act, detail: "restarted web", args: ["3f", "web"] })).toBe(
      "Conteneur web redémarré.",
    );
    expect(
      fr({ act, state: "failed", detail: "not_running", args: ["3f", "web"] }),
    ).toBe(
      "Le conteneur web n'a pas redémarré : il ne tourne pas une minute après.",
    );
    expect(fr({ act, detail: "restarted web" })).toBe(
      "Conteneur web redémarré.",
    );
  });

  it("dit des droits retirés tout de suite, et ceux qui attendent leur heure", () => {
    const act = "rights.change";
    expect(fr({ act, detail: "rights" })).toBe("Droits de ce NAS changés.");
    expect(
      fr({ act, detail: "rights:1800000000:access.open,folders.read" }),
    ).toBe(
      "Droits de ce NAS changés. À partir du 15/01/2027 à 9:00 : ouvrir SSH pour un temps limité, lire le poids des dossiers.",
    );
  });

  it("dit ce que changent des droits avant de les signer", () => {
    const plan = (now: Right[], waiting: Right[], wanted: Right[]) =>
      rightsPlanText({ now, waiting, wanted }, "fr");
    expect(plan([], [], ["containers.restart", "folders.read"])).toBe(
      "Permis dans 24 heures : redémarrer un conteneur, lire le poids des dossiers. Ce NAS l'écrit dès maintenant au Journal de DSM, pour que vous puissiez refuser.",
    );
    expect(plan(["dsm.update", "rights.change"], [], ["rights.change"])).toBe(
      "Retiré tout de suite : mettre à jour DSM.",
    );
    expect(plan([], ["access.close"], [])).toBe(
      "Annulé : fermer SSH et Telnet.",
    );
  });

  it("suit un ordre signé : une phrase entière, ou l'état et son issue", () => {
    const row = (act: string, state: string, detail: string | null) =>
      followedText(
        { id: "0d", act, at: "", state, code: null, detail },
        "fr",
        "Europe/Paris",
      );
    expect(row("rights.change", "done", "rights:1800000000:access.close")).toBe(
      "Droits de ce NAS changés. À partir du 15/01/2027 à 9:00 : fermer SSH et Telnet.",
    );
    expect(row("containers.restart", "done", "restarted web")).toBe(
      "Conteneur web redémarré.",
    );
    expect(row("access.open", "done", "open:1800000000:6922")).toBe(
      "Fait : ouvert, port 6922 ; le NAS le referme lui-même à 9:00.",
    );
    expect(row("containers.restart", "refused", "expired")).toMatch(
      /^Refusé : .+\.$/,
    );
    expect(row("dsm.update", "done", null)).toBe("Fait.");
  });

  it("dit un refus et une absence de réponse", () => {
    expect(fr({ state: "refused", detail: "time" })).toMatch(
      /^Mise à jour des paquets refusée : l'horloge/,
    );
    expect(fr({ state: "expired" })).toMatch(/n'a pas répondu à temps/);
  });
});

describe("les lignes de Fulmar au journal de DSM", () => {
  const said = (text: string) => fulmarLine(text, PACKAGES, "fr", TZ);

  it("ne se disent de Fulmar que sous le compte SYSTEM", () => {
    const text = "Fulmar: signed order 5bd0f7f9 packages.update done.";
    const of = (account: string | null) =>
      fulmarEvent({ account, event: text }, PACKAGES, "fr", TZ);
    expect(of("SYSTEM")).toMatchObject({ source: "fulmar", who: "Fulmar" });
    expect(of("paul")).toBeNull();
    expect(of("system")).toBeNull();
    expect(of(null)).toBeNull();
  });

  it("annoncent un droit de plus, puis qu'il vaut", () => {
    const line =
      "Fulmar: access.open will be allowed on this NAS from 2026-12-24 10:00 (signed order 5bd0f7f9). Not you? Disable the Fulmar task in Task Scheduler.";
    // L'issue de l'ordre dit la même chose.
    expect(said(line)?.stage).toBe("echo");
    expect(said("Fulmar: access.open is now allowed on this NAS.")).toEqual({
      order: null,
      stage: "end",
      level: "warning",
      text: "Désormais permis sur ce NAS : ouvrir SSH pour un temps limité.",
    });
  });

  it("se lisent en clair, l'ordre reconnu", () => {
    expect(
      said(
        "Fulmar: signed order 5bd0f7f9 packages.update done: updated SynoFinder.",
      ),
    ).toEqual({
      order: "5bd0f7f9",
      stage: "end",
      level: "ok",
      text: "Universal Search mis à jour.",
    });
    expect(
      said(
        "Fulmar: signed order 5bd0f7f9 packages.update failed: version:HyperBackupVault.",
      ),
    ).toMatchObject({ level: "warning", stage: "end" });
    expect(
      said(
        "Fulmar: signed order 284c086b dsm.update done: DSM 7.4.1-90080 Update 2.",
      )?.text,
    ).toBe("DSM mis à jour : 7.4.1-90080 Update 2. Le NAS a redémarré.");
    expect(
      said("Fulmar: signed order 5bd0f7f9 packages.update accepted (key 1/1)."),
    ).toMatchObject({ order: "5bd0f7f9", stage: "start" });
  });

  it("disent le programme mis à jour et SSH refermé", () => {
    expect(
      said("Fulmar: program update 7fa843f4 accepted (key 1/1).")?.text,
    ).toBe(
      "Programme de Fulmar mis à jour sur ce NAS, signé par une de vos clés (empreinte 7fa843f4).",
    );
    expect(said("Fulmar: SSH closed, its time is over.")?.text).toBe(
      "SSH refermé : l'heure est passée.",
    );
  });

  it("une ligne inconnue de Fulmar reste telle quelle, une autre n'est pas à lui", () => {
    expect(said("Fulmar: something new.")).toMatchObject({
      text: "something new",
      order: null,
    });
    expect(said("Package [Universal Search] has been updated.")).toBeNull();
  });
});

const event = (
  at: string,
  over: Partial<ActivityEvent> = {},
): ActivityEvent => ({
  at,
  day: "Aujourd'hui",
  time: "10:00",
  level: "ok",
  source: "settings",
  who: "SYSTEM",
  text: "x",
  ...over,
});

describe("les ordres du hub dans Activité", () => {
  const ctx = {
    packages: PACKAGES,
    lang: "fr" as const,
    tz: TZ,
    now: new Date("2026-12-23T09:00:00.000Z"),
  };

  it("remplacent la ligne du journal, à leur heure, sans doublon", () => {
    const log = event("2026-12-21T09:58:00.000Z", {
      source: "fulmar",
      order: "2f7d28a7",
    });
    const other = event("2026-12-21T09:59:00.000Z");
    const got = withOrders(
      [other, log],
      [row({ args: [["SynoFinder", "1.9.1-0901"]] })],
      ctx,
    );
    expect(got.map((e) => [e.source, e.text])).toEqual([
      ["settings", "x"],
      ["fulmar", "Universal Search mis à jour (1.9.1-0901)."],
    ]);
  });

  it("un ordre plus vieux que le journal lu se range à sa place", () => {
    const got = withOrders([event("2026-12-22T09:00:00.000Z")], [row({})], ctx);
    expect(got.map((e) => e.source)).toEqual(["settings", "fulmar"]);
    expect(got[1].who).toBe("Fulmar");
  });
});

describe("ce qui reste à dire dans À faire", () => {
  const now = new Date("2026-12-23T09:00:00.000Z");
  const nas = { packages: PACKAGES, dsmUpdate: null };
  const vmm = row({ state: "failed", detail: "version:Virtualization" });
  const vault = row({
    id: "5bd0f7f9".padEnd(64, "0"),
    state: "failed",
    detail: "version:HyperBackupVault",
    at: "2026-12-22T15:11:00.000Z",
  });

  it("un échec dont le paquet est à jour depuis est réglé, et ne reste pas", () => {
    expect(orderSolved(vmm, [vmm], nas)).toBe(true);
    expect(openOrders([vmm], nas, now)).toEqual([]);
  });

  it("un paquet toujours en retard reste, seul son dernier essai", () => {
    const before = row({ state: "failed", detail: "dsm:HyperBackupVault" });
    expect(orderSolved(vault, [vault, before], nas)).toBe(false);
    expect(openOrders([vault, before], nas, now)).toEqual([vault]);
  });

  it("un ordre fait se voit un jour, puis se lit dans Activité", () => {
    const done = row({ updated: "2026-12-22T15:00:00.000Z" });
    expect(openOrders([done], nas, now)).toEqual([done]);
    expect(
      openOrders([done], nas, new Date("2026-12-24T09:00:00.000Z")),
    ).toEqual([]);
  });

  it("un ordre en route se voit toujours", () => {
    const sent = row({ state: "sent" });
    expect(openOrders([sent], nas, now)).toEqual([sent]);
  });
});
