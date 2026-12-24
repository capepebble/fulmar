import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { FolderScanCard } from "@/components/nas/folder-scan";
import { FolderWeights, ShareCrumb } from "@/components/nas/folder-weights";
import { WithNas } from "@/components/with-nas";
import type { Locale } from "@/i18n";
import { pageLocale } from "@/i18n/locales";
import { loadAgents } from "@/lib/agents/config";
import { FOLDERS } from "@/lib/agents/releveur";
import {
  readFolderResult,
  readFolderScans,
  releveurState,
} from "@/lib/agents/setup";
import { consoleTimeZone, formatDateTime } from "@/lib/agents/time";
import { nasName } from "@/lib/fleet";
import type { Nas } from "@/lib/fleet/types";
import { folderIndex, scanSignature } from "@/lib/fleet/weights";
import { DEMO_SCANS, demoResult } from "@/lib/fleet/weights-demo";

type Params = Promise<{ lang: string; nasId: string; share: string }>;
type Search = Promise<{ d?: string | string[] }>;

/** Le nom dans l'adresse ; `null` : une adresse que rien n'écrit. */
function shareOf(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

export async function generateMetadata({
  params,
}: {
  params: Params;
}): Promise<Metadata> {
  const { nasId, share } = await params;
  const name = nasName(nasId, await pageLocale(params));
  return { title: [shareOf(share), name].filter(Boolean).join(" · ") };
}

export default function SharePage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: Search;
}) {
  return (
    <WithNas params={params}>
      {(nas, lang) => (
        <ShareFolders
          nas={nas}
          lang={lang}
          params={params}
          searchParams={searchParams}
        />
      )}
    </WithNas>
  );
}

/** Ce qui pèse dans un dossier partagé : la dernière lecture, un dossier à la fois (`?d=`), et de
 * quoi la lancer. */
async function ShareFolders({
  nas,
  lang,
  params,
  searchParams,
}: {
  nas: Nas;
  lang: Locale;
  params: Params;
  searchParams: Search;
}) {
  const name = shareOf((await params).share);
  const share = nas.shares.find((s) => s.name === name);
  const member = Boolean(loadAgents().find((a) => a.id === nas.id)?.member);
  if (!share || (nas.live && !member)) notFound();
  const [scans, result, state] = nas.live
    ? await Promise.all([
        readFolderScans(nas.id),
        readFolderResult(nas.id, share.name),
        releveurState(nas.id),
      ])
    : [DEMO_SCANS, demoResult(nas.id, share.name, lang), null];
  const now = new Date();
  const tz = consoleTimeZone();
  const waits = state?.rightsPending.find((r) => r.right === FOLDERS);
  const card = scans ? (
    <FolderScanCard
      key={scanSignature(scans)}
      nasId={nas.id}
      share={share.name}
      initial={scans}
      dsmBytes={share.usedBytes ?? null}
      relay={state?.relay ?? false}
      waitsUntil={waits ? formatDateTime(waits.from, now, tz, lang) : null}
      kept={result !== null}
      demo={!nas.live}
    />
  ) : null;
  // Une lecture en cours ou échouée se voit d'abord ; sinon, le résultat.
  const first =
    !result || Boolean(scans?.scan && scans.scan.share === share.name);
  return (
    <>
      {result ? null : (
        <ShareCrumb nasId={nas.id} share={share.name} lang={lang} />
      )}
      {first ? card : null}
      {result ? (
        <FolderWeights
          nasId={nas.id}
          result={result}
          index={folderIndex((await searchParams).d, result.rows)}
          now={now}
          tz={tz}
          lang={lang}
        />
      ) : null}
      {first ? null : card}
    </>
  );
}
