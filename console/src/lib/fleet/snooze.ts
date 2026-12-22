// « Plus tard » (2026-12-21) : vider « À faire » de ce qu'on sait mais qu'on fera plus tard (un
// disque faible sans budget tout de suite), comme on archive ses courriels. Une pause vaut pour
// un contrôle d'un NAS, jusqu'à une date, et pour la situation vue à ce moment : l'état du
// contrôle et les sujets en cause (le volume, le disque, le certificat), sans leurs valeurs, qui
// bougent à chaque relevé. Un état qui change ou un sujet de plus : la ligne revient tout de
// suite. Jamais une action sur le NAS. Pour un NAS du hub, c'est le hub qui la tient
// (`nas_agent/aside.py`, 2026-12-22) ; ici, celles des NAS de démonstration. La mémoire n'en garde que
// l'empreinte (SHA-256) : ni élément ni valeur venus du NAS n'y sont écrits.

import { createHash } from "node:crypto";
import type { Check, Nas } from "./types";

export interface SnoozeRule {
  nasId: string;
  checkId: string;
  /** Date ISO : la ligne revient à cette heure-là. */
  until: string;
  note: string;
  /** L'empreinte de la situation au moment de la pause (`situationKey`). */
  key: string;
}

/** Le sujet d'un élément en cause : ce qui précède « : » (« /volume1: 83 % »), sinon tout. */
function subject(item: string): string {
  const cut = item.search(/ ?: /);
  return (cut > 0 ? item.slice(0, cut) : item).trim();
}

/** L'empreinte de la situation d'un contrôle : son état et ses sujets en cause, triés, sans
 * leurs valeurs. */
export function situationKey(check: Pick<Check, "status" | "items">): string {
  const subjects = [...new Set(check.items.map(subject))].sort();
  return createHash("sha256")
    .update(`${check.status}|${subjects.join("\n")}`)
    .digest("hex");
}

/** La pause qui tient pour ce contrôle de ce NAS maintenant, ou rien. */
export function activeSnooze(
  rules: readonly SnoozeRule[],
  nasId: string,
  check: Pick<Check, "id" | "status" | "items">,
  now: Date,
): SnoozeRule | null {
  const rule = rules.find((r) => r.nasId === nasId && r.checkId === check.id);
  if (!rule) return null;
  if (Date.parse(rule.until) <= now.getTime()) return null;
  return rule.key === situationKey(check) ? rule : null;
}

/** Le NAS avec ses contrôles en pause marqués : ils ne comptent plus (`followed: false`) et
 * gardent leur échéance et leur note. Le même objet s'il n'y a rien à marquer. */
export function applySnooze(
  nas: Nas,
  rules: readonly SnoozeRule[],
  now: Date,
): Nas {
  if (!rules.some((r) => r.nasId === nas.id)) return nas;
  let changed = false;
  const checks = nas.checks.map((c) => {
    const rule = activeSnooze(rules, nas.id, c, now);
    if (!rule) return c;
    changed = true;
    return {
      ...c,
      followed: false,
      snoozed: { until: rule.until, note: rule.note },
    };
  });
  return changed ? { ...nas, checks } : nas;
}

const DAY = 86_400_000;

/** L'échéance d'une pause : « 1w », « 1m », « 3m », ou une date « AAAA-MM-JJ » (ce jour-là à
 * minuit UTC). `null` : passée, à plus d'un an, ou illisible. */
export function untilFrom(choice: string, now: Date): string | null {
  let at: Date;
  if (choice === "1w") at = new Date(now.getTime() + 7 * DAY);
  else if (choice === "1m" || choice === "3m") {
    at = new Date(now);
    at.setUTCMonth(at.getUTCMonth() + (choice === "1m" ? 1 : 3));
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(choice)) {
    at = new Date(`${choice}T00:00:00.000Z`);
    if (Number.isNaN(at.getTime())) return null;
  } else return null;
  if (at.getTime() <= now.getTime() || at.getTime() > now.getTime() + 366 * DAY)
    return null;
  return at.toISOString();
}

/** La note d'une pause : une ligne, 140 caractères au plus. */
export function cleanNote(note: string): string {
  const printable = Array.from(note, (ch) => {
    const code = ch.charCodeAt(0);
    return code < 32 || code === 127 ? " " : ch;
  }).join("");
  return printable.replace(/\s+/g, " ").trim().slice(0, 140);
}
