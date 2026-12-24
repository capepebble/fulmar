// Le poids des dossiers d'un dossier partagé (conception 2026-12-23-pour-la-0.7.0, section 8) :
// ce que le hub garde d'un parcours, et ce que la page en montre, un dossier à la fois.

import { type Locale, type Texts, tr } from "@/i18n";
import { plainName } from "@/lib/format";

/** [rang du parent, nom, poids, fichiers, poids de ses propres fichiers, fichier le plus récent] */
export type WeightRow = [number, string, number, number, number, number];
/** [dossier, nom, poids, date] : un des plus gros fichiers. */
export type FileRow = [string, string, number, number];

export interface ScanHead {
  files: number;
  bytes: number;
  folders: number;
  /** Dossiers et fichiers que le NAS n'a pas pu lire. */
  unread: number;
  /** Arrêté au bout de douze heures : le total est celui de ce qui a été vu. */
  cut: boolean;
  seconds: number;
}

export interface FolderScan {
  share: string;
  files: boolean;
  state: "asked" | "running" | "failed";
  why: string | null;
  askedAt: string;
  toldAt: string | null;
  /** Son avancement ; `sending` : tout est lu, le résultat arrive. */
  said: (ScanHead & { sending: boolean }) | null;
}

export interface FolderScans {
  allowed: boolean;
  scan: FolderScan | null;
  results: ({ share: string; at: string } & ScanHead)[];
}

export interface FolderResult extends ScanHead {
  share: string;
  at: string;
  rows: WeightRow[];
  biggest: FileRow[];
}

export interface FolderLine {
  index: number;
  name: string;
  bytes: number;
  files: number;
  /** Le plus récent de ses fichiers, en secondes ; 0 : inconnu. */
  newest: number;
  /** Il contient des dossiers assez lourds pour être montrés, ou rien de plus que ses fichiers. */
  opens: boolean;
}

export interface FolderView {
  folder: FolderLine;
  /** Du dossier partagé jusqu'au dossier montré, lui compris. */
  path: { index: number; name: string }[];
  /** Du plus lourd au plus léger. */
  children: FolderLine[];
  /** Les fichiers posés dans ce dossier même. */
  own: { bytes: number; files: number | null };
  /** Ce que pèsent, ensemble, les dossiers trop légers pour avoir leur ligne. */
  rest: number;
  /** Les plus gros fichiers sous ce dossier, quand ils ont été demandés. */
  biggest: { folder: string; name: string; bytes: number; newest: number }[];
}

/** `?d=` : le rang d'un dossier du résultat ; tout le reste montre le dossier partagé entier. */
export function folderIndex(value: unknown, rows: WeightRow[]): number {
  const n =
    typeof value === "string" && /^\d{1,4}$/.test(value) ? Number(value) : 0;
  return n < rows.length ? n : 0;
}

export function folderView(result: FolderResult, index: number): FolderView {
  const { rows } = result;
  const parents = new Set(rows.map((r) => r[0]));
  const line = (i: number): FolderLine => ({
    index: i,
    name: rows[i][1],
    bytes: rows[i][2],
    files: rows[i][3],
    newest: rows[i][5],
    opens: parents.has(i),
  });
  const path: FolderView["path"] = [];
  for (let i = index; i >= 0; i = rows[i][0])
    path.unshift({ index: i, name: i === 0 ? result.share : rows[i][1] });
  const children = rows
    .flatMap((r, i) => (r[0] === index ? [line(i)] : []))
    .sort((a, b) => b.bytes - a.bytes);
  const folder = line(index);
  const own = rows[index][4];
  const rest = Math.max(
    0,
    folder.bytes - own - children.reduce((sum, c) => sum + c.bytes, 0),
  );
  const under = path
    .slice(1)
    .map((p) => p.name)
    .join("/");
  return {
    folder,
    path,
    children,
    own: {
      bytes: own,
      // Leur nombre ne se sait que si aucun petit dossier n'est resté sans ligne.
      files:
        rest === 0
          ? Math.max(
              0,
              folder.files - children.reduce((sum, c) => sum + c.files, 0),
            )
          : null,
    },
    rest,
    biggest: result.biggest
      .filter(([f]) => !under || f === under || f.startsWith(`${under}/`))
      .map(([f, name, bytes, newest]) => ({ folder: f, name, bytes, newest })),
  };
}

/** Les dossiers que DSM crée pour lui, dits en clair. */
export function folderNote(name: string, lang: Locale): string | null {
  if (name === "#recycle")
    return tr(lang, {
      en: "DSM's recycle bin",
      fr: "corbeille de DSM",
    });
  if (name === "@eaDir")
    return tr(lang, {
      en: "DSM's thumbnails",
      fr: "miniatures de DSM",
    });
  return null;
}

/** Pourquoi un parcours n'a rien donné, et quoi faire. */
export function scanFailure(why: string | null): Texts {
  switch (why) {
    case "not_allowed":
      return {
        en: "This NAS does not allow folder sizes to be read.",
        fr: "Ce NAS ne permet pas de lire le poids des dossiers.",
      };
    case "locked":
      return {
        en: "This shared folder is encrypted and closed. Mount it in DSM (Control Panel, Shared Folder), then try again.",
        fr: "Ce dossier partagé est chiffré et fermé. Montez-le dans DSM (Panneau de configuration, Dossier partagé), puis réessayez.",
      };
    case "gone":
      return {
        en: "DSM no longer lists a shared folder with this name.",
        fr: "DSM ne liste plus de dossier partagé de ce nom.",
      };
    case "interrupted":
      return {
        en: "The reading stopped before the end: the NAS restarted, or its Fulmar program was updated.",
        fr: "La lecture s'est arrêtée avant la fin : le NAS a redémarré, ou son programme Fulmar s'est mis à jour.",
      };
    case "no_answer":
      return {
        en: "The NAS did not take the request. Check that it is online, then try again.",
        fr: "Le NAS n'a pas pris la demande. Vérifiez qu'il est en ligne, puis réessayez.",
      };
    case "dsm":
      return {
        en: "DSM did not give the list of shared folders. Try again in a few minutes.",
        fr: "DSM n'a pas donné la liste des dossiers partagés. Réessayez dans quelques minutes.",
      };
    default:
      return {
        en: "The NAS could not read this shared folder to the end.",
        fr: "Le NAS n'a pas pu lire ce dossier partagé jusqu'au bout.",
      };
  }
}

/** Ce qui change la page pendant un parcours : son départ, sa fin, son échec. L'avancement, lui,
 * s'affiche sans relire la page. */
export function scanSignature(scans: FolderScans): string {
  const { scan } = scans;
  return [
    scans.allowed,
    scan ? `${scan.share}/${scan.state}` : "-",
    ...scans.results.map((r) => `${r.share}@${r.at}`),
  ].join("|");
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: c'est eux qu'on refuse.
const SHARE = /^[^/\u0000-\u001f\u007f]{1,64}$/;

export function validShareName(name: unknown): name is string {
  return typeof name === "string" && SHARE.test(name);
}

type Json = Record<string, unknown>;

function head(raw: Json): ScanHead {
  const n = (k: string) =>
    typeof raw[k] === "number" ? (raw[k] as number) : 0;
  return {
    files: n("files"),
    bytes: n("bytes"),
    folders: n("folders"),
    unread: n("unread"),
    cut: raw.cut === true,
    seconds: n("seconds"),
  };
}

/** La réponse du hub, dans les mots de la console. */
export function mapScans(raw: Json): FolderScans {
  const scan = raw.scan as Json | null;
  const said = scan?.said as Json | null | undefined;
  return {
    allowed: raw.allowed === true,
    scan: scan
      ? {
          share: String(scan.share),
          files: scan.files === true,
          state:
            scan.state === "running" || scan.state === "failed"
              ? scan.state
              : "asked",
          why: typeof scan.why === "string" ? scan.why : null,
          askedAt: String(scan.asked_at),
          toldAt: typeof scan.told_at === "string" ? scan.told_at : null,
          said: said ? { ...head(said), sending: said.sending === true } : null,
        }
      : null,
    results: ((raw.results as Json[]) ?? []).map((r) => ({
      share: String(r.share),
      at: String(r.at),
      ...head(r),
    })),
  };
}

export function mapResult(raw: Json): FolderResult | null {
  const rows = raw.rows as WeightRow[] | undefined;
  if (!Array.isArray(rows) || !rows.length) return null;
  const biggest = Array.isArray(raw.biggest) ? (raw.biggest as FileRow[]) : [];
  return {
    share: String(raw.share),
    at: String(raw.at),
    ...head(raw),
    rows: rows.map(([up, name, ...rest]) => [up, plainName(name), ...rest]),
    biggest: biggest.map(([folder, name, ...rest]) => [
      plainName(folder),
      plainName(name),
      ...rest,
    ]),
  };
}
