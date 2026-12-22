import { ChevronRight } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import type { Locale } from "@/i18n";
import { tr } from "@/i18n";
import { adviceSteps } from "@/lib/fleet/headline";
import type { Issue } from "@/lib/fleet/issues";
import { readableItem } from "@/lib/fleet/items";
import {
  formatSince,
  ISSUE_LEVEL_TONE,
  issueLevelLabel,
} from "@/lib/fleet/present";
import type { Check } from "@/lib/fleet/types";
import { frenchSpaces } from "@/lib/format";
import { issueHref, nasHref } from "../shell/nav";
import { TodoRow } from "./todo-row";

/** La clé d'une ligne, pour lui donner son bouton (`actions`). */
export function issueKey(issue: Issue): string {
  return `${issue.nas.id}-${issue.checkId ?? issue.level}`;
}

/** Ce que porte une ligne : le bouton qui la règle, et son menu (« Plus tard », « Ignorer »). */
export interface IssueActions {
  act: ReactNode;
  menu: ReactNode;
}

/** Points à faire : le problème en titre, puis le NAS, le contrôle et depuis quand. Un point se
 * déplie sur place (2026-12-21) ; un NAS muet mène à sa page. */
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
  actions?: Record<string, IssueActions>;
}) {
  return (
    <ul className="todo-list">
      {issues.map((issue) => {
        const since = formatSince(issue.since, now, tz, lang);
        const check = issue.checkId
          ? issue.nas.checks.find((c) => c.id === issue.checkId)
          : undefined;
        const line = [
          showNas && check ? issue.nas.name : null,
          check ? issue.about : issue.todo.replace(/\.$/, "") || null,
          since || null,
        ];
        const info = (
          <>
            <span
              className={`dot todo-dot d-${ISSUE_LEVEL_TONE[issue.level]}${issue.level === "offline" ? " d-ring" : ""}`}
              aria-hidden="true"
            />
            <span className="todo-text">
              <span className="sr-only">
                {issueLevelLabel(issue.level, lang)}.{" "}
              </span>
              <span className="todo-title">
                {frenchSpaces(issue.title, lang)}
              </span>
              <span className="todo-sub">
                {frenchSpaces(line.filter(Boolean).join(" · "), lang)}
              </span>
            </span>
          </>
        );
        if (!check)
          return (
            <li key={issueKey(issue)} className="todo">
              <Link
                href={issueHref(issue.nas.id, issue.checkId)}
                className="todo-line todo-open"
              >
                {info}
                <span className="todo-more">
                  {tr(lang, { en: "Open", fr: "Ouvrir" })}
                  <ChevronRight className="size-4" aria-hidden="true" />
                </span>
              </Link>
            </li>
          );
        const own = actions?.[issueKey(issue)];
        return (
          <TodoRow
            key={issueKey(issue)}
            act={own?.act}
            menu={own?.menu}
            info={info}
            facts={
              <HowTo issue={issue} check={check} lang={lang} open={showNas} />
            }
          />
        );
      })}
    </ul>
  );
}

/** La fiche dépliée : ce qui est en cause, pourquoi c'est important, puis quoi faire, en étapes ;
 * ce que Fulmar attendait et où il l'a lu viennent en dernier. */
function HowTo({
  issue,
  check,
  lang,
  open,
}: {
  issue: Issue;
  check: Check;
  lang: Locale;
  /** Un lien vers le NAS : seulement hors de sa page. */
  open: boolean;
}) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const text = (s: string) => frenchSpaces(s, lang);
  const steps = adviceSteps(issue.todo);
  return (
    <div className="how">
      {issue.detail || check.why ? (
        <p>{text([issue.detail, check.why].filter(Boolean).join(" "))}</p>
      ) : null}
      {check.items.length ? (
        <div>
          <h3>{t("At fault", "En cause")}</h3>
          <ul>
            {check.items.map((i) => (
              <li key={i}>{text(readableItem(i, lang))}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {issue.todo ? (
        <div>
          <h3>{t("What to do", "Que faire")}</h3>
          {steps ? (
            <ol>
              {steps.map((s) => (
                <li key={s}>{text(s)}</li>
              ))}
            </ol>
          ) : (
            <p>{text(issue.todo)}</p>
          )}
        </div>
      ) : null}
      {check.caution ? (
        <p className="how-caution">
          <strong>{t("Careful:", "Attention\u00a0:")}</strong>{" "}
          {text(check.caution)}
        </p>
      ) : null}
      <p className="how-foot">
        {t("Expected:", "Attendu\u00a0:")} {text(check.expected)}
        {open ? (
          <>
            {" "}
            <Link href={nasHref(issue.nas.id)}>
              {t(`Open ${issue.nas.name}`, `Ouvrir ${issue.nas.name}`)}
            </Link>
          </>
        ) : null}
      </p>
    </div>
  );
}
