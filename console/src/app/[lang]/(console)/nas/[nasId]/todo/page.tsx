import { CircleCheck } from "lucide-react";
import Link from "next/link";
import { IssueGroups } from "@/components/fleet/issue-groups";
import { todoActions } from "@/components/fleet/todo-actions";
import { OrderOutcomes } from "@/components/nas/order-outcomes";
import { ReadingLine } from "@/components/nas/reading-line";
import { SilentNotice } from "@/components/nas/silent-notice";
import { WithNas } from "@/components/with-nas";
import { type Locale, tr } from "@/i18n";
import { loadAgents } from "@/lib/agents/config";
import { canRecheck, nextReading } from "@/lib/agents/releveur";
import { hubReadiness } from "@/lib/agents/rights";
import { ordersOf, releveurState } from "@/lib/agents/setup";
import { consoleTimeZone } from "@/lib/agents/time";
import { fillDates } from "@/lib/fleet/curves";
import { fleetIssues } from "@/lib/fleet/issues";
import { tabMetadata } from "@/lib/fleet/page";
import { withFillDates } from "@/lib/fleet/present";
import type { Nas } from "@/lib/fleet/types";

export const generateMetadata = tabMetadata({ en: "To do", fr: "À faire" });

export default function NasTodoPage({
  params,
}: {
  params: Promise<{ lang: string; nasId: string }>;
}) {
  return (
    <WithNas params={params}>
      {(nas, lang) => (
        <NasTodo
          nas={nas}
          lang={lang}
          now={new Date()}
          tz={consoleTimeZone()}
        />
      )}
    </WithNas>
  );
}

/** Ce qu'il y a à faire sur ce NAS : les résultats des ordres envoyés, puis chaque point, le plus
 * urgent d'abord, avec le bouton qui le règle (le même que dans « À faire » du parc). */
async function NasTodo({
  nas,
  lang,
  now,
  tz,
}: {
  nas: Nas;
  lang: Locale;
  now: Date;
  tz: string;
}) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const issues = withFillDates(
    fleetIssues([nas], lang),
    await fillDates([nas], now),
    now,
    tz,
    lang,
  );
  const ready = nas.live ? await hubReadiness() : null;
  const actions = todoActions(issues, ready, lang);
  const agent = loadAgents().find((a) => a.id === nas.id);
  const linked = Boolean(nas.live && agent?.member && agent.releveur);
  const [rows, state] = linked
    ? await Promise.all([ordersOf(nas.id), releveurState(nas.id)])
    : [[], null];
  // Ce qui est écarté de « À faire » sur ce NAS (2026-12-21) : dit, jamais caché.
  const open = (c: Nas["checks"][number]) =>
    (c.status === "failed" || c.status === "warning") && c.severity !== "info";
  const postponed = nas.checks.filter((c) => open(c) && c.snoozed).length;
  const ignored = nas.checks.filter(
    (c) => open(c) && c.followed === false && !c.snoozed,
  ).length;
  const parkedLine =
    postponed || ignored ? (
      <p className="meta m-0 px-1">
        {[
          postponed
            ? t(`${postponed} postponed`, `${postponed} en pause`)
            : null,
          ignored
            ? t(
                `${ignored} ignored`,
                `${ignored} ignoré${ignored > 1 ? "s" : ""}`,
              )
            : null,
        ]
          .filter(Boolean)
          .join(" · ")}{" "}
        ·{" "}
        <Link
          href={postponed ? "/issues?show=later" : "/issues?show=ignored"}
          className="text-[var(--accent)]"
        >
          {t("See", "Voir")}
        </Link>
      </p>
    ) : null;
  // Muet, il n'a qu'un point, et ce point est ici : la marche à suivre, pas un lien vers elle.
  if (nas.agent.kind === "down")
    return <SilentNotice nas={nas} now={now} tz={tz} lang={lang} />;
  return (
    <>
      {state ? (
        <ReadingLine
          nasId={nas.id}
          surveyAt={state.surveyAt}
          next={nextReading(state, now)}
          canRecheck={canRecheck(state)}
          againPending={state.againPending}
        />
      ) : null}
      <OrderOutcomes nas={nas.id} rows={rows} lang={lang} tz={tz} />
      {issues.length ? (
        <IssueGroups
          issues={issues}
          now={now}
          tz={tz}
          lang={lang}
          showNas={false}
          actions={actions}
        />
      ) : (
        <div className="card flex items-center gap-3 px-[18px] py-4 text-fg-2">
          <CircleCheck
            className="size-5 flex-none text-ok"
            aria-hidden="true"
          />
          {t(
            `Nothing to do on ${nas.name}: every check read is fine.`,
            `Rien à faire sur ${nas.name} : tous les contrôles lus sont bons.`,
          )}
        </div>
      )}
      {parkedLine}
    </>
  );
}
