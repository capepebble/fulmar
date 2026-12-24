import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { AlertsEditor } from "@/components/settings/alerts-editor";
import { type Locale, tr } from "@/i18n";
import { pageLocale } from "@/i18n/locales";
import { type Alerts, demoAlerts } from "@/lib/agents/alerts";
import { isHub } from "@/lib/agents/config";
import { readAlerts } from "@/lib/agents/setup";
import { since } from "@/lib/agents/time";

type Props = { params: Promise<{ lang: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const lang = await pageLocale(params);
  return { title: tr(lang, { en: "Alerts", fr: "Alertes" }) };
}

export default async function AlertsPage({ params }: Props) {
  const lang = await pageLocale(params);
  return (
    <Suspense
      fallback={<div className="card h-[260px] animate-pulse" aria-hidden />}
    >
      <AlertsSettings lang={lang} />
    </Suspense>
  );
}

/** Les phrases datées de chaque canal, écrites ici : le navigateur ne refait pas l'heure. */
function told(alerts: Alerts, lang: Locale): Record<string, string> {
  const now = new Date();
  const out: Record<string, string> = {};
  for (const [name, channel] of Object.entries(alerts.channels)) {
    if (channel.failing)
      out[name] = tr(lang, {
        en: `No message has left since ${since(channel.failing.since, now, lang)}`,
        fr: `Plus aucun message ne part, premier échec ${since(channel.failing.since, now, lang)}`,
      });
    else if (channel.last_sent_at)
      out[name] = tr(lang, {
        en: `Last alert sent ${since(channel.last_sent_at, now, lang)}`,
        fr: `Dernière alerte envoyée ${since(channel.last_sent_at, now, lang)}`,
      });
  }
  return out;
}

/** Réglages › Alertes (revue du 2026-12-24) : où le hub écrit quand quelque chose casse. */
async function AlertsSettings({ lang }: { lang: Locale }) {
  await connection();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const demo = !isHub();
  const alerts = demo ? demoAlerts(lang) : await readAlerts();
  if (!alerts)
    return (
      <p className="group-note m-0">
        {t(
          "The hub does not answer yet: your alerts will show here as soon as it does.",
          "Le hub ne répond pas encore : vos alertes s'afficheront ici dès qu'il répondra.",
        )}
      </p>
    );
  return (
    <>
      <p className="group-note m-0">
        {t(
          "Where this hub writes when something breaks: a disk, a backup, a volume, a NAS gone silent. For all your NAS at once, and free. Fulmar writes when a state changes, not every day.",
          "Où ce hub écrit quand quelque chose casse : un disque, une sauvegarde, un volume, un NAS muet. Pour tous vos NAS à la fois, et gratuitement. Fulmar écrit quand un état change, pas tous les jours.",
        )}
      </p>
      <AlertsEditor alerts={alerts} told={told(alerts, lang)} demo={demo} />
    </>
  );
}
