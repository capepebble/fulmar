import { type Locale, tr } from "@/i18n";
import { formatClock, since } from "@/lib/agents/time";
import type { Activity } from "@/lib/fleet/in-progress";
import { formatPct } from "@/lib/format";
import { Card, CardHeader } from "../ui/card";

/** « En cours », en tête des Constantes d'un NAS (2026-12-21) : ce que le NAS fait en ce moment,
 * avec son avancement quand DSM le donne. Rien ne s'affiche quand rien ne tourne. */
export function InProgress({
  items,
  readAt,
  now,
  tz,
  lang,
}: {
  items: Activity[];
  readAt: string | null;
  now: Date;
  tz: string;
  lang: Locale;
}) {
  if (!items.length) return null;
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  return (
    <Card labelledBy="en-cours">
      <CardHeader
        id="en-cours"
        title={t("In progress", "En cours")}
        meta={
          readAt
            ? t(
                `read ${since(readAt, now, lang)}`,
                `lu ${since(readAt, now, lang)}`,
              )
            : null
        }
      />
      <ul className="m-0 list-none p-0">
        {items.map((a) => (
          <li
            key={`${a.what}-${a.where}`}
            className="row flex-wrap items-center gap-x-4 gap-y-2"
          >
            <span className="flex min-w-0 grow flex-col gap-0.5">
              <span className="font-semibold">{a.what}</span>
              <span className="text-small text-fg-2">
                {[a.where, a.by].filter(Boolean).join(" · ")}
                {a.since
                  ? t(
                      ` · started ${since(a.since, now, lang)}`,
                      ` · commencée ${since(a.since, now, lang)}`,
                    )
                  : ""}
              </span>
            </span>
            {a.pct !== null ? (
              <span
                className="flex w-full items-center gap-2 sm:w-56"
                role="img"
                aria-label={`${a.what}${lang === "fr" ? " :" : ":"} ${formatPct(a.pct, lang, 1)}`}
              >
                <span className="bar min-w-8 flex-1">
                  <span
                    className="bg-[var(--accent)]"
                    style={{ width: `${Math.max(0, Math.min(100, a.pct))}%` }}
                  />
                </span>
                <span className="w-12 flex-none text-right text-small tabular-nums">
                  {formatPct(a.pct, lang, 1)}
                </span>
              </span>
            ) : (
              <span className="meta">
                {a.until
                  ? t(
                      `closes by itself at ${formatClock(a.until, tz, lang)}`,
                      `se referme à ${formatClock(a.until, tz, lang)}`,
                    )
                  : t("running", "en marche")}
              </span>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}
