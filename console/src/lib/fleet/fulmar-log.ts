import { type Locale, tr } from "@/i18n";
import {
  OPEN_FOR,
  type OpenMinutes,
  ORDER_STATES,
  type OrderRow,
  outcomeText,
  reasonText,
  settled,
} from "@/lib/agents/orders";
import { RIGHT_LABEL, type Right, rightsChange } from "@/lib/agents/releveur";
import { formatClock, formatDayTitle } from "@/lib/agents/time";
import type { ActivityEvent, Nas, Package } from "./types";

// Ce que Fulmar a fait sur un NAS, dit en clair (retour d'essai du 2026-12-23) : les ordres signés
// que le hub garde, et les lignes que le programme écrit lui-même au journal de DSM, sous le compte
// SYSTEM. Une seule façon de le dire, dans « À faire » comme dans « Activité ».

const ACT_NOUN: Record<string, { en: string; fr: string }> = {
  "dsm.update": { en: "DSM update", fr: "Mise à jour de DSM" },
  "packages.update": { en: "Package update", fr: "Mise à jour des paquets" },
  "access.close": { en: "Closing access", fr: "Fermeture d'un accès" },
  "access.open": { en: "Opening SSH", fr: "Ouverture de SSH" },
  "containers.restart": {
    en: "Container restart",
    fr: "Relance d'un conteneur",
  },
  "rights.change": { en: "Change of rights", fr: "Modification des droits" },
};

/** Des droits nommés dans une phrase, d'après leurs mots de protocole. */
function rightsText(names: string, lang: Locale): string {
  return names
    .split(",")
    .map((r) => RIGHT_LABEL[r as Right]?.[lang] ?? r)
    .map(inline)
    .join(", ");
}

/** Ce que change une nouvelle liste de droits, avant de la signer. */
export function rightsPlanText(
  { wanted, now, waiting }: { wanted: Right[]; now: Right[]; waiting: Right[] },
  lang: Locale,
): string {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const { added, removed, cancelled } = rightsChange(now, waiting, wanted);
  const names = (list: Right[]) => rightsText(list.join(","), lang);
  return [
    removed.length
      ? t(
          `Removed at once: ${names(removed)}.`,
          `Retiré tout de suite : ${names(removed)}.`,
        )
      : null,
    cancelled.length
      ? t(`Cancelled: ${names(cancelled)}.`, `Annulé : ${names(cancelled)}.`)
      : null,
    added.length
      ? t(
          `Allowed in 24 hours: ${names(added)}. This NAS writes it in the DSM log right away, so that you can refuse.`,
          `Permis dans 24 heures : ${names(added)}. Ce NAS l'écrit dès maintenant au Journal de DSM, pour que vous puissiez refuser.`,
        )
      : null,
  ]
    .filter(Boolean)
    .join(" ");
}

function rightsChanged(row: Said, lang: Locale, tz: string): string {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const changed = t("Rights of this NAS changed.", "Droits de ce NAS changés.");
  const added = /^rights:(\d{1,11}):([a-z.,]+)$/.exec(row.detail ?? "");
  if (!added) return changed;
  const from = new Date(Number(added[1]) * 1000);
  const day = new Intl.DateTimeFormat(lang === "fr" ? "fr-FR" : "en-GB", {
    dateStyle: "short",
    timeZone: tz,
  }).format(from);
  const at = formatClock(from.toISOString(), tz, lang);
  const names = rightsText(added[2], lang);
  return `${changed} ${t(`From ${day} at ${at}: ${names}.`, `À partir du ${day} à ${at} : ${names}.`)}`;
}

function restartText(row: Said, lang: Locale): string | null {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const name =
    Array.isArray(row.args) && typeof row.args[1] === "string"
      ? row.args[1]
      : (/^restarted (.+)$/.exec(row.detail ?? "")?.[1] ?? null);
  if (!name) return null;
  if (row.state === "done")
    return t(`Container ${name} restarted.`, `Conteneur ${name} redémarré.`);
  if (row.state === "failed" && row.detail === "not_running")
    return t(
      `Container ${name} did not restart: it is not running a minute later.`,
      `Le conteneur ${name} n'a pas redémarré : il ne tourne pas une minute après.`,
    );
  return null;
}

/** Un ordre suivi là où on l'a signé : la phrase entière quand l'ordre la porte, sinon son état et
 * son issue. */
export function followedText(row: OrderRow, lang: Locale, tz: string): string {
  if (row.state === "done") {
    if (row.act === "rights.change") return rightsChanged(row, lang, tz);
    if (row.act === "containers.restart") {
      const said = restartText(row, lang);
      if (said) return said;
    }
  }
  const state = (ORDER_STATES[row.state] ?? ORDER_STATES.queued)[lang];
  const said = outcomeText(row, lang, tz);
  return said
    ? `${state}${lang === "fr" ? " : " : ": "}${inline(said)}.`
    : `${state}.`;
}

/** Pourquoi un paquet n'a pas été mis à jour, dit de lui (`run_packages` du programme). */
const PACKAGE_WHY: Record<string, { en: string; fr: string }> = {
  dsm: { en: "DSM refused the update", fr: "DSM a refusé la mise à jour" },
  version: {
    en: "DSM did not install the new version",
    fr: "DSM n'a pas installé la nouvelle version",
  },
  timeout: {
    en: "the update did not finish in time",
    fr: "la mise à jour n'a pas fini à temps",
  },
  not_offered: {
    en: "Synology no longer offered this version",
    fr: "Synology ne proposait plus cette version",
  },
};

type Said = Pick<OrderRow, "act" | "state" | "detail" | "args">;

/** Une phrase reprise après deux-points : sans majuscule, sauf un nom propre ou un sigle. */
const inline = (text: string) =>
  /^(Synology|[A-Z]{2})/.test(text)
    ? text
    : text.charAt(0).toLowerCase() + text.slice(1);

/** Le paquet qui a arrêté l'ordre, et pourquoi ; null si l'échec ne tient pas à un paquet. */
export function culprit(row: Said): { id: string; why: string } | null {
  if (row.act !== "packages.update" || row.state !== "failed") return null;
  const m = /^([a-z_]+):([^:]+)$/.exec(row.detail ?? "");
  return m && PACKAGE_WHY[m[1]] ? { why: m[1], id: m[2] } : null;
}

const asked = (args: unknown): [string, string][] =>
  Array.isArray(args)
    ? args.filter(
        (a): a is [string, string] =>
          Array.isArray(a) &&
          typeof a[0] === "string" &&
          typeof a[1] === "string",
      )
    : [];

function packagesText(
  row: Said,
  packages: readonly Package[],
  lang: Locale,
): string | null {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const name = (id: string) => packages.find((p) => p.id === id)?.name ?? id;
  const list = asked(row.args);
  const failed = culprit(row);
  if (failed) {
    const at = list.findIndex(([id]) => id === failed.id);
    const before = at < 0 ? [] : list.slice(0, at).map(([id]) => name(id));
    const after = at < 0 ? [] : list.slice(at + 1).map(([id]) => name(id));
    return [
      t(
        `${name(failed.id)} could not be updated: ${PACKAGE_WHY[failed.why].en}.`,
        `${name(failed.id)} n'a pas pu être mis à jour : ${PACKAGE_WHY[failed.why].fr}.`,
      ),
      before.length
        ? t(
            `Updated before it: ${before.join(", ")}.`,
            `Mis à jour avant lui : ${before.join(", ")}.`,
          )
        : null,
      after.length
        ? t(
            `Not tried: ${after.join(", ")}.`,
            `Pas essayé${after.length > 1 ? "s" : ""} : ${after.join(", ")}.`,
          )
        : null,
    ]
      .filter(Boolean)
      .join(" ");
  }
  if (row.state !== "done") return null;
  const done: [string, string | null][] = list.length
    ? list
    : (row.detail ?? "")
        .replace(/^updated /, "")
        .split(",")
        .filter(Boolean)
        .map((id) => [id, null]);
  if (!done.length) return null;
  if (done.length === 1) {
    const version = done[0][1] ? ` (${done[0][1]})` : "";
    return t(
      `${name(done[0][0])} updated${version}.`,
      `${name(done[0][0])} mis à jour${version}.`,
    );
  }
  const names = done.map(([id]) => name(id)).join(", ");
  return t(`Packages updated: ${names}.`, `Paquets mis à jour : ${names}.`);
}

function openText(row: Said, lang: Locale, tz: string): string {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const open = /^open:(\d{1,11}):(\d{1,5})$/.exec(row.detail ?? "");
  if (open) {
    const at = formatClock(
      new Date(Number(open[1]) * 1000).toISOString(),
      tz,
      lang,
    );
    return t(
      `SSH open until ${at}, port ${open[2]}, then closed by the NAS itself.`,
      `SSH ouvert jusqu'à ${at}, port ${open[2]}, puis refermé par le NAS lui-même.`,
    );
  }
  const minutes = Array.isArray(row.args) ? row.args[1] : null;
  const span = OPEN_FOR[minutes as OpenMinutes]?.[lang];
  const opened = span
    ? t(`SSH open for ${span}`, `SSH ouvert pour ${span}`)
    : t("SSH open for a limited time", "SSH ouvert pour un temps limité");
  if (row.detail === "extended")
    return t(
      `${opened}, extended by the next order.`,
      `${opened}, prolongé par l'ordre suivant.`,
    );
  if (row.detail === "stopped")
    return t(
      `${opened}, closed early: the Fulmar program stopped or restarted.`,
      `${opened}, refermé avant l'heure : le programme de Fulmar s'est arrêté ou a redémarré.`,
    );
  return row.detail === "closed"
    ? t(`${opened}, then closed.`, `${opened}, puis refermé.`)
    : `${opened}.`;
}

/** Ce qu'un ordre signé a fait, ou pourquoi il n'a rien fait. */
export function orderText(
  row: Said,
  packages: readonly Package[],
  lang: Locale,
  tz: string,
): string {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const noun = (ACT_NOUN[row.act] ?? { en: row.act, fr: row.act })[lang];
  if (row.act === "packages.update") {
    const said = packagesText(row, packages, lang);
    if (said) return said;
  }
  if (row.act === "containers.restart") {
    const said = restartText(row, lang);
    if (said) return said;
  }
  if (row.state === "done") {
    if (row.act === "rights.change") return rightsChanged(row, lang, tz);
    if (row.act === "access.open") return openText(row, lang, tz);
    if (row.act === "access.close") {
      const what = row.args === "telnet" ? "Telnet" : "SSH";
      return row.args === undefined || row.args === null
        ? t("SSH or Telnet closed.", "SSH ou Telnet fermé.")
        : t(`${what} closed.`, `${what} fermé.`);
    }
    if (row.act === "dsm.update") {
      const version = (row.detail ?? "").replace(/^DSM /, "");
      return version
        ? t(
            `DSM updated: ${version}. The NAS restarted.`,
            `DSM mis à jour : ${version}. Le NAS a redémarré.`,
          )
        : t(
            "DSM updated. The NAS restarted.",
            "DSM mis à jour. Le NAS a redémarré.",
          );
    }
    return t(`${noun}: done.`, `${noun} : fait.`);
  }
  if (row.act === "access.open" && row.detail === "still_open")
    return t(
      "SSH did not close at its time; the NAS tries again every minute.",
      "SSH ne s'est pas refermé à l'heure ; le NAS réessaie chaque minute.",
    );
  if (row.state === "expired")
    return t(
      `${noun} without an answer: ${inline(reasonText("expired", lang))}.`,
      `${noun} sans réponse : ${inline(reasonText("expired", lang))}.`,
    );
  if (row.state === "failed" || row.state === "refused") {
    const why = row.detail ? inline(reasonText(row.detail, lang)) : null;
    const what =
      row.state === "failed"
        ? t(`${noun} failed`, `${noun} échouée`)
        : t(`${noun} refused`, `${noun} refusée`);
    return why ? t(`${what}: ${why}.`, `${what} : ${why}.`) : `${what}.`;
  }
  const state = inline((ORDER_STATES[row.state] ?? ORDER_STATES.queued)[lang]);
  return t(`${noun}: ${state}.`, `${noun} : ${state}.`);
}

export interface FulmarLine {
  /** Les huit premiers caractères de l'ordre, s'il s'agit d'un ordre. */
  order: string | null;
  /** `start` : l'ordre est accepté, son issue suit ; `echo` : une autre ligne le dit déjà. */
  stage: "start" | "end" | "echo";
  level: "ok" | "warning";
  text: string;
}

/** Une ligne écrite par le programme de Fulmar au journal de DSM ; null si elle n'est pas de lui.
 * Une ligne qu'on ne connaît pas reste telle quelle : rien de ce qu'il a fait ne se perd. */
export function fulmarLine(
  event: string,
  packages: readonly Package[],
  lang: Locale,
  tz: string,
): FulmarLine | null {
  if (!event.startsWith("Fulmar: ")) return null;
  const line = event.slice(8).replace(/\.$/, "");
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const say = (
    text: string,
    level: FulmarLine["level"] = "ok",
    stage: FulmarLine["stage"] = "end",
    order: string | null = null,
  ): FulmarLine => ({ order, stage, level, text });

  const started = /^signed order ([0-9a-f]{8}) ([a-z.]+) accepted \(/.exec(
    line,
  );
  if (started) {
    const noun = (ACT_NOUN[started[2]] ?? { en: started[2], fr: started[2] })[
      lang
    ];
    return say(
      t(
        `${noun}: order checked and started.`,
        `${noun} : ordre vérifié et lancé.`,
      ),
      "ok",
      "start",
      started[1],
    );
  }
  const ended =
    /^signed order ([0-9a-f]{8}) ([a-z.]+) (done|failed)(?:: (.*))?$/.exec(
      line,
    );
  if (ended)
    return say(
      orderText(
        {
          act: ended[2],
          state: ended[3],
          detail: ended[4] ?? null,
          args: null,
        },
        packages,
        lang,
        tz,
      ),
      ended[3] === "failed" ? "warning" : "ok",
      "end",
      ended[1],
    );
  const refused = /^signed order ([0-9a-f]{8}) refused: (.+)$/.exec(line);
  if (refused) {
    const why = inline(reasonText(refused[2], lang));
    return say(
      t(`Signed order refused: ${why}.`, `Ordre signé refusé : ${why}.`),
      "warning",
      "end",
      refused[1],
    );
  }
  const program =
    /^program update ([0-9a-f]{8}) (?:(accepted) \(.*\)|refused: (.+))$/.exec(
      line,
    );
  if (program)
    return program[2]
      ? say(
          t(
            `Fulmar's program updated on this NAS, signed by one of your passkeys (fingerprint ${program[1]}).`,
            `Programme de Fulmar mis à jour sur ce NAS, signé par une de vos clés (empreinte ${program[1]}).`,
          ),
        )
      : say(
          t(
            `Update of Fulmar's program refused: ${inline(reasonText(program[3], lang))}.`,
            `Mise à jour du programme de Fulmar refusée : ${inline(reasonText(program[3], lang))}.`,
          ),
          "warning",
        );
  // L'issue de l'ordre, écrite juste après, dit la même chose.
  if (line.startsWith("SSH open until ")) return say(line, "ok", "echo");
  if (/^[a-z.,]+ will be allowed on this NAS from /.test(line))
    return say(line, "warning", "echo");
  const allowed = /^([a-z.,]+) is now allowed on this NAS$/.exec(line);
  if (allowed) {
    const names = rightsText(allowed[1], lang);
    return say(
      t(
        `Now allowed on this NAS: ${names}.`,
        `Désormais permis sur ce NAS : ${names}.`,
      ),
      "warning",
    );
  }
  const known: Record<string, FulmarLine> = {
    "SSH closed, its time is over": say(
      t("SSH closed: its time is over.", "SSH refermé : l'heure est passée."),
    ),
    "SSH was closed before its time": say(
      t(
        "SSH had already been closed, before its time.",
        "SSH avait déjà été refermé, avant l'heure.",
      ),
    ),
    "stopping, SSH closed before its time": say(
      t(
        "SSH closed before its time: the Fulmar program was stopping.",
        "SSH refermé avant l'heure : le programme de Fulmar s'arrêtait.",
      ),
    ),
    "could not close SSH at its time, trying again every minute": say(
      t(
        "SSH did not close at its time; the NAS tries again every minute.",
        "SSH ne s'est pas refermé à l'heure ; le NAS réessaie chaque minute.",
      ),
      "warning",
    ),
    "could not close SSH before stopping, trying again": say(
      t(
        "SSH did not close before the program stopped; it tries again.",
        "SSH ne s'est pas refermé avant l'arrêt du programme ; il réessaie.",
      ),
      "warning",
    ),
  };
  return known[line] ?? say(line);
}

/** Ce qu'une ligne de Fulmar change à un événement du journal : sa source, son auteur, son texte.
 * Seul le compte SYSTEM, celui du programme, parle en son nom : la même phrase écrite sous un autre
 * compte garde ce compte et sa source. */
export function fulmarEvent(
  entry: { account?: string | null; event?: string | null },
  packages: readonly Package[],
  lang: Locale,
  tz: string,
): (Partial<ActivityEvent> & { stage: FulmarLine["stage"] }) | null {
  const line =
    entry.account === "SYSTEM"
      ? fulmarLine(entry.event ?? "", packages, lang, tz)
      : null;
  return line
    ? {
        source: "fulmar",
        who: "Fulmar",
        text: line.text,
        level: line.level,
        order: line.order ?? undefined,
        stage: line.stage,
      }
    : null;
}

/** Sans les lignes qui en répètent une autre : un ordre lancé, quand son issue est là aussi. */
export function withoutEchoes<
  T extends ActivityEvent & { stage?: FulmarLine["stage"] },
>(events: T[]): Omit<T, "stage">[] {
  const ended = new Set(
    events.filter((e) => e.stage === "end" && e.order).map((e) => e.order),
  );
  return events
    .filter(
      (e) => e.stage !== "echo" && !(e.stage === "start" && ended.has(e.order)),
    )
    .map(({ stage: _stage, ...e }) => e);
}

/** Le journal d'un NAS avec les ordres que le hub garde : chacun à son heure, à la place de la
 * ligne du NAS qui en parle, et ceux que son journal ne montre plus. */
export function withOrders(
  events: ActivityEvent[],
  rows: readonly OrderRow[],
  ctx: { packages: readonly Package[]; lang: Locale; tz: string; now: Date },
): ActivityEvent[] {
  const known = new Set(rows.map((r) => r.id.slice(0, 8)));
  const orders = rows.map((r): ActivityEvent => {
    // SSH ouvert pour un temps se dit à l'heure où il s'ouvre ; le reste, quand il est fini.
    const at =
      settled(r.state) && r.act !== "access.open" ? (r.updated ?? r.at) : r.at;
    return {
      at,
      day: formatDayTitle(at, ctx.now, ctx.tz, ctx.lang),
      time: formatClock(at, ctx.tz, ctx.lang),
      level: ["failed", "refused", "expired"].includes(r.state)
        ? "warning"
        : "ok",
      source: "fulmar",
      who: "Fulmar",
      text: orderText(r, ctx.packages, ctx.lang, ctx.tz),
      order: r.id.slice(0, 8),
    };
  });
  return [...events.filter((e) => !e.order || !known.has(e.order)), ...orders]
    .map((e, i) => ({ e, i }))
    .sort((a, b) => (b.e.at ?? "").localeCompare(a.e.at ?? "") || a.i - b.i)
    .map(({ e }) => e);
}

type Readable = Pick<Nas, "packages" | "dsmUpdate">;

/** Un ordre qui a échoué est-il réglé depuis ? Son paquet est à jour, DSM aussi, ou un ordre
 * suivant a abouti. */
export function orderSolved(
  row: OrderRow,
  rows: readonly OrderRow[],
  nas: Readable,
): boolean {
  if (row.state === "done") return true;
  const failed = culprit(row);
  if (failed && nas.packages) {
    const now = nas.packages.find((p) => p.id === failed.id);
    return !now || now.update === null;
  }
  if (row.act === "packages.update" && nas.packages?.every((p) => !p.update))
    return true;
  if (row.act === "dsm.update" && nas.dsmUpdate?.available === null)
    return true;
  return rows.some(
    (r) =>
      r.act === row.act &&
      r.state === "done" &&
      r.at > row.at &&
      (r.act !== "access.close" ||
        JSON.stringify(r.args) === JSON.stringify(row.args)),
  );
}

const DAY_MS = 86_400_000;

/** Les ordres dont « À faire » a encore quelque chose à dire : ceux en route, les faits du jour, et
 * le dernier échec que rien n'a réglé. Tous les autres se lisent dans « Activité ». */
export function openOrders(
  rows: readonly OrderRow[],
  nas: Readable,
  now: Date,
): OrderRow[] {
  const age = (r: OrderRow) => now.getTime() - Date.parse(r.updated ?? r.at);
  const told = new Set<string>();
  return rows.filter((r) => {
    if (!settled(r.state)) return true;
    const first = !told.has(r.act);
    told.add(r.act);
    if (r.state === "done") return age(r) < DAY_MS;
    return first && age(r) < 30 * DAY_MS && !orderSolved(r, rows, nas);
  });
}
