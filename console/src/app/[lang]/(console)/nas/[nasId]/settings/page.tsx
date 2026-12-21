import { headers } from "next/headers";
import {
  LinkGroup,
  StopGroup,
  TransparencyGroup,
} from "@/components/nas/nas-settings";
import { PhonesSection } from "@/components/nas/phones";
import { ReplaceText } from "@/components/nas/replace-text";
import {
  VolumeLimitsGroup,
  type VolumeLine,
} from "@/components/nas/volume-limits";
import { NoAgent, WithNas } from "@/components/with-nas";
import { type Locale, tr } from "@/i18n";
import { nasRights } from "@/lib/agents/actions-ready";
import { loadAgents } from "@/lib/agents/config";
import { proposedDeposit } from "@/lib/agents/deposit-memory";
import { readPhones } from "@/lib/agents/phones-read";
import { type DepositState, depositAddress } from "@/lib/agents/releveur";
import { hubReadiness } from "@/lib/agents/rights";
import { readVolumeLimits, releveurState } from "@/lib/agents/setup";
import { bytes, consoleTimeZone } from "@/lib/agents/time";
import { consoleDataDir } from "@/lib/auth";
import { tabMetadata } from "@/lib/fleet/page";
import { volumeName } from "@/lib/fleet/present";
import type { Nas } from "@/lib/fleet/types";
import type { VolumeLimits } from "@/lib/fleet/volume-limits";
import { formatPct } from "@/lib/format";

export const generateMetadata = tabMetadata({ en: "Settings", fr: "Réglages" });

export default function NasSettingsPage({
  params,
}: {
  params: Promise<{ lang: string; nasId: string }>;
}) {
  return (
    <WithNas params={params}>
      {(nas, lang) =>
        nas.agent.kind === "none" ? (
          <NoAgent lang={lang} />
        ) : (
          <Settings nas={nas} lang={lang} />
        )
      }
    </WithNas>
  );
}

/** Un NAS fictif suit la règle commune, et ses réglages ne s'enregistrent pas. */
const DEMO_LIMITS: VolumeLimits = {
  volumes: {},
  defaults: {
    warning_pct: 80,
    failure_pct: 90,
    warning_free_gb: 5120,
    failure_free_gb: 1024,
  },
};

/** Un NAS fictif : sa tâche a déposé il y a une minute, au programme de cette version. */
function demoDeposit(): DepositState {
  const lastAt = new Date(Date.now() - 60_000).toISOString();
  return {
    lastAt,
    surveyAt: lastAt,
    refused: null,
    textCurrent: true,
    restSince: null,
    allow: [],
    relay: false,
    textPendingSince: null,
    againPending: false,
    programN: null,
  };
}

/** Les réglages d'un NAS : sa liaison, ce qu'il accepte, ses téléphones, qui le lit, de quoi le
 * suspendre ou le retirer. Tout ce qui se règle pour ce NAS, et rien que cela. */
async function Settings({ nas, lang }: { nas: Nas; lang: Locale }) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const agent = loadAgents().find((a) => a.id === nas.id);
  const member = Boolean(agent?.member) && nas.live;
  const [deposit, ready, phones, host, limits] = await Promise.all([
    !nas.live ? demoDeposit() : agent?.releveur ? releveurState(nas.id) : null,
    agent?.member ? hubReadiness() : null,
    readPhones(nas.id, nas.live, lang),
    headers().then((h) => h.get("host")),
    member ? readVolumeLimits(nas.id) : nas.live ? null : DEMO_LIMITS,
  ]);
  const volumes: VolumeLine[] = nas.volumes
    .filter((v) => v.path.startsWith("/volume"))
    .map((v) => {
      const free =
        v.totalBytes !== null && v.usedBytes !== null
          ? bytes(Math.max(0, v.totalBytes - v.usedBytes), lang)
          : null;
      return {
        path: v.path,
        name: volumeName(v.path),
        usage: [
          formatPct(v.pct, lang, 1),
          free
            ? t(`${free} free of ${v.total}`, `${free} libres sur ${v.total}`)
            : null,
        ]
          .filter(Boolean)
          .join(" · "),
      };
    });
  const now = new Date();
  const tz = consoleTimeZone();
  return (
    // Deux colonnes sur un grand écran : à gauche la liaison et ce que le NAS accepte (ce qu'on
    // règle le plus), à droite ses téléphones, son journal et de quoi l'arrêter.
    <div className="grid items-start gap-x-6 gap-y-7 xl:grid-cols-2">
      {nas.live ? null : (
        <p className="group-note m-0 xl:col-span-2">
          {t(
            "Fictitious NAS: an example, without any gesture.",
            "NAS fictif : un exemple, sans geste.",
          )}
        </p>
      )}
      <div className="flex min-w-0 flex-col gap-7">
        <LinkGroup state={deposit} lang={lang} now={now} tz={tz} />
        {member ? (
          <ReplaceText
            nasId={nas.id}
            name={nas.name}
            // L'adresse que ce NAS emploie déjà, retenue à la préparation de son texte.
            deposit={proposedDeposit(
              consoleDataDir(),
              nas.id,
              depositAddress(
                process.env.NAS_CONSOLE_DEPOSIT_HOST?.trim() || host,
                Number(process.env.NAS_CONSOLE_DEPOSIT_PORT ?? 0),
              ),
            )}
            writers={ready?.key.count ?? 0}
            licensed={ready?.plan.done === true}
            rights={ready ? nasRights(ready, nas.id) : null}
            relay={deposit?.relay === true}
            current={deposit?.allow ?? []}
            reason={
              deposit?.textCurrent === false
                ? "older"
                : deposit && deposit.lastAt === null && !deposit.refused
                  ? "silent"
                  : undefined
            }
          />
        ) : null}
        {limits && volumes.length ? (
          <VolumeLimitsGroup
            nasId={nas.id}
            volumes={volumes}
            limits={limits}
            demo={!nas.live}
          />
        ) : null}
      </div>
      <div className="flex min-w-0 flex-col gap-7">
        <section className="flex flex-col gap-2" aria-labelledby="telephones-t">
          <h2 className="group-label" id="telephones-t">
            {t("Phones", "Téléphones")}
          </h2>
          <PhonesSection
            nasId={nas.id}
            live={nas.live}
            initial={phones}
            tz={tz}
            nowIso={now.toISOString()}
          />
        </section>
        <TransparencyGroup nasId={nas.id} lang={lang} />
        <StopGroup nasId={nas.id} name={nas.name} member={member} lang={lang} />
      </div>
    </div>
  );
}
