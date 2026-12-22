import { type Locale, tr } from "@/i18n";
import type { Issue } from "@/lib/fleet/issues";
import { plural } from "@/lib/format";
import { type IssueActions, IssueList } from "./issue-list";

/** Les points en deux temps (revue du 2026-12-21) : « Aujourd'hui », ce qui est cassé ou muet ;
 * « Quand vous aurez le temps », ce qui est à surveiller. */
export function IssueGroups({
  issues,
  ...rest
}: {
  issues: Issue[];
  now: Date;
  tz: string;
  lang: Locale;
  showNas?: boolean;
  actions?: Record<string, IssueActions>;
}) {
  const { lang } = rest;
  const groups = [
    {
      id: "aujourd-hui",
      title: tr(lang, { en: "Today", fr: "Aujourd'hui" }),
      issues: issues.filter((i) => i.level !== "warning"),
    },
    {
      id: "plus-tranquille",
      title: tr(lang, {
        en: "When you have time",
        fr: "Quand vous aurez le temps",
      }),
      issues: issues.filter((i) => i.level === "warning"),
    },
  ];
  return groups.map((g) =>
    g.issues.length ? (
      <section key={g.id} aria-labelledby={g.id} className="group-block">
        <div className="group-head">
          <h2 id={g.id}>{g.title}</h2>
          <span>
            {lang === "en"
              ? plural(g.issues.length, "item", "items", lang)
              : plural(g.issues.length, "point", "points", lang)}
          </span>
        </div>
        <div className="card todo-card">
          <IssueList issues={g.issues} {...rest} />
        </div>
      </section>
    ) : null,
  );
}
