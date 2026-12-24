import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { Suspense } from "react";
import { ReleveurAdd } from "@/components/setup/releveur-add";
import { type Locale, tr } from "@/i18n";
import { pageLocale } from "@/i18n/locales";
import { alertsGap } from "@/lib/agents/alerts";
import { isHub } from "@/lib/agents/config";
import { proposedDeposit } from "@/lib/agents/deposit-memory";
import { depositAddress } from "@/lib/agents/releveur";
import {
  licenceStatus,
  localSetupStatus,
  readAlerts,
} from "@/lib/agents/setup";
import { authStore, consoleDataDir } from "@/lib/auth";
import { writerKeys } from "@/lib/auth/writer-keys";
import { addReleveurAction, releveurStateAction } from "./actions";

// Ajouter un NAS au hub, par le releveur (bloc 1 du 2026-12-08) : un texte à coller dans une
// tâche de démarrage de DSM. Ni compte, ni mot de passe.

type Props = { params: Promise<{ lang: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const lang = await pageLocale(params);
  return { title: tr(lang, { en: "Add a NAS", fr: "Ajouter un NAS" }) };
}

async function Add({ lang }: { lang: Locale }) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const status = await localSetupStatus();
  if (status.kind === "none" || !isHub())
    return (
      <p className="m-0 text-body text-fg-2">
        {t(
          "This console has no hub: a NAS is added to the engine's hub (deploy/INSTALL.md).",
          "Cette console n'a pas de hub : un NAS s'ajoute au hub du moteur (deploy/INSTALL.md).",
        )}
      </p>
    );
  if (status.kind === "unreachable")
    return (
      <>
        <p className="m-0 text-body text-fg-2">
          {t(
            `The hub's agent is not answering: ${status.reason.en}.`,
            `L'agent du hub ne répond pas : ${status.reason.fr}.`,
          )}
        </p>
        <Link href="/nas/add" className="btn btn-primary">
          {t("Try again", "Réessayer")}
        </Link>
      </>
    );
  // L'adresse de dépôt proposée : l'hôte de cette page, suivi du port du dépôt.
  const host = (await headers()).get("host");
  const port = Number(process.env.NAS_CONSOLE_DEPOSIT_PORT ?? 0);
  const [licence, alerts] = await Promise.all([licenceStatus(), readAlerts()]);
  return (
    <ReleveurAdd
      deposit={proposedDeposit(
        consoleDataDir(),
        null,
        depositAddress(
          process.env.NAS_CONSOLE_DEPOSIT_HOST?.trim() || host,
          port,
        ),
      )}
      add={addReleveurAction}
      state={releveurStateAction}
      writers={writerKeys(authStore().passkeys()).length}
      licensed={licence?.active === true}
      alerts={alertsGap(alerts)?.kind !== "none"}
    />
  );
}

export default async function AddNas({ params }: Props) {
  const lang = await pageLocale(params);
  return (
    <div className="flex w-full max-w-[600px] flex-col gap-6">
      <Suspense
        fallback={
          <p className="meta m-0">
            {tr(lang, {
              en: "Reading the hub's agent…",
              fr: "Lecture de l'agent du hub…",
            })}
          </p>
        }
      >
        <Add lang={lang} />
      </Suspense>
    </div>
  );
}
