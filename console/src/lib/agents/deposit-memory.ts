// L'adresse de dépôt retenue : l'adresse de ce hub telle que les NAS la joignent, tapée une
// fois, proposée ensuite (refonte du 2026-12-16 : on la retapait pour chaque NAS et à chaque
// remplacement de texte, alors qu'une page ouverte par un nom du tailnet ne peut pas la
// deviner). Rien d'un NAS : son numéro au hasard, et l'adresse du hub qu'il emploie.

import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { validDeposit } from "./releveur";

const FILE = "deposit.json";
const MEMBER = /^[0-9a-f]{8}$/;

interface Memory {
  /** La dernière adresse employée, pour le prochain NAS. */
  last: string | null;
  /** Celle de chaque NAS, pour remplacer son texte sans la retaper. */
  nas: Record<string, string>;
}

function read(dir: string): Memory {
  const empty: Memory = { last: null, nas: {} };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(dir, FILE), "utf8"));
  } catch {
    return empty;
  }
  if (typeof raw !== "object" || raw === null) return empty;
  const { last, nas } = raw as { last?: unknown; nas?: unknown };
  const kept: Record<string, string> = {};
  if (typeof nas === "object" && nas !== null)
    for (const [id, address] of Object.entries(nas))
      if (
        MEMBER.test(id) &&
        typeof address === "string" &&
        validDeposit(address)
      )
        kept[id] = address;
  return {
    last: typeof last === "string" && validDeposit(last) ? last : null,
    nas: kept,
  };
}

function write(dir: string, memory: Memory): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `${FILE}.${process.pid}.tmp`);
  rmSync(tmp, { force: true });
  writeFileSync(tmp, JSON.stringify(memory), { mode: 0o600, flag: "wx" });
  renameSync(tmp, join(dir, FILE));
}

/** Retient l'adresse avec laquelle un texte vient d'être préparé. Ne lève jamais : un texte
 * préparé ne doit pas échouer pour un pense-bête. */
export function rememberDeposit(
  dir: string,
  nasId: string,
  address: string,
): void {
  if (!validDeposit(address)) return;
  try {
    const memory = read(dir);
    memory.last = address;
    if (MEMBER.test(nasId)) memory.nas[nasId] = address;
    write(dir, memory);
  } catch {
    // Disque plein, dossier en lecture seule : l'adresse se retapera.
  }
}

/** Oublie l'adresse d'un NAS retiré du parc. */
export function forgetDeposit(dir: string, nasId: string): void {
  try {
    const memory = read(dir);
    if (!(nasId in memory.nas)) return;
    delete memory.nas[nasId];
    write(dir, memory);
  } catch {
    // Rien à oublier.
  }
}

/** L'adresse à proposer : celle de ce NAS, sinon la dernière employée, sinon celle que la page
 * laisse deviner (`fromPage`, vide quand elle ne dit rien d'utile). */
export function proposedDeposit(
  dir: string,
  nasId: string | null,
  fromPage: string,
): string {
  const memory = read(dir);
  return (nasId ? memory.nas[nasId] : undefined) ?? memory.last ?? fromPage;
}
