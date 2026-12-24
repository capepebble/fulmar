import { PackageCheck } from "lucide-react";
import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { ActionsSteps } from "@/components/settings/actions-steps";
import { PlanHero } from "@/components/settings/plan-hero";
import { Group, Row } from "@/components/ui/settings";
import { type Locale, tr } from "@/i18n";
import { pageLocale } from "@/i18n/locales";
import { isHub } from "@/lib/agents/config";
import { hubReadiness } from "@/lib/agents/rights";
import { licenceStatus } from "@/lib/agents/setup";

type Props = { params: Promise<{ lang: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const lang = await pageLocale(params);
  return { title: tr(lang, { en: "Actions", fr: "Actions" }) };
}

export default async function ActionsPage({ params }: Props) {
  const lang = await pageLocale(params);
  return (
    <Suspense
      fallback={<div className="card h-[320px] animate-pulse" aria-hidden />}
    >
      <Actions lang={lang} />
    </Suspense>
  );
}

/** Réglages › Actions : où en est ce hub pour agir sur ses NAS (voir est gratuit, agir vient
 * avec Perso ou Pro), en trois étapes qui se cochent. */
async function Actions({ lang }: { lang: Locale }) {
  await connection();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  if (!isHub())
    return (
      <p className="group-note m-0">
        {t(
          "This console has no hub: actions go through the hub of the project to install (deploy/).",
          "Cette console n'a pas de hub : les actions passent par le hub du projet à installer (deploy/).",
        )}
      </p>
    );
  const [licence, ready] = await Promise.all([licenceStatus(), hubReadiness()]);
  if (!ready)
    return (
      <p className="group-note m-0">
        {t(
          "The hub does not answer yet: your plan will show here as soon as it does.",
          "Le hub ne répond pas encore : votre abonnement s'affichera ici dès qu'il répondra.",
        )}
      </p>
    );
  return (
    <>
      <PlanHero ready={ready} lang={lang} />

      <ActionsSteps ready={ready} licence={licence} lang={lang} />

      {ready.ready ? (
        <Group label={t("Where to act", "Où agir")}>
          <Row
            icon={PackageCheck}
            title={t("To do", "À faire")}
            detail={t(
              "Updates and open accesses: each line carries the button that settles it",
              "Mises à jour et accès ouverts : chaque ligne porte le bouton qui la règle",
            )}
            href="/issues"
          />
        </Group>
      ) : null}

      <p className="group-note m-0">
        {t(
          "Only your account's email, this hub's name and your NAS's random numbers go to Cape Pebble. Never a NAS name, an address or a reading. Without a plan, Fulmar keeps telling you what to do and where in DSM.",
          "Seuls le courriel du compte, le nom de ce hub et les numéros tirés au hasard de vos NAS partent chez Cape Pebble. Jamais un nom de NAS, une adresse ni un relevé. Sans abonnement, Fulmar continue de vous dire quoi faire et où dans DSM.",
        )}
      </p>
    </>
  );
}
