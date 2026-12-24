import { SystemSection } from "@/components/nas/system";
import { WithNas } from "@/components/with-nas";
import type { Locale } from "@/i18n";
import { nasRights } from "@/lib/agents/actions-ready";
import { hubReadiness } from "@/lib/agents/rights";
import { tabMetadata } from "@/lib/fleet/page";
import { orderButton, RESTART_CONTAINER } from "@/lib/fleet/todo";
import type { Nas } from "@/lib/fleet/types";

export const generateMetadata = tabMetadata({ en: "System", fr: "Système" });

export default function SystemPage({
  params,
}: {
  params: Promise<{ lang: string; nasId: string }>;
}) {
  return (
    <WithNas params={params}>
      {(nas, lang) => <System nas={nas} lang={lang} />}
    </WithNas>
  );
}

async function System({ nas, lang }: { nas: Nas; lang: Locale }) {
  // Redémarrer un conteneur : seulement sur un NAS réel, relié à ce hub (comme SSH).
  const ready =
    nas.live && nas.containers?.length ? await hubReadiness() : null;
  const restart = ready?.nas.some((n) => n.id === nas.id)
    ? orderButton(RESTART_CONTAINER, nasRights(ready, nas.id), nas)
    : null;
  return (
    <SystemSection lang={lang} nas={nas} now={new Date()} restart={restart} />
  );
}
