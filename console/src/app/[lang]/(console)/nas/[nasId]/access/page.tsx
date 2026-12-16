import { headers } from "next/headers";
import { AccessSection } from "@/components/nas/access";
import { NoAgent, WithNas } from "@/components/with-nas";
import type { Locale } from "@/i18n";
import { readAccess } from "@/lib/agents/access-read";
import { loadAgents } from "@/lib/agents/config";
import type { DepositState } from "@/lib/agents/releveur";
import { licenceStatus, releveurState } from "@/lib/agents/setup";
import { consoleTimeZone } from "@/lib/agents/time";
import { tabMetadata } from "@/lib/fleet/page";
import type { Nas } from "@/lib/fleet/types";

export const generateMetadata = tabMetadata({ en: "Access", fr: "Accès" });

export default function AccessPage({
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
          <Access nas={nas} lang={lang} />
        )
      }
    </WithNas>
  );
}

/** Un NAS fictif : sa tâche a déposé il y a une minute, au programme de cette version. */
function demoDeposit(): DepositState {
  return {
    lastAt: new Date(Date.now() - 60_000).toISOString(),
    refused: null,
    textCurrent: true,
    restSince: null,
    allow: [],
    relay: false,
    textPendingSince: null,
  };
}

/** L'hôte de la console tel que le navigateur l'emploie, s'il s'écrit simplement. */
function consoleHost(host: string | null): string | null {
  return host && /^[A-Za-z0-9.\-[\]:]{1,260}$/.test(host) ? host : null;
}

async function Access({ nas, lang }: { nas: Nas; lang: Locale }) {
  const agent = loadAgents().find((a) => a.id === nas.id);
  // Un NAS du parc : l'état des dépôts de sa tâche, lu au hub.
  const [view, deposit, licence] = await Promise.all([
    readAccess(nas.id, nas.live, lang),
    !nas.live ? demoDeposit() : agent?.releveur ? releveurState(nas.id) : null,
    agent?.member ? licenceStatus() : null,
  ]);
  return (
    <AccessSection
      view={view}
      lang={lang}
      nasId={nas.id}
      nasName={nas.name}
      member={Boolean(agent?.member)}
      deposit={deposit}
      host={consoleHost((await headers()).get("host"))}
      now={new Date()}
      tz={consoleTimeZone()}
      licensed={licence?.active === true}
    />
  );
}
