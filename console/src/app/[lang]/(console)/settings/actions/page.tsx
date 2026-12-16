import { PackageCheck, ShieldCheck } from "lucide-react";
import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { ActionsSteps } from "@/components/settings/actions-steps";
import { Group, Row } from "@/components/ui/settings";
import { type Locale, tr } from "@/i18n";
import { pageLocale } from "@/i18n/locales";
import { actionsReadiness } from "@/lib/agents/actions-ready";
import { fleetMembers, isHub } from "@/lib/agents/config";
import { fleetAllow, licenceStatus } from "@/lib/agents/setup";
import { authStore, passwordMode } from "@/lib/auth";
import { writerKeys } from "@/lib/auth/writer-keys";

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
  const [licence, allow] = await Promise.all([licenceStatus(), fleetAllow()]);
  const ready = actionsReadiness({
    licence,
    writers: passwordMode() ? writerKeys(authStore().passkeys()).length : 0,
    nas: fleetMembers().map((m) => ({ id: m.id, name: m.name })),
    allow,
  });
  return (
    <>
      <div className="flex flex-col gap-1.5 px-1.5">
        <p className="m-0 font-semibold text-[19px] leading-[1.25] tracking-[-0.02em]">
          {ready.ready
            ? t(
                "Ready: you can act on your NAS from here",
                "Prêt : vous pouvez agir sur vos NAS d'ici",
              )
            : t(
                `${ready.left} ${ready.left === 1 ? "step" : "steps"} left to act on your NAS from here`,
                `Encore ${ready.left} étape${ready.left > 1 ? "s" : ""} pour agir sur vos NAS d'ici`,
              )}
        </p>
        <p className="m-0 max-w-[64ch] text-[14px] text-fg-2 leading-[1.45]">
          {t(
            "Update DSM and its packages, close SSH or Telnet: three actions, each on an order you sign, that the NAS checks itself. Never a DSM password, never a free command.",
            "Mettre à jour DSM et ses paquets, fermer SSH ou Telnet : trois actions, chacune sur un ordre que vous signez, que le NAS vérifie lui-même. Jamais de mot de passe de DSM, jamais de commande libre.",
          )}
        </p>
      </div>

      <ActionsSteps ready={ready} licence={licence} lang={lang} />

      {ready.ready ? (
        <Group label={t("Where to act", "Où agir")}>
          <Row
            icon={PackageCheck}
            tone="accent"
            title={t("Updates", "Mises à jour")}
            detail={t(
              "DSM and packages, NAS by NAS or all at once",
              "DSM et les paquets, NAS par NAS ou d'un coup",
            )}
            href="/updates"
          />
          <Row
            icon={ShieldCheck}
            tone="green"
            title={t("To handle", "À traiter")}
            detail={t(
              "SSH or Telnet left open: the check of the NAS carries the button that closes it",
              "SSH ou Telnet resté ouvert : le point du NAS porte le bouton qui le ferme",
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
