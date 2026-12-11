import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { Nas } from "@/lib/fleet/types";
import { type Memory, openMemory } from "@/lib/store/memory";
import { offlineNas } from "./map";
import { knownName, settleName } from "./names";
import type { AgentConfig } from "./types";

const added: AgentConfig = {
  id: "0a1b2c3d",
  name: "192.0.2.20",
  place: "",
  url: "http://agent:8765/nas/0a1b2c3d",
  tokenEnv: "",
  autoName: true,
  member: true,
};
const hub: AgentConfig = { ...added, id: "local", name: "Ce NAS" };
const listed: AgentConfig = { ...added, name: "Atelier", autoName: false };

const silent = (agent: AgentConfig) =>
  offlineNas(agent, "DSM ne répond pas", "down", "fr");
/** Une lecture réussie : `name` est le nom que DSM a rendu, ou celui de l'agent s'il manque. */
const read = (agent: AgentConfig, name: string): Nas => ({
  ...silent(agent),
  agent: { kind: "ok", readAt: "2026-12-03T15:00:00Z" },
  name,
});

let dir: string;
let file: string;
let m: Memory;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nas-console-names-"));
  file = join(dir, "memory.sqlite");
  m = openMemory(file);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("le nom d'un NAS", () => {
  test("un NAS muet garde le nom de DSM, même après un redémarrage de la console", () => {
    expect(settleName(added, read(added, "Archives"), m, "fr").name).toBe(
      "Archives",
    );
    const restarted = openMemory(file);
    expect(settleName(added, silent(added), restarted, "fr").name).toBe(
      "Archives",
    );
    expect(knownName(added, restarted, "fr")).toBe("Archives");
  });

  test("une lecture sans le nom n'efface pas celui qu'on connaît", () => {
    settleName(added, read(added, "Archives"), m, "fr");
    expect(settleName(added, read(added, added.name), m, "fr").name).toBe(
      "Archives",
    );
  });

  test("un nom changé dans DSM remplace l'ancien", () => {
    settleName(added, read(added, "Archives"), m, "fr");
    settleName(added, read(added, "Archives-2"), m, "fr");
    expect(knownName(added, m, "fr")).toBe("Archives-2");
  });

  test("jamais lu : l'adresse, ou « ce NAS » dans la langue de la page", () => {
    expect(knownName(added, m, "fr")).toBe("192.0.2.20");
    expect(settleName(hub, silent(hub), m, "en").name).toBe("This NAS");
    expect(settleName(hub, silent(hub), m, "fr").name).toBe("Ce NAS");
  });

  test("un nom donné dans la configuration passe avant celui de DSM", () => {
    expect(settleName(listed, read(listed, "Atelier"), m, "fr").name).toBe(
      "Atelier",
    );
    expect(m.name(listed.id)).toBeNull();
  });

  test("un NAS retiré du parc emporte son nom", () => {
    settleName(added, read(added, "Archives"), m, "fr");
    m.forget(added.id);
    expect(m.name(added.id)).toBeNull();
    settleName(added, read(added, "Archives"), m, "fr");
    m.prune(["autre"]);
    expect(m.name(added.id)).toBeNull();
  });

  test("sans fichier de mémoire, le nom tient le temps du processus", () => {
    const none = openMemory(null);
    settleName(added, read(added, "Archives"), none, "fr");
    expect(settleName(added, silent(added), none, "fr").name).toBe("Archives");
    none.forget(added.id);
  });
});
