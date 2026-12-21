import type { ReactNode } from "react";
import { CheckList } from "@/components/nas/check-list";
import { OrderButton } from "@/components/nas/order-button";
import { NoAgent, WithNas } from "@/components/with-nas";
import type { Locale } from "@/i18n";
import { loadAgents } from "@/lib/agents/config";
import { releveurState } from "@/lib/agents/setup";
import { consoleTimeZone } from "@/lib/agents/time";
import { tabMetadata } from "@/lib/fleet/page";
import type { Nas } from "@/lib/fleet/types";

export const generateMetadata = tabMetadata({
  en: "All checks",
  fr: "Tous les contrôles",
});

/** Les gestes des points qu'un ordre signé peut régler, pour un NAS relié à ce hub. */
async function Checks({ nas, lang }: { nas: Nas; lang: Locale }) {
  const tz = consoleTimeZone();
  const agent = loadAgents().find((a) => a.id === nas.id);
  if (!nas.live || !agent?.member || !agent.releveur)
    return <CheckList nas={nas} now={new Date()} tz={tz} lang={lang} />;
  // Les résultats des ordres envoyés vivent dans l'onglet « À faire » (2026-12-21).
  const state = await releveurState(nas.id);
  const allow = state?.allow ?? [];
  const actions: Record<string, ReactNode> = {
    "updates.dsm": (
      <OrderButton
        act="dsm.update"
        nas={[nas.id]}
        allowed={allow.includes("dsm.update")}
        label={{ en: "Update DSM", fr: "Mettre à jour DSM" }}
      />
    ),
    "updates.packages": (
      <OrderButton
        act="packages.update"
        nas={[nas.id]}
        allowed={allow.includes("packages.update")}
        label={{ en: "Update packages", fr: "Mettre à jour les paquets" }}
      />
    ),
    "access.ssh": (
      <OrderButton
        act="access.close"
        service="ssh"
        nas={[nas.id]}
        allowed={allow.includes("access.close")}
        label={{ en: "Close SSH", fr: "Fermer SSH" }}
      />
    ),
    "access.telnet": (
      <OrderButton
        act="access.close"
        service="telnet"
        nas={[nas.id]}
        allowed={allow.includes("access.close")}
        label={{ en: "Close Telnet", fr: "Fermer Telnet" }}
      />
    ),
  };
  return (
    <CheckList
      nas={nas}
      now={new Date()}
      tz={tz}
      lang={lang}
      actions={actions}
    />
  );
}

export default function ChecksPage({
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
          <Checks nas={nas} lang={lang} />
        )
      }
    </WithNas>
  );
}
