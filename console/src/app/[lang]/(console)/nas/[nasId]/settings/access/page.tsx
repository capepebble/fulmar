import { ChevronLeft } from "lucide-react";
import { headers } from "next/headers";
import Link from "next/link";
import { AccessSection } from "@/components/nas/access";
import { nasSettingsHref, SETTINGS_LABEL } from "@/components/shell/nav";
import { NotLinked, WithNas } from "@/components/with-nas";
import type { Locale } from "@/i18n";
import { readAccess } from "@/lib/agents/access-read";
import { consoleTimeZone } from "@/lib/agents/time";
import { tabMetadata } from "@/lib/fleet/page";
import type { Nas } from "@/lib/fleet/types";

export const generateMetadata = tabMetadata({
  en: "Access and journal",
  fr: "Accès et journal",
});

export default function NasAccessPage({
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
          <Access nas={nas} lang={lang} />
        )
      }
    </WithNas>
  );
}

/** L'hôte de la console tel que le navigateur l'emploie, s'il s'écrit simplement. */
function consoleHost(host: string | null): string | null {
  return host && /^[A-Za-z0-9.\-[\]:]{1,260}$/.test(host) ? host : null;
}

/** Carte sur table (conception 2026-11-26) : ce que Fulmar lit sur ce NAS, vers où il se
 * connecte, qui y accède, les outils de l'utilisateur, le journal. Une page de détail des
 * réglages du NAS : on y vient pour vérifier, pas pour régler. */
async function Access({ nas, lang }: { nas: Nas; lang: Locale }) {
  const view = await readAccess(nas.id, nas.live, lang);
  return (
    <div className="flex flex-col gap-4">
      <Link
        href={nasSettingsHref(nas.id)}
        className="hit flex w-fit items-center gap-1 font-medium text-body text-[var(--accent-text)]"
      >
        <ChevronLeft className="icon size-4" aria-hidden="true" />
        {SETTINGS_LABEL[lang]}
      </Link>
      <AccessSection
        view={view}
        lang={lang}
        nasId={nas.id}
        host={consoleHost((await headers()).get("host"))}
        now={new Date()}
        tz={consoleTimeZone()}
      />
    </div>
  );
}
