import { FileText, Plus, Server } from "lucide-react";
import { cookies } from "next/headers";
import Link from "next/link";
import { Suspense } from "react";
import { AlertsNotice } from "@/components/fleet/alerts-notice";
import { FleetBoard } from "@/components/fleet/fleet-board";
import { PhoneInvite } from "@/components/phones/phone-sheet";
import { PageHeader } from "@/components/shell/page-header";
import { type Locale, tr } from "@/i18n";
import { pageLocale } from "@/i18n/locales";
import { ALERTS_LATER, alertProblem, alertsGap } from "@/lib/agents/alerts";
import { PHONE_LATER } from "@/lib/agents/hub-phones";
import {
  localSetupStatus,
  readAlerts,
  readHubPhones,
} from "@/lib/agents/setup";
import { consoleTimeZone } from "@/lib/agents/time";
import { getFleet, type Nas } from "@/lib/fleet";
import { boardItem } from "@/lib/fleet/board";
import { fleetIssues } from "@/lib/fleet/issues";
import { byState, nasState } from "@/lib/fleet/state";
import { fleetSentence } from "@/lib/fleet/summary";
import { plural } from "@/lib/format";

// Le parc (revue du 2026-12-21) : ce qu'il y a à faire d'un geste, puis chaque NAS dessiné, avec
// son problème principal en clair et sa place libre.

export default async function FleetPage({
  params,
}: {
  params: Promise<{ lang: string }>;
}) {
  const lang = await pageLocale(params);
  return (
    <Suspense fallback={<FleetSkeleton lang={lang} />}>
      <Fleet lang={lang} />
    </Suspense>
  );
}

function FleetSkeleton({ lang }: { lang: Locale }) {
  return (
    <div aria-hidden="true" className="flex flex-col gap-6">
      <PageHeader
        lang={lang}
        title={tr(lang, { en: "Fleet", fr: "Le parc" })}
        sentence={tr(lang, {
          en: "Reading the fleet…",
          fr: "Lecture du parc…",
        })}
      />
      <div className="card h-[44px] animate-pulse" />
      <div className="card h-[420px] animate-pulse" />
    </div>
  );
}

/** Dernière lecture réussie d'un agent dans le parc. */
function latestRead(fleet: Nas[]): string | null {
  return (
    fleet
      .flatMap((n) => (n.agent.kind === "ok" ? [n.agent.readAt] : []))
      .sort()
      .at(-1) ?? null
  );
}

async function Fleet({ lang }: { lang: Locale }) {
  const setup = await localSetupStatus();
  const fleet = await getFleet(lang);
  const now = new Date();
  const sorted = [...fleet].sort(byState);
  const tz = consoleTimeZone();
  const items = sorted.map((nas) => boardItem(nas, lang, now, tz));
  const todo = fleetIssues(fleet, lang).length;
  // Plusieurs états dans le parc : les pastilles de la liste en donnent le compte, la phrase ne
  // le répète pas.
  const sentence = fleetSentence(fleet, lang);
  const counted = new Set(items.map((i) => i.group)).size > 1;

  return (
    <>
      <PageHeader
        lang={lang}
        title={tr(lang, { en: "Fleet", fr: "Le parc" })}
        sentence={counted ? sentence.split(" · ")[0] : sentence}
        state={sorted[0] ? nasState(sorted[0]) : undefined}
        readAt={latestRead(fleet)}
        now={now}
        actions={
          <span className="flex flex-wrap items-center gap-2">
            {/* Ce qu'il y a à faire, d'un geste (2026-12-21) ; le bilan du mois, qui n'est plus
                dans la barre latérale. */}
            {todo ? (
              <Link href="/issues" className="btn btn-primary">
                {plural(
                  todo,
                  "point à faire",
                  "points à faire",
                  lang,
                  "thing to do",
                  "things to do",
                )}
              </Link>
            ) : null}
            <Link href="/reports" className="btn">
              <FileText className="size-4" aria-hidden="true" />
              {tr(lang, { en: "Monthly report", fr: "Bilan du mois" })}
            </Link>
            {/* Dans le moteur, ce NAS sert de hub : on lui ajoute les autres. */}
            {setup.kind === "enrolled" ? (
              <Link href="/nas/add" className="btn">
                <Plus className="size-4" aria-hidden="true" />
                {tr(lang, { en: "Add a NAS", fr: "Ajouter un NAS" })}
              </Link>
            ) : null}
          </span>
        }
      />
      {fleet.length === 0 ? (
        <EmptyFleet lang={lang} />
      ) : (
        <>
          {setup.kind === "enrolled" ? (
            <Suspense fallback={null}>
              <Invited lang={lang} />
              <Alerted />
            </Suspense>
          ) : null}
          <Suspense fallback={<div className="card h-[420px] animate-pulse" />}>
            <FleetBoard items={items} />
          </Suspense>
        </>
      )}
    </>
  );
}

/** Un parc relié qu'aucun téléphone ne lit encore (2026-12-27). */
async function Invited({ lang }: { lang: Locale }) {
  const phones = await readHubPhones(lang);
  if (!phones?.nas || phones.phones.length) return null;
  if ((await cookies()).has(PHONE_LATER)) return null;
  return <PhoneInvite nas={phones.nas} cookie={PHONE_LATER} />;
}

/** Un parc relié mais dont personne ne reçoit les alertes, ou plus (revue du 2026-12-24). */
async function Alerted() {
  const alerts = await readAlerts();
  const gap = alertsGap(alerts);
  if (!gap) return null;
  if (gap.kind === "failing") {
    const why = alerts?.channels[gap.channel]?.failing?.error ?? "";
    return <AlertsNotice failing={alertProblem(why, gap.channel)} />;
  }
  if ((await cookies()).has(ALERTS_LATER)) return null;
  return <AlertsNotice failing={null} quiet={gap.kind === "quiet"} />;
}

/** Un hub tout neuf : aucun NAS encore, et le seul geste qui compte. */
function EmptyFleet({ lang }: { lang: Locale }) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  return (
    <div className="card flex flex-col items-center gap-3 px-6 py-14 text-center">
      <Server className="size-8 text-fg-3" aria-hidden="true" />
      <p className="m-0 font-semibold text-lead">
        {t("No NAS in the fleet yet", "Aucun NAS dans le parc")}
      </p>
      <p className="meta m-0 max-w-[420px]">
        {t(
          "Add the first one: give it a name, then paste a text into its DSM. No account and no password.",
          "Ajoutez le premier : donnez-lui un nom, puis collez un texte dans son DSM. Ni compte, ni mot de passe.",
        )}
      </p>
      <Link href="/nas/add" className="btn btn-primary mt-2 px-5">
        <Plus className="size-4" aria-hidden="true" />
        {t("Add a NAS", "Ajouter un NAS")}
      </Link>
    </div>
  );
}
