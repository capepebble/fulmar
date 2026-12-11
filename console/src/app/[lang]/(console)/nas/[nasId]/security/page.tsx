import { SecuritySection } from "@/components/nas/security";
import { NoAgent, WithNas } from "@/components/with-nas";
import type { Locale } from "@/i18n";
import { tabMetadata } from "@/lib/fleet/page";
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
        nas.agent.kind === "none" ? (
          <NoAgent lang={lang} />
        ) : (
          <Security nas={nas} lang={lang} />
        )
      }
    </WithNas>
  );
}

async function Security({ nas, lang }: { nas: Nas; lang: Locale }) {
  return <SecuritySection nas={nas} lang={lang} now={new Date()} />;
}
