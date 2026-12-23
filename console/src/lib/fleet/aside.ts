import "server-only";

import type { Texts } from "@/i18n";
import { fleetMembers, isHub } from "@/lib/agents/config";
import { dropReads } from "@/lib/agents/read";
import {
  endLater,
  readAside,
  saveIgnored,
  saveItem,
  saveLater,
} from "@/lib/agents/setup";
import { memory } from "@/lib/store/memory";
import { applyFollow, type FollowRule } from "./follow";
import { activeSnooze, applySnooze, cleanNote, situationKey } from "./snooze";
import type { Check, Nas } from "./types";

// « Ignorer » et « Plus tard » (revue du 2026-12-21, étape 3) : pour un NAS du hub, c'est le hub
// qui les tient. Son rapport marque les contrôles mis de côté, et le téléphone comme les alertes
// les suivent. La mémoire de la console ne garde plus que les choix faits sur un NAS que le hub ne
// tient pas (démonstration, agents d'un fichier). Les choix d'avant partent au hub d'eux-mêmes.

export type AsideResult = { ok: true } | { ok: false; reason: Texts };

const NO_MEMORY: Texts = {
  en: "The console has no memory (NAS_CONSOLE_MEMORY_FILE): the choice cannot be kept.",
  fr: "La console n'a pas de mémoire (NAS_CONSOLE_MEMORY_FILE) : le choix ne peut pas être retenu.",
};

/** Les NAS que le hub tient ; `null` sans hub. */
function hubNas(): Set<string> | null {
  return isHub() ? new Set(fleetMembers().map((m) => m.id)) : null;
}

function result(
  r: { ok: true } | { ok: false; error: Texts },
  drop: string[] | null,
): AsideResult {
  if (!r.ok) return { ok: false, reason: r.error };
  dropReads(drop);
  return { ok: true };
}

/** Ne plus suivre un contrôle, ou le suivre à nouveau, sur un NAS ou sur tout le parc (« * »). */
export async function ignoreCheck(
  scope: string,
  checkId: string,
  ignored: boolean,
): Promise<AsideResult> {
  const hub = hubNas();
  if (hub && (scope === "*" || hub.has(scope))) {
    const r = result(
      await saveIgnored(scope, checkId, ignored),
      scope === "*" ? null : [scope],
    );
    // Un choix d'avant resté dans la console s'efface avec celui du hub.
    if (r.ok && !ignored) memory().setFollow(scope, checkId, true);
    return r;
  }
  if (!memory().persistent) return { ok: false, reason: NO_MEMORY };
  memory().setFollow(scope, checkId, !ignored);
  return { ok: true };
}

/** Mettre un contrôle en pause jusqu'à une date, pour la situation lue maintenant. */
export async function postponeCheck(
  nasId: string,
  check: Check,
  until: string,
  note: string,
): Promise<AsideResult> {
  const clean = cleanNote(note);
  if (hubNas()?.has(nasId))
    return result(await saveLater(nasId, check.id, until, clean), [nasId]);
  if (!memory().persistent) return { ok: false, reason: NO_MEMORY };
  memory().setSnooze({
    nasId,
    checkId: check.id,
    until,
    note: clean,
    key: situationKey(check),
  });
  return { ok: true };
}

/** Lever une pause : la ligne revient dans « À faire ». */
export async function resumeCheck(
  nasId: string,
  checkId: string,
): Promise<AsideResult> {
  memory().clearSnooze(nasId, checkId);
  return hubNas()?.has(nasId)
    ? result(await endLater(nasId, checkId), [nasId])
    : { ok: true };
}

const NOT_HELD: Texts = {
  en: "Fictitious NAS, or one this hub does not hold: nothing is kept.",
  fr: "NAS fictif, ou que ce hub ne tient pas : rien n'est retenu.",
};

/** Un disque seul, depuis Stockage (2026-12-23) : ses compteurs sont gardés par le hub, qui le
 * fait revenir dès que l'un d'eux monte. La console n'en garde rien. */
export async function setItemAside(
  nasId: string,
  checkId: string,
  name: string,
  kind: "ignored" | "later" | "follow",
  until: string | null,
  note: string,
): Promise<AsideResult> {
  if (!hubNas()?.has(nasId)) return { ok: false, reason: NOT_HELD };
  return result(
    await saveItem(nasId, checkId, name, kind, until, cleanNote(note)),
    [nasId],
  );
}

/** Tout ce qu'on ne suit plus, du hub et de la console, pour le filtre « Ignorés ». */
export async function ignoredRules(): Promise<FollowRule[]> {
  const kept = hubNas() ? await readAside() : null;
  const rules = [
    ...(kept?.everywhere ?? []).map((checkId) => ({ scope: "*", checkId })),
    ...Object.entries(kept?.nas ?? {}).flatMap(([scope, v]) =>
      v.ignored.map((checkId) => ({ scope, checkId })),
    ),
    ...memory().unfollowed(),
  ];
  const seen = new Set<string>();
  return rules.filter((r) => {
    const key = `${r.scope} ${r.checkId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Les choix de la console appliqués aux NAS lus ; ceux du hub sont déjà dans leur rapport. */
export async function applyAside(list: Nas[], now: Date): Promise<Nas[]> {
  const m = memory();
  const hub = hubNas();
  const local = m.unfollowed();
  const snoozes = m.snoozes();
  const others =
    hub && list.some((n) => !hub.has(n.id))
      ? ((await readAside())?.everywhere ?? []).map((checkId) => ({
          scope: "*",
          checkId,
        }))
      : [];
  const seen = list.map((nas) =>
    applySnooze(
      applyFollow(nas, hub?.has(nas.id) ? local : [...local, ...others]),
      snoozes,
      now,
    ),
  );
  if (hub) await moveToHub(hub, list, now);
  return seen;
}

/** Ce qu'on a déjà tenté de porter depuis le démarrage : un hub qui refuse n'est pas relancé à
 * chaque page. */
const tried = new Set<string>();

async function moveToHub(
  hub: Set<string>,
  list: Nas[],
  now: Date,
): Promise<void> {
  const m = memory();
  const fresh = (key: string) => {
    if (tried.has(key)) return false;
    tried.add(key);
    return true;
  };
  for (const r of m.unfollowed()) {
    if (r.scope !== "*" && !hub.has(r.scope)) continue;
    if (!fresh(`${r.scope} ${r.checkId}`)) continue;
    if ((await ignoreCheck(r.scope, r.checkId, true)).ok) {
      m.setFollow(r.scope, r.checkId, true);
      tried.delete(`${r.scope} ${r.checkId}`);
    }
  }
  for (const s of m.snoozes()) {
    if (!hub.has(s.nasId)) continue;
    const check = list
      .find((n) => n.id === s.nasId)
      ?.checks.find((c) => c.id === s.checkId);
    // Une pause qui ne tient plus (situation changée, NAS pas encore lu) reste où elle est.
    if (!check || !activeSnooze([s], s.nasId, check, now)) continue;
    if (!fresh(`${s.nasId} ${s.checkId} ${s.until}`)) continue;
    if ((await postponeCheck(s.nasId, check, s.until, s.note)).ok)
      m.clearSnooze(s.nasId, s.checkId);
  }
}
