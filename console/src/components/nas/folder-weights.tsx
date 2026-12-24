import { ChevronRight, File, Files, Folder, Folders } from "lucide-react";
import Link from "next/link";
import { type Locale, tr } from "@/i18n";
import {
  bytes,
  formatDateTime,
  formatInt,
  date as shortDate,
} from "@/lib/agents/time";
import {
  type FolderResult,
  type FolderView,
  folderNote,
  folderView,
} from "@/lib/fleet/weights";
import { cn, duration, formatPct } from "@/lib/format";
import { nasHref, shareHref } from "../shell/nav";
import { Card, CardHeader } from "../ui/card";

/** Une ligne à l'ordinateur ; trois au plus au téléphone, où l'on perdait l'endroit d'un gros
 * fichier et la date d'un dossier. */
const ONE_LINE =
  "truncate max-md:line-clamp-3 max-md:whitespace-normal max-md:[overflow-wrap:anywhere]";

/** Une ligne : ce que c'est, sa part du dossier affiché, son poids. Un lien quand il s'ouvre. */
function WeightLine({
  icon: Icon,
  name,
  meta,
  weight,
  total,
  href,
  lang,
}: {
  icon: typeof Folder;
  name: React.ReactNode;
  meta: React.ReactNode;
  weight: number;
  total: number;
  href?: string;
  lang: Locale;
}) {
  const pct = total ? (weight / total) * 100 : 0;
  const inside = (
    <>
      <Icon size={18} aria-hidden="true" className="flex-none text-fg-3" />
      <span className="flex min-w-0 grow basis-[180px] flex-col gap-0.5">
        <span className={cn("font-medium text-body", ONE_LINE)}>{name}</span>
        {meta ? <span className={cn("meta", ONE_LINE)}>{meta}</span> : null}
      </span>
      <span
        className="bar h-1.5 w-40 flex-none max-md:hidden"
        aria-hidden="true"
      >
        <span
          style={{ width: `${Math.max(1, pct)}%`, background: "var(--c1)" }}
        />
      </span>
      <span className="w-12 flex-none text-right text-fg-2 text-small tabular-nums max-md:hidden">
        {pct < 1 ? tr(lang, { en: "< 1%", fr: "< 1 %" }) : formatPct(pct, lang)}
      </span>
      <span className="w-20 flex-none text-right font-semibold text-body tabular-nums">
        {bytes(weight, lang)}
      </span>
      <span className="w-4 flex-none">
        {href ? (
          <ChevronRight size={16} aria-hidden="true" className="chev" />
        ) : null}
      </span>
    </>
  );
  return (
    <li className="border-border-2 border-b-[0.5px] last:border-0">
      {href ? (
        <Link href={href} className="row" scroll={false}>
          {inside}
        </Link>
      ) : (
        <div className="row">{inside}</div>
      )}
    </li>
  );
}

function newestText(at: number, lang: Locale): string | null {
  return at > 0
    ? tr(lang, {
        en: `newest file ${shortDate(new Date(at * 1000).toISOString(), lang)}`,
        fr: `fichier le plus récent le ${shortDate(new Date(at * 1000).toISOString(), lang)}`,
      })
    : null;
}

function filesText(n: number, lang: Locale): string {
  return tr(lang, {
    en: `${formatInt(n, lang)} file${n === 1 ? "" : "s"}`,
    fr: `${formatInt(n, lang)} fichier${n > 1 ? "s" : ""}`,
  });
}

/** Le fil d'Ariane d'un résultat : chaque dossier au-dessus se rouvre d'un clic. */
function Path({
  nasId,
  view,
  share,
  lang,
}: {
  nasId: string;
  view: FolderView;
  share: string;
  lang: Locale;
}) {
  return (
    <nav
      aria-label={tr(lang, { en: "Folder path", fr: "Chemin du dossier" })}
      className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-small"
    >
      <Link href={nasHref(nasId, "storage")} className="text-fg-3">
        {tr(lang, { en: "Storage", fr: "Stockage" })}
      </Link>
      {view.path.map((p, i) => (
        <span key={p.index} className="flex min-w-0 items-center gap-1.5">
          <span aria-hidden="true" className="text-fg-3">
            /
          </span>
          {i === view.path.length - 1 ? (
            <span aria-current="page" className="break-all text-fg-2">
              <bdi>{p.name}</bdi>
            </span>
          ) : (
            <Link
              href={shareHref(nasId, share, p.index)}
              className="break-all text-fg-3"
              scroll={false}
            >
              <bdi>{p.name}</bdi>
            </Link>
          )}
        </span>
      ))}
    </nav>
  );
}

/** Le retour au Stockage, tant qu'aucun résultat ne porte son propre chemin. */
export function ShareCrumb({
  nasId,
  share,
  lang,
}: {
  nasId: string;
  share: string;
  lang: Locale;
}) {
  return (
    <nav
      aria-label={tr(lang, { en: "Folder path", fr: "Chemin du dossier" })}
      className="flex items-center gap-1.5 text-small"
    >
      <Link href={nasHref(nasId, "storage")} className="text-fg-3">
        {tr(lang, { en: "Storage", fr: "Stockage" })}
      </Link>
      <span aria-hidden="true" className="text-fg-3">
        /
      </span>
      <span aria-current="page" className="text-fg-2">
        <bdi>{share}</bdi>
      </span>
    </nav>
  );
}

/** Ce que pèse un dossier, et ce qui pèse dedans, du plus lourd au plus léger. Rien ne se supprime
 * d'ici : la page dit où regarder, DSM reste l'endroit où l'on efface. */
export function FolderWeights({
  nasId,
  result,
  index,
  now,
  tz,
  lang,
}: {
  nasId: string;
  result: FolderResult;
  index: number;
  now: Date;
  tz: string;
  lang: Locale;
}) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const view = folderView(result, index);
  const { folder, own, rest } = view;
  const current = view.path[view.path.length - 1].name;
  const lines = [
    ...view.children.map((c) => ({
      key: `d${c.index}`,
      weight: c.bytes,
      line: (
        <WeightLine
          key={`d${c.index}`}
          icon={Folder}
          name={<bdi>{c.name}</bdi>}
          meta={[
            folderNote(c.name, lang),
            filesText(c.files, lang),
            newestText(c.newest, lang),
          ]
            .filter(Boolean)
            .join(" · ")}
          weight={c.bytes}
          total={folder.bytes}
          href={c.opens ? shareHref(nasId, result.share, c.index) : undefined}
          lang={lang}
        />
      ),
    })),
    ...(own.bytes > 0
      ? [
          {
            key: "own",
            weight: own.bytes,
            line: (
              <WeightLine
                key="own"
                icon={Files}
                name={t(
                  "Files placed directly here",
                  "Fichiers posés directement ici",
                )}
                meta={own.files === null ? "" : filesText(own.files, lang)}
                weight={own.bytes}
                total={folder.bytes}
                lang={lang}
              />
            ),
          },
        ]
      : []),
  ].sort((a, b) => b.weight - a.weight);
  return (
    <>
      <Path nasId={nasId} view={view} share={result.share} lang={lang} />
      <Card labelledBy="poids">
        <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3 border-border-2 border-b-[0.5px] px-[18px] py-5">
          <div className="flex min-w-0 flex-col gap-1.5">
            <span className="font-semibold text-display leading-none tracking-[-0.03em]">
              {bytes(folder.bytes, lang)}
            </span>
            <h2 id="poids" className="m-0 break-all text-body text-fg-2">
              {t("in ", "dans ")}
              <bdi>{current}</bdi>
            </h2>
          </div>
          <p className="meta m-0 max-w-[60ch]">
            {[
              filesText(folder.files, lang),
              t(
                `read ${formatDateTime(result.at, now, tz, lang)}`,
                `lu ${formatDateTime(result.at, now, tz, lang)}`,
              ),
              result.seconds >= 60
                ? t(
                    `in ${duration(Math.round(result.seconds / 60), lang)}`,
                    `en ${duration(Math.round(result.seconds / 60), lang)}`,
                  )
                : null,
              t("snapshots not counted", "instantanés non comptés"),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        {result.cut || result.unread ? (
          <p className="m-0 bg-warn-bg px-[18px] py-3 text-small">
            {[
              result.cut
                ? t(
                    "Stopped after twelve hours: these sizes are those of what was seen until then.",
                    "Arrêté au bout de douze heures : ces poids sont ceux de ce qui a été vu jusque-là.",
                  )
                : null,
              result.unread
                ? t(
                    `${formatInt(result.unread, lang)} item${result.unread === 1 ? "" : "s"} could not be read, and ${result.unread === 1 ? "is" : "are"} not counted.`,
                    `${formatInt(result.unread, lang)} élément${result.unread > 1 ? "s" : ""} n'${result.unread > 1 ? "ont" : "a"} pas pu être lu${result.unread > 1 ? "s" : ""}, et ne ${result.unread > 1 ? "sont" : "est"} pas compté${result.unread > 1 ? "s" : ""}.`,
                  )
                : null,
            ]
              .filter(Boolean)
              .join(" ")}
          </p>
        ) : null}
        {folder.bytes === 0 ? (
          <p className="m-0 px-[18px] py-4 text-body text-fg-2">
            {t("Nothing in here.", "Rien là-dedans.")}
          </p>
        ) : (
          <ul className="m-0 list-none p-0">
            {lines.map((l) => l.line)}
            {rest > 0 ? (
              <WeightLine
                icon={Folders}
                name={t("Smaller folders, together", "Les petits dossiers")}
                meta={t(
                  "too light to have a line of their own",
                  "ensemble, trop légers pour avoir leur ligne",
                )}
                weight={rest}
                total={folder.bytes}
                lang={lang}
              />
            ) : null}
          </ul>
        )}
      </Card>
      {view.biggest.length ? (
        <Card labelledBy="gros-fichiers">
          <CardHeader
            id="gros-fichiers"
            title={t("Largest files", "Les plus gros fichiers")}
            meta={
              index
                ? t(
                    "Those of the shared folder's 50 largest that are in here",
                    "Ceux des 50 plus gros du dossier partagé qui sont ici",
                  )
                : t(
                    "The 50 largest of the shared folder",
                    "Les 50 plus gros du dossier partagé",
                  )
            }
          />
          <ul className="m-0 list-none p-0">
            {view.biggest.map((f, i) => (
              <WeightLine
                // biome-ignore lint/suspicious/noArrayIndexKey: deux fichiers peuvent porter le même nom au même endroit une fois leurs caractères remplacés.
                key={i}
                icon={File}
                name={<bdi>{f.name}</bdi>}
                meta={
                  <>
                    <bdi>
                      {f.folder || t("directly here", "directement ici")}
                    </bdi>
                    {f.newest > 0
                      ? ` · ${shortDate(new Date(f.newest * 1000).toISOString(), lang)}`
                      : null}
                  </>
                }
                weight={f.bytes}
                total={folder.bytes}
                lang={lang}
              />
            ))}
          </ul>
        </Card>
      ) : null}
      <p className="meta m-0">
        {t(
          "Fulmar deletes nothing. To free space, use File Station in DSM.",
          "Fulmar ne supprime rien. Pour faire de la place, passez par File Station dans DSM.",
        )}
      </p>
    </>
  );
}
