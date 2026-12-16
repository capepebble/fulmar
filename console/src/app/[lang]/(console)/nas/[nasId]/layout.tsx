import Link from "next/link";
import { Suspense } from "react";
import { TextWatch } from "@/components/nas/text-watch";
import {
  NAS_SECTIONS,
  nasHref,
  nasSettingsHref,
  SETTINGS_LABEL,
} from "@/components/shell/nav";
import { PageHeader } from "@/components/shell/page-header";
import { NasHeaderSkeleton } from "@/components/skeleton";
import { StateBadge, ToneBadge } from "@/components/ui/badge";
import { type TabItem, Tabs } from "@/components/ui/tabs";
import { type Locale, tr } from "@/i18n";
import { INTL_TAG, pageLocale } from "@/i18n/locales";
import { textWaiting } from "@/lib/agents/releveur";
import { releveurState } from "@/lib/agents/setup";
import { listNasIds, nasName } from "@/lib/fleet";
import { hasHyperBackup } from "@/lib/fleet/applies";
import { nasFromParams } from "@/lib/fleet/page";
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

function tabsFor(nas: Nas, lang: Locale): TabItem[] {
  const { failed, warning } = checkCounts(nas);
  const failedTasks = nas.tasks.filter(
    (t) => t.result.status === "failed",
  ).length;
  const sections = (
    nas.agent.kind === "none"
      ? NAS_SECTIONS.filter((s) => ["", "storage", "system"].includes(s.slug))
      : NAS_SECTIONS
  ).filter((s) => s.slug !== "backups" || hasHyperBackup(nas));
  const read: TabItem[] = sections.map((s) => ({
    href: nasHref(nas.id, s.slug),
    label: s.label[lang],
    exact: s.slug === "",
    ...(s.slug === "checks" && failed + warning
      ? {
          count: failed + warning,
          tone: failed ? ("crit" as const) : ("warn" as const),
        }
      : {}),
    ...(s.slug === "backups" && failedTasks
      ? { count: failedTasks, tone: "crit" as const }
      : {}),
  }));
  // Ce qui règle le NAS (liaison, actions, téléphones, retrait) : un seul onglet, à part.
  return nas.agent.kind === "none"
    ? read
    : [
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
}: {
  nasId: string;
  name: string;
  lang: Locale;
}) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const state = await releveurState(nasId);
  if (!state) return null;
  const now = new Date();
  const waiting = textWaiting(state, now);
  const silent = state.lastAt === null && state.refused === null;
  const older = state.textCurrent === false;
  if (!waiting && !silent && !older) return null;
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
        : older
          ? [
              t(
                `${name} needs a new text, once`,
                `${name} attend un nouveau texte, une seule fois`,
              ),
              t(
                "Its task in DSM comes from an earlier version of Fulmar. Prepare the new text here, paste it in place of the old one in the same task, then Run the task. Two minutes; afterwards, updates need nothing in DSM.",
                "Sa tâche dans DSM vient d'une version précédente de Fulmar. Préparez le nouveau texte ici, collez-le à la place de l'ancien dans la même tâche, puis exécutez la tâche. Deux minutes ; ensuite, les mises à jour ne demandent plus rien dans DSM.",
              ),
              t("Replace the text", "Remplacer le texte"),
            ]
          : [
              t(
                `Nothing received from ${name} yet`,
                `Rien reçu de ${name} pour l'instant`,
              ),
              t(
                "Was the task run in DSM? Through Tailscale, DSM must be allowed to connect out (one boot-up task, see “Nothing arriving?” in Access) and the deposit address must be the hub's 100.x address.",
                "La tâche a-t-elle été exécutée dans DSM ? Par Tailscale, DSM doit pouvoir se connecter vers le tailnet (une tâche de démarrage, voir « Rien n'arrive ? » dans Accès) et l'adresse de dépôt doit être l'adresse en 100.x du hub.",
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
        <p className="m-0 font-semibold text-[14px]">{title}</p>
        <p className="m-0 text-[13.5px] text-fg-2">{text}</p>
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
  const readAt = nas.agent.kind === "ok" ? nas.agent.readAt : null;
  return (
    <div className="flex flex-col gap-3.5">
      <nav
        className="meta flex items-center gap-1.5"
        aria-label={t("Breadcrumb", "Fil d'Ariane")}
      >
        <Link href="/" className="text-fg-3">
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
          </>
        }
        readAt={readAt}
        now={now}
      >
        {context || nas.folder ? (
          <div className="text-[13.5px] text-fg-2">
            {nas.folder ? (
              <>
                <Link
                  href={`/?group=folder&folder=${nas.folder.id}`}
                  className="text-fg-2"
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
        <TaskNotice nasId={nas.id} name={nas.name} lang={lang} />
      ) : null}
      <Tabs
        items={tabsFor(nas, lang)}
        label={t("NAS sections", "Sections du NAS")}
      />
    </div>
  );
}
