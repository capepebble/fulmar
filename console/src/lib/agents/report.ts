// Le bilan du mois (conception 2026-11-26-bilan-du-mois) : ce que rend report.month de l'agent,
// lu sans confiance, et ses phrases. Fonctions pures.

import { type Locale, tr } from "@/i18n";
import { number, plural } from "@/lib/format";

export interface ReportIncident {
  checkId: string;
  title: string;
  status: "warning" | "failed";
  at: string;
  recoveredAt: string | null;
}

export interface MonthReport {
  month: string;
  inProgress: boolean;
  endState: {
    source: "frozen" | "current" | "none";
    ok: number;
    warning: number;
    failed: number;
    failing: {
      id: string;
      title: string;
      status: "warning" | "failed";
      /** Mis de côté dans la console : dit, mais pas compté. */
      aside: "ignored" | "later" | null;
    }[];
  };
  incidents: ReportIncident[];
  availability: { readPct: number | null; since: string | null };
  /** Redémarrages du NAS ; null : ce hub ne les relève pas encore. */
  restarts: string[] | null;
  vitals: {
    cpuAvg: number | null;
    cpuMax: number | null;
    memoryAvg: number | null;
    memoryMax: number | null;
    temperatureMax: number | null;
  } | null;
  volumes: {
    volume: string;
    startPct: number | null;
    endPct: number | null;
    grownBytes: number | null;
  }[];
  fulmar: {
    calls: number;
    denied: number;
    writes: { op: string; count: number }[];
    /** Actions menées à bien sur le NAS ; null : ce hub ne les compte pas encore. */
    orders: { op: string; count: number }[] | null;
  };
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const CONTROL = /\p{Cc}/gu;
const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
const str = (v: unknown, max = 80): string | null =>
  typeof v === "string" && v !== ""
    ? v.replace(CONTROL, "").slice(0, max) || null
    : null;
const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;
const count = (v: unknown): number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : 0;
const list = (v: unknown, max = 200): unknown[] =>
  Array.isArray(v) ? v.slice(0, max) : [];
const bad = (v: unknown): v is "warning" | "failed" =>
  v === "warning" || v === "failed";

const counts = (v: unknown): { op: string; count: number }[] =>
  list(v, 30).flatMap((raw) => {
    const w = rec(raw);
    const op = str(w.op, 60);
    return op && /^[a-z_.]+$/.test(op) ? [{ op, count: count(w.count) }] : [];
  });

export function mapReport(data: unknown): MonthReport | null {
  const d = rec(data);
  const month = str(d.month, 7);
  if (!month || !MONTH.test(month)) return null;
  const end = rec(d.end_state);
  const vitals = d.vitals ? rec(d.vitals) : null;
  const av = rec(d.availability);
  const fulmar = rec(d.fulmar);
  const source =
    end.source === "frozen" || end.source === "current" ? end.source : "none";
  return {
    month,
    inProgress: d.in_progress === true,
    endState: {
      source,
      ok: count(end.ok),
      warning: count(end.warning),
      failed: count(end.failed),
      failing: list(end.failing, 60).flatMap((raw) => {
        const f = rec(raw);
        const id = str(f.id);
        return id && bad(f.status)
          ? [
              {
                id,
                title: str(f.title) ?? id,
                status: f.status,
                aside:
                  f.aside === "ignored" || f.aside === "later" ? f.aside : null,
              },
            ]
          : [];
      }),
    },
    incidents: list(d.incidents).flatMap((raw) => {
      const i = rec(raw);
      const checkId = str(i.check_id);
      const at = str(i.at, 40);
      if (!checkId || !at || !bad(i.status)) return [];
      return [
        {
          checkId,
          title: str(i.title) ?? checkId,
          status: i.status,
          at,
          recoveredAt: str(i.recovered_at, 40),
        },
      ];
    }),
    availability: { readPct: num(av.read_pct), since: str(av.since, 40) },
    restarts: Array.isArray(d.restarts)
      ? list(d.restarts).flatMap((raw) => {
          const at = str(rec(raw).at, 40);
          return at && Number.isFinite(Date.parse(at)) ? [at] : [];
        })
      : null,
    vitals: vitals
      ? {
          cpuAvg: num(vitals.cpu_avg),
          cpuMax: num(vitals.cpu_max),
          memoryAvg: num(vitals.memory_avg),
          memoryMax: num(vitals.memory_max),
          temperatureMax: num(vitals.temperature_max),
        }
      : null,
    volumes: list(d.volumes, 32).flatMap((raw) => {
      const v = rec(raw);
      const volume = str(v.volume, 40);
      return volume
        ? [
            {
              volume,
              startPct: num(v.start_pct),
              endPct: num(v.end_pct),
              grownBytes: num(v.grown_bytes),
            },
          ]
        : [];
    }),
    fulmar: {
      calls: count(fulmar.calls),
      denied: count(fulmar.denied),
      writes: counts(fulmar.writes),
      orders: Array.isArray(fulmar.orders) ? counts(fulmar.orders) : null,
    },
  };
}

/** « volume_1 » de DSM, dit « Volume 1 ». */
export function volumeName(id: string): string {
  const n = id.match(/^volume_(\d+)$/)?.[1];
  return n ? `Volume ${n}` : id;
}

/** « 1 incident, résolu ; lu 99,8 % du temps ; Volume 1 à 64 % ; 1 mise à jour faite. » */
export function briefLine(r: MonthReport, lang: Locale): string {
  const parts: string[] = [];
  const open = r.incidents.filter((i) => !i.recoveredAt).length;
  const n = r.incidents.length;
  if (!n) parts.push(tr(lang, { en: "no incident", fr: "aucun incident" }));
  else {
    const what =
      lang === "en"
        ? plural(n, "incident", "incidents", lang)
        : plural(n, "incident", "incidents", lang);
    const state =
      open === 0
        ? tr(lang, {
            en: n > 1 ? "all resolved" : "resolved",
            fr: n > 1 ? "tous résolus" : "résolu",
          })
        : tr(lang, {
            en: `${open} still open`,
            fr: `${open} encore ${open > 1 ? "ouverts" : "ouvert"}`,
          });
    parts.push(`${what}, ${state}`);
  }
  if (r.availability.readPct !== null)
    parts.push(
      tr(lang, {
        en: `read ${number(r.availability.readPct, 1, lang)}% of the time`,
        fr: `lu ${number(r.availability.readPct, 1, lang)} % du temps`,
      }),
    );
  for (const v of r.volumes.slice(0, 3))
    if (v.endPct !== null)
      parts.push(
        tr(lang, {
          en: `${volumeName(v.volume)} at ${Math.round(v.endPct)}%`,
          fr: `${volumeName(v.volume)} à ${Math.round(v.endPct)} %`,
        }),
      );
  const text = parts.join(lang === "en" ? "; " : " ; ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/** Les `n` derniers mois (UTC), le plus récent d'abord. */
export function monthsBack(
  now: Date,
  n: number,
  lang: Locale,
): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = [];
  for (let i = 0; i < n; i++) {
    const d = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1),
    );
    out.push({
      value: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`,
      label: new Intl.DateTimeFormat(lang, {
        month: "long",
        year: "numeric",
        timeZone: "UTC",
      }).format(d),
    });
  }
  return out;
}

/** Un nombre stable entre 0 et 1, tiré d'une chaîne : deux bilans fictifs ne se ressemblent
 * pas, et le même se relit à l'identique. */
function share(text: string): number {
  let h = 2166136261;
  for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return ((h ^ (h >>> 15)) >>> 0) / 2 ** 32;
}

/** Ce que chaque NAS fictif vit d'ordinaire en un mois. */
const DEMO_MONTHS: Record<
  string,
  { warning: number; cpu: number; mem: number; temp: number; pct: number }
> = {
  essai: { warning: 9, cpu: 4, mem: 31, temp: 42, pct: 1 },
  cabinet: { warning: 2, cpu: 21, mem: 57, temp: 48, pct: 82 },
  atelier: { warning: 0, cpu: 7, mem: 36, temp: 40, pct: 44 },
  entrepot: { warning: 3, cpu: 12, mem: 44, temp: 54, pct: 60 },
};

/** Le bilan d'un NAS fictif : un exemple, jamais un vrai NAS. Chaque NAS et chaque mois a le
 * sien (quatre bilans identiques se voyaient, revue du 2026-12-21). */
export function demoReport(
  nasId: string,
  month: string,
  lang: Locale,
): MonthReport {
  const at = (day: number, h: number) =>
    `${month}-${String(day).padStart(2, "0")}T${String(h).padStart(2, "0")}:00:00+00:00`;
  const usual = DEMO_MONTHS[nasId] ?? DEMO_MONTHS.cabinet;
  const roll = (what: string) => share(`${nasId}:${month}:${what}`);
  const around = (value: number, spread: number, what: string) =>
    Math.round((value + (roll(what) - 0.5) * spread) * 10) / 10;
  const day = (what: string) => 2 + Math.floor(roll(what) * 24);
  const incidents: MonthReport["incidents"] = [];
  if (roll("backup") < 0.55) {
    const d = day("backup-day");
    incidents.push({
      checkId: "backup.last_result",
      title: tr(lang, {
        en: "Hyper Backup: tasks in error",
        fr: "Hyper Backup : tâches en erreur",
      }),
      status: "failed",
      at: at(d, 3),
      recoveredAt: at(d + 1, 3),
    });
  }
  if (roll("temp") < 0.35) {
    const d = day("temp-day");
    incidents.push({
      checkId: "system.temperature",
      title: tr(lang, { en: "Temperature", fr: "Température" }),
      status: "warning",
      at: at(d, 15),
      recoveredAt: at(d, 18),
    });
  }
  const [year, m] = month.split("-").map(Number);
  const age =
    (new Date().getUTCFullYear() - year) * 12 +
    new Date().getUTCMonth() +
    1 -
    m;
  const endPct = Math.max(1, usual.pct - age * 1.6);
  return {
    month,
    inProgress: false,
    endState: {
      source: "frozen",
      ok: 50 - usual.warning,
      warning: usual.warning,
      failed: 0,
      failing: [],
    },
    incidents: incidents.sort((a, b) => a.at.localeCompare(b.at)),
    availability: {
      readPct: Math.round((99.2 + roll("read") * 0.8) * 10) / 10,
      since: at(1, 0),
    },
    restarts: roll("restart") < 0.4 ? [at(day("restart-day"), 4)] : [],
    vitals: {
      cpuAvg: around(usual.cpu, usual.cpu * 0.3, "cpu"),
      cpuMax: Math.round(around(usual.cpu + 55, 20, "cpu-max")),
      memoryAvg: around(usual.mem, 6, "mem"),
      memoryMax: Math.round(around(usual.mem + 18, 8, "mem-max")),
      temperatureMax: Math.round(around(usual.temp + 5, 6, "temp-max")),
    },
    volumes: [
      {
        volume: "volume_1",
        startPct: Math.round((endPct - 1.6) * 10) / 10,
        endPct: Math.round(endPct * 10) / 10,
        grownBytes: Math.round((1.2 + roll("grown") * 2.4) * 1e11),
      },
    ],
    fulmar: {
      calls: 40_000 + Math.floor(roll("calls") * 6_000),
      denied: 0,
      writes: roll("phone") < 0.3 ? [{ op: "devices.pair", count: 1 }] : [],
      orders:
        roll("orders") < 0.6
          ? [{ op: "packages.update", count: 1 + Math.floor(roll("n") * 3) }]
          : [],
    },
  };
}

// Ce que Fulmar change chez lui, jamais dans DSM (bloc 1 du 2026-12-08).
const WRITES: Record<
  string,
  Record<Locale, [singular: string, plural: string]>
> = {
  "devices.pair": {
    en: ["pairing code opened", "pairing codes opened"],
    fr: ["code d'appairage ouvert", "codes d'appairage ouverts"],
  },
  "devices.revoke": {
    en: ["phone removed", "phones removed"],
    fr: ["téléphone retiré", "téléphones retirés"],
  },
};

// Les actions signées, menées à bien par le NAS.
const ORDERS: typeof WRITES = {
  "dsm.update": {
    en: ["DSM update", "DSM updates"],
    fr: ["mise à jour de DSM", "mises à jour de DSM"],
  },
  "packages.update": {
    en: ["package update", "package updates"],
    fr: ["mise à jour de paquets", "mises à jour de paquets"],
  },
  "access.close": {
    en: ["access closed", "accesses closed"],
    fr: ["accès fermé", "accès fermés"],
  },
  "access.open": {
    en: ["SSH opening", "SSH openings"],
    fr: ["ouverture de SSH", "ouvertures de SSH"],
  },
  "containers.restart": {
    en: ["container restart", "container restarts"],
    fr: ["redémarrage de conteneur", "redémarrages de conteneur"],
  },
  "rights.change": {
    en: ["change of rights", "changes of rights"],
    fr: ["changement de droits", "changements de droits"],
  },
};

/** Ce que Fulmar a changé sur le NAS ce mois-là ; null : ce hub ne le compte pas. */
export function nasChanges(r: MonthReport, lang: Locale): string | null {
  const done = r.fulmar.orders;
  if (done === null) return null;
  if (!done.length)
    return tr(lang, {
      en: "No action on the NAS.",
      fr: "Aucune action sur le NAS.",
    });
  const said = done
    .map((o) => {
      const words = ORDERS[o.op];
      return words
        ? `${o.count} ${words[lang][o.count === 1 ? 0 : 1]}`
        : `${o.op} (${o.count})`;
    })
    .join(", ");
  return tr(lang, {
    en: `Actions on the NAS: ${said}.`,
    fr: `Actions sur le NAS : ${said}.`,
  });
}

const RESTARTS_SHOWN = 8;

/** « Redémarré 2 fois : 12 nov. à 03:04, 20 nov. à 22:10. » ; null : pas relevé par ce hub. */
export function restartsLine(
  r: MonthReport,
  lang: Locale,
  when: (iso: string) => string,
): string | null {
  if (r.restarts === null) return null;
  const n = r.restarts.length;
  if (!n)
    return tr(lang, {
      en: "No restart recorded.",
      fr: "Aucun redémarrage relevé.",
    });
  const dates = r.restarts.slice(0, RESTARTS_SHOWN).map(when).join(", ");
  const more = n - RESTARTS_SHOWN;
  const rest =
    more > 0
      ? tr(lang, {
          en: ` and ${more} more`,
          fr: ` et ${more} ${more > 1 ? "autres" : "autre"}`,
        })
      : "";
  return tr(lang, {
    en: `Restarted ${n === 1 ? "once" : `${n} times`}: ${dates}${rest}.`,
    fr: `Redémarré ${n === 1 ? "une fois" : `${n} fois`} : ${dates}${rest}.`,
  });
}

/** Une écriture du mois, dite en mots : « 4 protections changées ». */
export function writeWords(
  w: { op: string; count: number },
  lang: Locale,
): string {
  const words = WRITES[w.op];
  if (!words) return `${w.op} (${w.count})`;
  return `${w.count} ${words[lang][w.count === 1 ? 0 : 1]}`;
}
