import { ChevronRight } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import type { Locale } from "@/i18n";
import type { Issue } from "@/lib/fleet/issues";
import {
  formatSince,
  ISSUE_LEVEL_TONE,
  issueLevelLabel,
} from "@/lib/fleet/present";
import { CheckFacts } from "../nas/check-list";
import { issueHref, nasHref } from "../shell/nav";
import { ToneBadge } from "../ui/badge";
import { TodoRow } from "./todo-row";

/** La clé d'une ligne, pour lui donner son bouton (`actions`). */
export function issueKey(issue: Issue): string {
  return `${issue.nas.id}-${issue.checkId ?? issue.level}`;
}

/** Points à traiter : état, titre, NAS et depuis quand. Un point de contrôle se déplie sur place
 * et montre sa fiche (2026-12-21) ; avec `actions`, il porte à droite le bouton qui le règle. Un
 * NAS muet ou injoignable mène à sa page. */
export function IssueList({
  issues,
  now,
  tz,
  lang,
  showNas = true,
  actions,
}: {
  issues: Issue[];
  now: Date;
  tz: string;
  lang: Locale;
  showNas?: boolean;
  actions?: Record<string, ReactNode>;
}) {
  return (
    <div className="@container">
      {issues.map((issue) => {
        const since = formatSince(issue.since, now, tz, lang);
        const action = actions?.[issueKey(issue)];
        const check = issue.checkId
          ? issue.nas.checks.find((c) => c.id === issue.checkId)
          : undefined;
        // Un point de contrôle se déplie sur place (2026-12-21) ; un NAS muet mène à sa page.
        if (check)
          return (
            <TodoRow
              key={issueKey(issue)}
              actions={action}
              info={
                <>
                  <span className="flex items-center justify-between gap-2 @xl:w-[132px] @xl:flex-none">
                    <ToneBadge tone={ISSUE_LEVEL_TONE[issue.level]}>
                      {issueLevelLabel(issue.level, lang)}
                    </ToneBadge>
                  </span>
                  <span className="flex min-w-0 grow flex-col gap-0.5">
                    <span className="font-semibold text-[14px] text-fg @max-xl:text-[15px]">
                      {issue.title}
                    </span>
                    <span className="text-[13px] text-fg-2">
                      {[showNas ? issue.nas.name : null, since || null]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                </>
              }
              facts={
                <div className="flex flex-col gap-2 pb-4">
                  <CheckFacts
                    check={check}
                    lang={lang}
                    className="m-0 grid gap-x-6 gap-y-2 px-[18px] text-[13.5px] md:grid-cols-[140px_1fr] @xl:pl-[166px]"
                  />
                  {showNas ? (
                    <Link
                      href={nasHref(issue.nas.id)}
                      className="px-[18px] text-[13px] text-[var(--accent)] @xl:pl-[166px]"
                    >
                      {lang === "fr"
                        ? `Ouvrir ${issue.nas.name}`
                        : `Open ${issue.nas.name}`}
                    </Link>
                  ) : null}
                </div>
              }
            />
          );
        return (
          <Link
            key={issueKey(issue)}
            href={issueHref(issue.nas.id, issue.checkId)}
            className="row flex-col items-stretch gap-1.5 @xl:flex-row @xl:items-center @xl:gap-4"
          >
            <span className="flex items-center justify-between gap-2 @xl:w-[132px] @xl:flex-none">
              <ToneBadge tone={ISSUE_LEVEL_TONE[issue.level]}>
                {issueLevelLabel(issue.level, lang)}
              </ToneBadge>
              <span className="meta @xl:hidden">
                {[showNas ? issue.nas.name : null, since || null]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </span>
            <span className="flex min-w-0 grow flex-col gap-0.5">
              <span className="font-semibold text-[14px] text-fg @max-xl:text-[15px]">
                {issue.title}
              </span>
              {issue.todo ? (
                <span className="text-[13px] text-fg-2 @max-xl:text-[13.5px]">
                  {issue.todo}
                </span>
              ) : null}
            </span>
            <span className="hidden w-[160px] flex-none flex-col items-end gap-0.5 text-right @xl:flex">
              {showNas ? (
                <span className="font-medium text-[13px] text-fg">
                  {issue.nas.name}
                </span>
              ) : null}
              {since ? <span className="meta">{since}</span> : null}
            </span>
            <ChevronRight
              className="icon chev hidden @xl:block"
              aria-hidden="true"
            />
          </Link>
        );
      })}
    </div>
  );
}
