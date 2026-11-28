import { SystemSection } from "@/components/nas/system";
import { WithNas } from "@/components/with-nas";
import type { Locale } from "@/i18n";
import { tabMetadata } from "@/lib/fleet/page";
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

function System({ nas, lang }: { nas: Nas; lang: Locale }) {
  return <SystemSection lang={lang} nas={nas} now={new Date()} />;
}
