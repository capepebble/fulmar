import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { IssueList } from "@/components/fleet/issue-list";
import { ProgramCard } from "@/components/fleet/program-card";
import { todoActions } from "@/components/fleet/todo-actions";
import {
  FollowAgainButton,
  WakeButton,
} from "@/components/fleet/todo-gestures";
import { OrderButton } from "@/components/nas/order-button";
import { issueHref } from "@/components/shell/nav";
import { PageHeader } from "@/components/shell/page-header";
import { ToneBadge } from "@/components/ui/badge";
import { Card, CardHeader } from "@/components/ui/card";
import { type Locale, tr } from "@/i18n";
import { INTL_TAG, pageLocale } from "@/i18n/locales";
import { nasRights } from "@/lib/agents/actions-ready";
import { isHub } from "@/lib/agents/config";
import { hubReadiness } from "@/lib/agents/rights";
import { licenceStatus, programUpdates } from "@/lib/agents/setup";
import { consoleTimeZone } from "@/lib/agents/time";
import { getFleet } from "@/lib/fleet";
import { fillDates } from "@/lib/fleet/curves";
import { fleetIssues, type IssueLevel } from "@/lib/fleet/issues";
import { type IgnoredRow, type LaterRow, parked } from "@/lib/fleet/parked";
import {
  ISSUE_LEVEL_TONE,
  issueLevelLabel,
  withFillDates,
} from "@/lib/fleet/present";
import { todoBatches } from "@/lib/fleet/todo";
import { plural } from "@/lib/format";
import { memory } from "@/lib/store/memory";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ lang: string }>;
}): Promise<Metadata> {
  const lang = await pageLocale(params);
  return { title: tr(lang, { en: "To do", fr: "À faire" }) };
}

const LEVELS: IssueLevel[] = [
  "offline",
  "denied",
  "agent_down",
  "failed",
  "warning",
];
const LEVEL_STATE = {
  offline: "offline",
  denied: "denied",
  agent_down: "agent_down",
  failed: "failed",
  warning: "warning",
} as const;

type Show = "todo" | "later" | "ignored";

export default async function IssuesPage({
  params,
  searchParams,
}: {
  params: Promise<{ lang: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const lang = await pageLocale(params);
  return (
    <Suspense
      fallback={
        <div aria-hidden="true" className="flex flex-col gap-6">
          <PageHeader
            lang={lang}
            title={tr(lang, { en: "To do", fr: "À faire" })}
            sentence={tr(lang, {
              en: "Reading the fleet…",
              fr: "Lecture du parc…",
            })}
          />
          <div className="card h-[320px] animate-pulse" />
        </div>
      }
    >
      <Issues lang={lang} search={searchParams} />
    </Suspense>
  );
}

/** « À faire » (2026-12-21) : tous les points du parc, groupés par état, le plus urgent d'abord ;
 * chacun mène au contrôle sur la page du NAS et porte, quand il y en a un, le bouton qui le règle. */
async function Issues({
  lang,
  search,
}: {
  lang: Locale;
  search: Promise<Record<string, string | string[] | undefined>>;
}) {
  // Lu ici, sous le chargement : la page s'affiche sans attendre (rendu partiel de Next.js).
  const asked = (await search).show;
  const show: Show = asked === "later" || asked === "ignored" ? asked : "todo";
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const fleet = await getFleet(lang);
  const now = new Date();
  const tz = consoleTimeZone();
  const issues = withFillDates(
    fleetIssues(fleet, lang),
    await fillDates(fleet, now),
    now,
    tz,
    lang,
  );
  const nasCount = new Set(issues.map((i) => i.nas.id)).size;
  const ready = await hubReadiness();
  const { later, ignored } = parked(fleet, memory().unfollowed());
  // Fulmar sur les NAS (conception 2026-12-13-mise-a-jour-signee) : sa mise à jour se fait ici,
  // en tête, dès qu'un NAS a du retard (avant le 2026-12-21, sur la page Mises à jour).
  const program = isHub() ? await programUpdates() : null;
  const programDue = (program ?? []).some(
    (r) =>
      r.state === "behind" || r.state === "refused" || r.state === "offered",
  );
  const licence = program && programDue ? await licenceStatus() : null;
  const actions = todoActions(issues, ready, lang);
  // Tout mettre à jour d'un geste, quand au moins deux NAS attendent la même mise à jour.
  const batches = todoBatches(
    ready
      ? issues
          .filter((i) => i.nas.live && ready.nas.some((n) => n.id === i.nas.id))
          .map((i) => ({
            checkId: i.checkId,
            nas: i.nas,
            rights: nasRights(ready, i.nas.id),
          }))
      : [],
  );
  const names = Object.fromEntries(fleet.map((n) => [n.id, n.name]));
  const batchDsm =
    batches["dsm.update"].length > 1 ? batches["dsm.update"] : [];
  const batchPackages =
    batches["packages.update"].length > 1 ? batches["packages.update"] : [];
  const readAt =
    fleet
      .flatMap((n) => (n.agent.kind === "ok" ? [n.agent.readAt] : []))
      .sort()
      .at(-1) ?? null;
  return (
    <>
      <PageHeader
        lang={lang}
        title={t("To do", "À faire")}
        sentence={
          issues.length
            ? t(
                `${plural(issues.length, "item", "items", lang)} on ${plural(nasCount, "NAS", "NAS", lang)} · most urgent first, each with the button that settles it`,
                `${plural(issues.length, "point", "points", lang)} sur ${plural(nasCount, "NAS", "NAS", lang)} · le plus urgent d'abord, chacun avec le bouton qui le règle`,
              )
            : t(
                "Nothing to do · every check read is fine and every NAS answers",
                "Rien à faire · tous les contrôles lus sont bons et chaque NAS répond",
              )
        }
        state={issues.length ? LEVEL_STATE[issues[0].level] : "ok"}
        readAt={readAt}
        now={now}
      />
      <nav className="seg self-start" aria-label={t("Show", "Afficher")}>
        {(
          [
            ["todo", "/issues", t("To do", "À faire"), issues.length],
            [
              "later",
              "/issues?show=later",
              t("Later", "Plus tard"),
              later.length,
            ],
            [
              "ignored",
              "/issues?show=ignored",
              t("Ignored", "Ignorés"),
              ignored.length,
            ],
          ] as const
        ).map(([id, href, label, count]) => (
          <Link
            key={id}
            href={href}
            className="seg-b"
            aria-current={show === id ? "true" : undefined}
          >
            {label} {count}
          </Link>
        ))}
      </nav>
      {show === "later" ? (
        <LaterList rows={later} lang={lang} tz={tz} />
      ) : show === "ignored" ? (
        <IgnoredList rows={ignored} lang={lang} />
      ) : (
        <>
          {program && programDue ? (
            <div id="programme-fulmar" className="scroll-mt-20">
              <ProgramCard
                rows={program}
                names={names}
                version={{
                  current: licence?.version ?? null,
                  latest: licence?.latest ?? null,
                  newer: licence?.newer === true,
                  licensed: licence?.active === true,
                }}
              />
            </div>
          ) : null}
          {batchDsm.length || batchPackages.length ? (
            <Card labelledBy="tout-d-un-geste">
              <CardHeader
                id="tout-d-un-geste"
                title={t("All at once", "D'un seul geste")}
                meta={t(
                  "One signature for every NAS listed",
                  "Une seule signature pour tous les NAS concernés",
                )}
              />
              <div className="flex flex-wrap gap-4 px-[18px] py-3">
                {batchPackages.length ? (
                  <OrderButton
                    act="packages.update"
                    nas={batchPackages}
                    names={names}
                    allowed
                    label={{
                      en: `Update packages (${batchPackages.length} NAS)`,
                      fr: `Mettre à jour les paquets (${batchPackages.length} NAS)`,
                    }}
                  />
                ) : null}
                {batchDsm.length ? (
                  <OrderButton
                    act="dsm.update"
                    nas={batchDsm}
                    names={names}
                    allowed
                    label={{
                      en: `Update DSM (${batchDsm.length} NAS)`,
                      fr: `Mettre à jour DSM (${batchDsm.length} NAS)`,
                    }}
                  />
                ) : null}
              </div>
            </Card>
          ) : null}
          {LEVELS.map((level) => {
            const group = issues.filter((i) => i.level === level);
            if (!group.length) return null;
            return (
              <Card key={level} labelledBy={`niveau-${level}`}>
                <CardHeader
                  id={`niveau-${level}`}
                  title={issueLevelLabel(level, lang)}
                  meta={
                    lang === "en"
                      ? plural(group.length, "item", "items", lang)
                      : plural(group.length, "point", "points", lang)
                  }
                />
                <IssueList
                  issues={group}
                  now={now}
                  tz={tz}
                  lang={lang}
                  actions={actions}
                />
              </Card>
            );
          })}
        </>
      )}
    </>
  );
}

/** « Plus tard » : ce qui est en pause, l'échéance la plus proche d'abord, à remettre à faire
 * d'un clic. */
function LaterList({
  rows,
  lang,
  tz,
}: {
  rows: LaterRow[];
  lang: Locale;
  tz: string;
}) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const day = new Intl.DateTimeFormat(INTL_TAG[lang], {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: tz,
  });
  if (!rows.length)
    return (
      <p className="card m-0 px-[18px] py-4 text-fg-2">
        {t(
          "Nothing postponed. “Later” on a line of To do puts it here until the date you choose.",
          "Rien en pause. « Plus tard » sur une ligne de « À faire » la range ici jusqu'à la date choisie.",
        )}
      </p>
    );
  return (
    <div className="card">
      {rows.map((r) => (
        <div
          key={`${r.nas.id}-${r.checkId}`}
          className="row flex-wrap items-center gap-x-4 gap-y-2"
        >
          <ToneBadge tone={ISSUE_LEVEL_TONE[r.level]}>
            {issueLevelLabel(r.level, lang)}
          </ToneBadge>
          <Link
            href={issueHref(r.nas.id, r.checkId)}
            className="flex min-w-[200px] flex-1 flex-col gap-0.5"
          >
            <span className="font-semibold text-[14px] text-fg">{r.title}</span>
            <span className="meta">
              {[
                r.nas.name,
                t(
                  `until ${day.format(new Date(r.until))}`,
                  `jusqu'au ${day.format(new Date(r.until))}`,
                ),
                r.note || null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </Link>
          <WakeButton nasId={r.nas.id} checkId={r.checkId} />
        </div>
      ))}
    </div>
  );
}

/** « Ignorés » : ce qu'on ne suit plus, sur un NAS ou sur tout le parc, et ce que chaque règle
 * cache aujourd'hui ; à suivre de nouveau d'un clic. */
function IgnoredList({ rows, lang }: { rows: IgnoredRow[]; lang: Locale }) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  if (!rows.length)
    return (
      <p className="card m-0 px-[18px] py-4 text-fg-2">
        {t(
          "Nothing ignored. “Ignore” on a line of To do stops counting a check, on one NAS or on all of them.",
          "Rien d'ignoré. « Ignorer » sur une ligne de « À faire » cesse de compter un contrôle, sur un NAS ou sur tous.",
        )}
      </p>
    );
  return (
    <div className="card">
      {rows.map((r) => (
        <div
          key={`${r.scope}-${r.checkId}`}
          className="row flex-wrap items-center gap-x-4 gap-y-2"
        >
          <span className="flex min-w-[200px] flex-1 flex-col gap-0.5">
            <span className="font-semibold text-[14px] text-fg">{r.title}</span>
            <span className="meta">
              {[
                r.nasName
                  ? t(`on ${r.nasName}`, `sur ${r.nasName}`)
                  : t("on every NAS", "sur tous les NAS"),
                r.hidden
                  ? t(
                      `hides ${plural(r.hidden, "NAS", "NAS", lang)} not green`,
                      `cache ${plural(r.hidden, "NAS", "NAS", lang)} pas au vert`,
                    )
                  : t("nothing hidden today", "rien de caché aujourd'hui"),
              ].join(" · ")}
            </span>
          </span>
          <FollowAgainButton scope={r.scope} checkId={r.checkId} />
        </div>
      ))}
    </div>
  );
}
