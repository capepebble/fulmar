import { Cable } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { TextWatch } from "@/components/nas/text-watch";
import { RightsChip } from "@/components/rights/rights-chip";
import {
  NAS_SECTIONS,
  nasSettingsHref,
  SETTINGS_LABEL,
} from "@/components/shell/nav";
import { PageHeader } from "@/components/shell/page-header";
import { NasHeaderSkeleton } from "@/components/skeleton";
import { StateBadge, ToneBadge } from "@/components/ui/badge";
import { type TabItem, Tabs } from "@/components/ui/tabs";
import { type Locale, tr } from "@/i18n";
import { INTL_TAG, pageLocale } from "@/i18n/locales";
import { nasRights } from "@/lib/agents/actions-ready";
import { textWaiting } from "@/lib/agents/releveur";
import { hubReadiness } from "@/lib/agents/rights";
import { releveurState } from "@/lib/agents/setup";
import { listNasIds, nasName } from "@/lib/fleet";
import { fleetIssues } from "@/lib/fleet/issues";
import { nasFromParams } from "@/lib/fleet/page";
import { nasSections, sectionHref } from "@/lib/fleet/sections";
import { checkCounts, nasState } from "@/lib/fleet/state";
import type { Nas } from "@/lib/fleet/types";

export function generateStaticParams() {
  return listNasIds().map((nasId) => ({ nasId }));
}

type NasParams = Promise<{ lang: string; nasId: string }>;

export async function generateMetadata({ params }: { params: NasParams }) {
  const name = nasName((await params).nasId, await pageLocale(params));
  return { title: name ?? "NAS" };
}

export default function NasLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: NasParams;
}) {
  return (
    <>
      <Suspense fallback={<NasHeaderSkeleton />}>
        <NasHeader params={params} />
      </Suspense>
      {children}
    </>
  );
}

/** Les onglets du NAS (2026-12-21) : les constantes d'abord, puis ce qu'il y a à faire, avec ce
 * qui attend en pastille ; ses réglages à part, à droite. */
function tabsFor(nas: Nas, lang: Locale): TabItem[] {
  // Le même compte que la page : muet, un NAS n'a qu'un point, son silence.
  const todo = fleetIssues([nas], lang);
  const urgent = todo.some((i) => i.level !== "warning");
  const failedTasks = nas.tasks.filter(
    (t) => t.result.status === "failed",
  ).length;
  const read: TabItem[] = nasSections(nas).map((section) => ({
    href: sectionHref(nas.id, section),
    label: NAS_SECTIONS.find((s) => s.slug === section)?.label[lang] ?? section,
    exact: section === "vitals",
    ...(section === "todo" && todo.length
      ? {
          count: todo.length,
          tone: urgent ? ("crit" as const) : ("warn" as const),
        }
      : {}),
    ...(section === "backups" && failedTasks && nas.agent.kind === "ok"
      ? { count: failedTasks, tone: "crit" as const }
      : {}),
  }));
  return [
    ...read,
    {
      href: nasSettingsHref(nas.id),
      label: SETTINGS_LABEL[lang],
      action: true,
    },
  ];
}

/** Ce qu'il faut faire, en haut de la page du NAS, là où l'on regarde : une tâche d'une version
 * précédente (texte à remplacer, une fois), ou un NAS qui n'a jamais rien envoyé. Un utilisateur
 * seul doit trouver le geste sans aide. */
async function TaskNotice({
  nasId,
  name,
  lang,
  pending,
}: {
  nasId: string;
  name: string;
  lang: Locale;
  /** Relié à l'instant : le premier relevé complet arrive. */
  pending: boolean;
}) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const state = await releveurState(nasId);
  if (!state) return null;
  const now = new Date();
  const waiting = textWaiting(state, now);
  // Relié à l'instant : rien à faire, sinon patienter. Un encart calme, qui s'en va de lui-même
  // (vu le 2026-12-17 : « Hors ligne » pendant une minute faisait croire à une panne).
  if (!waiting && (pending || (state.lastAt && !state.surveyAt)))
    return (
      <div
        role="status"
        className="flex items-center gap-3 rounded-[12px] border border-border bg-surface-2 px-4 py-3"
      >
        <TextWatch nasId={nasId} />
        <span
          aria-hidden="true"
          className="size-2.5 flex-none animate-pulse rounded-full bg-ok motion-reduce:animate-none"
        />
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="m-0 font-semibold text-body">
            {t(
              `${name} answers: its first full reading is on its way`,
              `${name} répond : son premier relevé complet arrive`,
            )}
          </p>
          <p className="m-0 text-small text-fg-2">
            {t(
              "About a minute. Nothing to do: this page fills in by itself.",
              "Une minute environ. Rien à faire : cette page se remplit d'elle-même.",
            )}
          </p>
        </div>
      </div>
    );
  // Jamais relié : le geste qui manque, dit comme une étape à finir et non comme une panne. Avant,
  // la page parlait d'un « nouveau texte » à mettre « à la place de l'ancien » (2026-12-24).
  if (state.lastAt === null)
    return (
      <section
        aria-labelledby="a-relier"
        className="card flex gap-4 p-[18px] max-md:flex-col md:gap-5 md:p-6"
      >
        <TextWatch nasId={nasId} />
        <span
          className="flex size-11 flex-none items-center justify-center rounded-full bg-accent-bg text-accent"
          aria-hidden="true"
        >
          <Cable className="size-5" />
        </span>
        <div className="flex min-w-0 max-w-[68ch] flex-col items-start gap-3">
          <div>
            <h2
              className="m-0 font-semibold text-head leading-[1.25] tracking-[-0.016em]"
              id="a-relier"
            >
              {t(`${name} is not linked yet`, `${name} n'est pas encore relié`)}
            </h2>
            <p className="m-0 mt-1 text-body text-fg-2">
              {t(
                "One gesture is left, in its DSM: paste its text in a boot-up task, then run the task. This page fills in by itself as soon as the NAS answers.",
                "Il reste un geste, dans son DSM : coller son texte dans une tâche de démarrage, puis exécuter la tâche. Cette page se remplit d'elle-même dès que le NAS répond.",
              )}
            </p>
          </div>
          {state.refused ? (
            <p role="alert" className="m-0 text-body text-crit-text">
              {t(
                `The hub received something from this NAS and refused it (${state.refused.kind}, code ${state.refused.code}). Prepare its text again.`,
                `Le hub a reçu un dépôt de ce NAS et l'a refusé (${state.refused.kind}, code ${state.refused.code}). Préparez de nouveau son texte.`,
              )}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={`${nasSettingsHref(nasId)}#remplacer`}
              className="btn btn-primary"
            >
              {t("Prepare its text again", "Préparer de nouveau son texte")}
            </Link>
            <Link href={`${nasSettingsHref(nasId)}#liaison`} className="btn">
              {t("Pasted, and nothing arrives?", "Collé, et rien n'arrive ?")}
            </Link>
          </div>
        </div>
      </section>
    );
  const older = state.textCurrent === false;
  if (!waiting && !older) return null;
  const at = (iso: string | null) =>
    iso
      ? new Intl.DateTimeFormat(INTL_TAG[lang], { timeStyle: "short" }).format(
          new Date(iso),
        )
      : "";
  // Un texte préparé qui attend passe avant le reste : c'est le geste en cours.
  const [title, text, button] =
    waiting === "run"
      ? [
          t(
            `${name}: one gesture left in DSM, Run the task`,
            `${name} : il reste un geste dans DSM, exécuter la tâche`,
          ),
          t(
            `The new text is in the task and the previous program stopped at ${at(state.lastAt)}. DSM does not restart a boot-up task you edit: in Task Scheduler, select the “Fulmar” task, then Run. This notice goes away by itself when the NAS answers.`,
            `Le nouveau texte est dans la tâche et l'ancien programme s'est arrêté à ${at(state.lastAt)}. DSM ne relance pas une tâche de démarrage qu'on modifie : dans le Planificateur de tâches, sélectionnez la tâche « Fulmar », puis Exécuter. Cet encart s'en va de lui-même quand le NAS répond.`,
          ),
          t("See the steps", "Voir les étapes"),
        ]
      : waiting === "paste"
        ? [
            t(
              `A new text is waiting for ${name}`,
              `Un nouveau texte attend ${name}`,
            ),
            t(
              `Prepared at ${at(state.textPendingSince)}, valid 24 hours: paste it in place of the old one in the “Fulmar” task, OK, then select the task and Run. If you no longer have it on screen, prepare another one. This notice goes away by itself when the NAS answers.`,
              `Préparé à ${at(state.textPendingSince)}, valable 24 heures : collez-le à la place de l'ancien dans la tâche « Fulmar », OK, puis sélectionnez la tâche et Exécuter. Si vous ne l'avez plus à l'écran, préparez-en un autre. Cet encart s'en va de lui-même quand le NAS répond.`,
            ),
            t("Replace the text", "Remplacer le texte"),
          ]
        : [
            t(
              `${name} needs a new text, once`,
              `${name} attend un nouveau texte, une seule fois`,
            ),
            t(
              "Its task in DSM comes from an earlier version of Fulmar. Prepare the new text here, paste it in place of the old one in the same task, then Run the task. Two minutes; afterwards, updates need nothing in DSM.",
              "Sa tâche dans DSM vient d'une version précédente de Fulmar. Préparez le nouveau texte ici, collez-le à la place de l'ancien dans la même tâche, puis exécutez la tâche. Deux minutes ; ensuite, les mises à jour ne demandent plus rien dans DSM.",
            ),
            t("Replace the text", "Remplacer le texte"),
          ];
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-[var(--warn)] bg-warn-bg px-4 py-3"
    >
      <TextWatch nasId={nasId} />
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="m-0 font-semibold text-body">{title}</p>
        <p className="m-0 text-small text-fg-2">{text}</p>
      </div>
      <Link
        href={`${nasSettingsHref(nasId)}#remplacer`}
        className="btn btn-primary shrink-0"
      >
        {button}
      </Link>
    </div>
  );
}

/** En-tête d'un NAS : nom, badges de compte, contexte, lecture, puis ses onglets. */
async function NasHeader({ params }: { params: NasParams }) {
  const nas = await nasFromParams(params);
  const lang = await pageLocale(params);
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const now = new Date();
  const state = nasState(nas);
  const { failed, warning } = checkCounts(nas);
  const up = nas.vitals.uptime;
  const context = [
    nas.model,
    nas.dsm,
    nas.place,
    up !== "inconnue" && up !== "unknown"
      ? t(`up for ${up}`, `allumé depuis ${up}`)
      : null,
  ]
    .filter((x) => x && x !== "–")
    .join(" · ");
  const readAt =
    nas.agent.kind === "ok"
      ? nas.agent.readAt
      : nas.agent.kind === "down"
        ? nas.agent.lastReadAt
        : null;
  // Ce que Fulmar peut sur ce NAS, en vue sur chaque onglet (2026-12-17).
  const ready = nas.live ? await hubReadiness() : null;
  const rights = ready ? nasRights(ready, nas.id) : null;
  return (
    <div className="flex flex-col gap-3.5">
      <nav
        className="meta flex items-center gap-1.5"
        aria-label={t("Breadcrumb", "Fil d'Ariane")}
      >
        <Link href="/" className="hit text-fg-3">
          {t("Fleet", "Le parc")}
        </Link>
        <span aria-hidden="true">/</span>
        <span className="text-fg-2">{nas.name}</span>
      </nav>
      <PageHeader
        lang={lang}
        title={nas.name}
        badges={
          <>
            {!nas.live ? (
              <span className="tag">{t("fictitious", "fictif")}</span>
            ) : null}
            {nas.agent.kind === "ok" && (failed || warning) ? (
              <>
                {failed ? (
                  <ToneBadge tone="crit">
                    {t(`${failed} failed`, `${failed} en échec`)}
                  </ToneBadge>
                ) : null}
                {warning ? (
                  <ToneBadge tone="warn">
                    {t(`${warning} to watch`, `${warning} à surveiller`)}
                  </ToneBadge>
                ) : null}
              </>
            ) : (
              <StateBadge state={state} />
            )}
            {rights ? (
              <RightsChip
                mode={rights.mode}
                lang={lang}
                href={`${nasSettingsHref(nas.id)}#droits`}
              />
            ) : null}
          </>
        }
        readAt={readAt}
        now={now}
      >
        {context || nas.folder ? (
          <div className="text-small text-fg-2">
            {nas.folder ? (
              <>
                <Link
                  href={`/?group=folder&folder=${nas.folder.id}`}
                  className="hit text-fg-2"
                >
                  {nas.folder.name}
                </Link>
                {context ? " · " : ""}
              </>
            ) : null}
            {context}
          </div>
        ) : null}
      </PageHeader>
      {nas.live ? (
        <TaskNotice
          nasId={nas.id}
          name={nas.name}
          lang={lang}
          pending={nas.agent.kind === "pending"}
        />
      ) : null}
      <Tabs
        items={tabsFor(nas, lang)}
        label={t("NAS sections", "Sections du NAS")}
      />
    </div>
  );
}
