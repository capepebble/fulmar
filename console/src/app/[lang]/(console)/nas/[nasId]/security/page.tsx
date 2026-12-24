import { SecuritySection } from "@/components/nas/security";
import { SshCard } from "@/components/nas/ssh-card";
import { NotLinked, WithNas } from "@/components/with-nas";
import type { Locale } from "@/i18n";
import { nasRights } from "@/lib/agents/actions-ready";
import { hubReadiness } from "@/lib/agents/rights";
import { consoleTimeZone } from "@/lib/agents/time";
import { tabMetadata } from "@/lib/fleet/page";
import { CLOSE_SSH, OPEN_SSH, orderButton } from "@/lib/fleet/todo";
import type { Nas } from "@/lib/fleet/types";

export const generateMetadata = tabMetadata({ en: "Security", fr: "Sécurité" });

export default function SecurityPage({
  params,
}: {
  params: Promise<{ lang: string; nasId: string }>;
}) {
  return (
    <WithNas params={params}>
      {(nas, lang) =>
        nas.agent.kind === "unlinked" ? (
          <NotLinked lang={lang} />
        ) : (
          <Security nas={nas} lang={lang} />
        )
      }
    </WithNas>
  );
}

async function Security({ nas, lang }: { nas: Nas; lang: Locale }) {
  const now = new Date();
  // Les gestes sur SSH : seulement pour un NAS réel, relié à ce hub (comme « À faire »).
  const ready = nas.live ? await hubReadiness() : null;
  const rights = ready?.nas.some((n) => n.id === nas.id)
    ? nasRights(ready, nas.id)
    : null;
  return (
    <>
      <SshCard
        nasId={nas.id}
        ssh={nas.ssh}
        open={rights ? orderButton(OPEN_SSH, rights, nas) : null}
        close={rights ? orderButton(CLOSE_SSH, rights, nas) : null}
        now={now.toISOString()}
        tz={consoleTimeZone()}
      />
      <SecuritySection nas={nas} lang={lang} now={now} />
    </>
  );
}
