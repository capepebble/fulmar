import { ActivityJournal, ConnectedCard } from "@/components/nas/activity";
import { NotLinked, WithNas } from "@/components/with-nas";
import type { Locale } from "@/i18n";
import { loadAgents } from "@/lib/agents/config";
import { ordersOf } from "@/lib/agents/setup";
import { consoleTimeZone } from "@/lib/agents/time";
import { withOrders } from "@/lib/fleet/fulmar-log";
import { tabMetadata } from "@/lib/fleet/page";
import type { Nas } from "@/lib/fleet/types";

export const generateMetadata = tabMetadata({ en: "Activity", fr: "Activité" });

export default function ActivityPage({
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
          <>
            <ConnectedCard connected={nas.connected} />
            <Journal nas={nas} lang={lang} now={new Date()} />
          </>
        )
      }
    </WithNas>
  );
}

/** Le journal du NAS, avec ce que Fulmar y a fait : les ordres signés que le hub garde, à leur
 * heure, même quand le journal de DSM ne les montre plus. */
async function Journal({
  nas,
  lang,
  now,
}: {
  nas: Nas;
  lang: Locale;
  now: Date;
}) {
  const agent = loadAgents().find((a) => a.id === nas.id);
  const rows =
    nas.live && agent?.member && agent.releveur ? await ordersOf(nas.id) : [];
  const events = withOrders(nas.activity, rows, {
    packages: nas.packages ?? [],
    lang,
    tz: consoleTimeZone(),
    now,
  });
  return <ActivityJournal events={events} fileLogs={nas.fileLogs} />;
}
