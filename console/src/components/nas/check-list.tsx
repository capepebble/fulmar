import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import { type Locale, tr } from "@/i18n";
import { adviceSteps } from "@/lib/fleet/headline";
import { readableItem } from "@/lib/fleet/items";
import { formatSince } from "@/lib/fleet/present";
import { categories, categoryLabel } from "@/lib/fleet/specs";
import { STATUS_LABEL } from "@/lib/fleet/state";
import type { Check, Nas, Status } from "@/lib/fleet/types";
import { frenchSpaces, plural } from "@/lib/format";
import { STATE_TONE } from "../ui/tone";
import { OpenFromHash } from "./open-hash";

interface ListProps {
  nas: Nas;
  now: Date;
  tz: string;
  lang: Locale;
  /** Un geste par point, là où un ordre signé peut agir (conception
   * 2026-12-11-ecritures-ordre-signe, section 9). */
  actions?: Record<string, ReactNode>;
}

/** Les contrôles de l'agent. D'abord ce qui ne va pas, puis ce que Fulmar signale sans le
 * compter, et le vert replié : 47 lignes « Conforme. » noyaient les trois qui comptent (revue du
 * 2026-12-21). Ancre : l'identifiant du contrôle, qui s'ouvre même dans un groupe replié. */
export function CheckList(props: ListProps) {
  const { nas, lang } = props;
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const said = (n: number) =>
    lang === "en"
      ? plural(n, "check", "checks", lang)
      : plural(n, "contrôle", "contrôles", lang);
  const info = nas.checks.filter(
    (c) => c.severity === "info" && c.status !== "ok",
  );
  const green = nas.checks.filter((c) => c.status === "ok");
  const groups = (["failed", "warning", "unknown"] as Status[]).map(
    (status) => ({
      id: `controles-${status}`,
      title: STATUS_LABEL[status][lang],
      meta: "",
      checks: nas.checks.filter(
        (c) => c.status === status && c.severity !== "info",
      ),
    }),
  );
  groups.push({
    id: "controles-info",
    title: t("For information", "À titre indicatif"),
    meta: t("not counted in To do", "ne compte pas dans À faire"),
    checks: info,
  });
  return (
    <>
      <OpenFromHash />
      {groups
        .filter((g) => g.checks.length)
        .map((g) => (
          <section key={g.id} className="group-block" aria-labelledby={g.id}>
            <div className="group-head">
              <h2 id={g.id}>{g.title}</h2>
              <span className="meta">
                {[said(g.checks.length), g.meta].filter(Boolean).join(" · ")}
              </span>
            </div>
            <div className="card overflow-clip">
              {g.checks.map((c) => (
                <CheckItem key={c.id} check={c} {...props} />
              ))}
            </div>
          </section>
        ))}
      {green.length ? (
        <details className="card check-fold overflow-clip">
          <summary>
            <span className="dot d-ok" aria-hidden="true" />
            <span className="todo-title">
              {lang === "en"
                ? `${said(green.length)} in the green`
                : `${said(green.length)} au vert`}
            </span>
            <span className="todo-more ml-auto">
              <span className="fold-closed">{t("See them", "Les voir")}</span>
              <span className="fold-open">{t("Fold", "Replier")}</span>
              <ChevronDown aria-hidden="true" />
            </span>
          </summary>
          {categories(lang).map(({ id, label }) => {
            const checks = green.filter((c) => c.category === id);
            return checks.length ? (
              <section key={id} aria-label={label}>
                <h3 className="check-cat">{label}</h3>
                {checks.map((c) => (
                  <CheckItem key={c.id} check={c} {...props} />
                ))}
              </section>
            ) : null;
          })}
        </details>
      ) : null}
    </>
  );
}

function CheckItem({
  check,
  nas,
  now,
  tz,
  lang,
  actions = {},
}: ListProps & { check: Check }) {
  const ok = check.status === "ok";
  const seen = nas.seen[check.id];
  const since = seen
    ? formatSince({ label: "vu le", at: seen }, now, tz, lang)
    : "";
  return (
    <details id={check.id} className="check">
      <summary>
        {ok ? null : (
          <span
            className={`dot d-${STATE_TONE[check.status]}`}
            aria-hidden="true"
          />
        )}
        <span className="flex min-w-0 grow flex-col gap-0.5">
          <span className="font-semibold">{check.title}</span>
          <span className="text-small text-fg-2">
            {frenchSpaces(check.observed, lang)}
          </span>
        </span>
        <span className="meta hidden flex-none text-right md:block">
          {[ok ? "" : categoryLabel(check.category, lang), since]
            .filter(Boolean)
            .join(" · ")}
        </span>
        <ChevronDown className="check-chev" aria-hidden="true" />
      </summary>
      <CheckFacts
        check={check}
        lang={lang}
        action={ok ? undefined : actions[check.id]}
      />
    </details>
  );
}

/** La fiche d'un contrôle : attendu, pourquoi, que faire, attention, en cause, d'où c'est lu. */
function CheckFacts({
  check,
  lang,
  action,
}: {
  check: Check;
  lang: Locale;
  action?: ReactNode;
}) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const text = (s: string) => frenchSpaces(s, lang);
  const steps = check.advice ? adviceSteps(check.advice) : null;
  return (
    <dl className="check-facts">
      <dt className="text-fg-3">{t("Expected", "Attendu")}</dt>
      <dd className="m-0">{text(check.expected)}</dd>
      {check.why ? (
        <>
          <dt className="text-fg-3">{t("Why", "Pourquoi")}</dt>
          <dd className="m-0">{text(check.why)}</dd>
        </>
      ) : null}
      {check.advice ? (
        <>
          <dt className="text-fg-3">{t("What to do", "Que faire")}</dt>
          <dd className="m-0">
            {steps ? (
              <ol className="m-0 list-decimal pl-5">
                {steps.map((s) => (
                  <li key={s}>{text(s)}</li>
                ))}
              </ol>
            ) : (
              text(check.advice)
            )}
          </dd>
        </>
      ) : null}
      {check.caution ? (
        <>
          <dt className="text-fg-3">{t("Careful", "Attention")}</dt>
          <dd className="m-0 text-warn-text">{text(check.caution)}</dd>
        </>
      ) : null}
      {check.items.length ? (
        <>
          <dt className="text-fg-3">{t("At fault", "En cause")}</dt>
          <dd className="m-0">
            <ul className="m-0 list-disc pl-4">
              {check.items.map((i) => (
                <li key={i}>{text(readableItem(i, lang))}</li>
              ))}
            </ul>
          </dd>
        </>
      ) : null}
      {action ? (
        <>
          <dt className="text-fg-3">{t("Act", "Agir")}</dt>
          <dd className="m-0">{action}</dd>
        </>
      ) : null}
      <dt className="text-fg-3">{t("Read from", "Lu dans")}</dt>
      <dd className="m-0 font-mono text-small text-fg-2">
        {check.sources.join(", ") || "–"}
      </dd>
    </dl>
  );
}
