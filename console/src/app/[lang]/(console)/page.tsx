import { FileText, Plus, Server } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { FleetBoard } from "@/components/fleet/fleet-board";
import { PageHeader } from "@/components/shell/page-header";
import { Ring } from "@/components/ui/ring";
import { type Locale, tr } from "@/i18n";
import { pageLocale } from "@/i18n/locales";
import { localSetupStatus } from "@/lib/agents/setup";
import { getFleet, type Nas } from "@/lib/fleet";
import { boardItem } from "@/lib/fleet/board";
import { fleetIssues } from "@/lib/fleet/issues";
import { greenSentence } from "@/lib/fleet/lights";
import { byState, nasState } from "@/lib/fleet/state";
import { fleetSentence } from "@/lib/fleet/summary";

// La vue du parc (conception 2026-11-24, section 4) : l'anneau du parc, puis chaque NAS en
// une ligne de voyants et de jauges, en liste ou en colonnes, sans texte de plus.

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
  const items = sorted.map((nas) => boardItem(nas, lang));
  // L'anneau du parc : la part de vert sur tout ce qu'on suit, NAS par NAS additionnés.
  const ok = items.reduce((n, i) => n + i.green.ok, 0);
  const total = items.reduce((n, i) => n + i.green.total, 0);
  const todo = fleetIssues(fleet, lang).length;

  return (
    <>
      <PageHeader
        lang={lang}
        title={tr(lang, { en: "Fleet", fr: "Le parc" })}
        sentence={fleetSentence(fleet, lang)}
        state={sorted[0] ? nasState(sorted[0]) : undefined}
        readAt={latestRead(fleet)}
        now={now}
        actions={
          <span className="flex flex-wrap gap-2">
            {/* Ce qu'il y a à faire, d'un geste (2026-12-21) ; le bilan du mois, qui n'est plus
                dans la barre latérale. */}
            {todo ? (
              <Link href="/issues" className="btn btn-primary">
                {tr(lang, {
                  en: `See what to do (${todo})`,
                  fr: `Voir ce qu'il y a à faire (${todo})`,
                })}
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
      >
        <span className="flex items-center gap-2.5">
          <Ring ok={ok} total={total} size={40} />
          <span className="meta">{greenSentence(ok, total, lang)}</span>
        </span>
      </PageHeader>
      {fleet.length === 0 ? (
        <EmptyFleet lang={lang} />
      ) : (
        <Suspense fallback={<div className="card h-[420px] animate-pulse" />}>
          <FleetBoard items={items} />
        </Suspense>
      )}
    </>
  );
}

/** Un hub tout neuf : aucun NAS encore, et le seul geste qui compte. */
function EmptyFleet({ lang }: { lang: Locale }) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  return (
    <div className="card flex flex-col items-center gap-3 px-6 py-14 text-center">
      <Server className="size-8 text-fg-3" aria-hidden="true" />
      <p className="m-0 font-semibold text-[17px]">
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
