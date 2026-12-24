import { StorageSection } from "@/components/nas/storage";
import { WithNas } from "@/components/with-nas";
import type { Locale } from "@/i18n";
import { loadAgents } from "@/lib/agents/config";
import { readVolumeLimits } from "@/lib/agents/setup";
import { consoleTimeZone } from "@/lib/agents/time";
import { volumeHistory } from "@/lib/fleet/curves";
import type { FillForecast } from "@/lib/fleet/forecast";
import { tabMetadata } from "@/lib/fleet/page";
import type { Nas } from "@/lib/fleet/types";
import { DEMO_LIMITS } from "@/lib/fleet/volume-limits";

export const generateMetadata = tabMetadata({ en: "Storage", fr: "Stockage" });

export default function StoragePage({
  params,
}: {
  params: Promise<{ lang: string; nasId: string }>;
}) {
  return (
    <WithNas params={params}>
      {(nas, lang) => <Storage nas={nas} lang={lang} />}
    </WithNas>
  );
}

async function Storage({ nas, lang }: { nas: Nas; lang: Locale }) {
  const now = new Date();
  const member = Boolean(loadAgents().find((a) => a.id === nas.id)?.member);
  const [forecasts, limits] = await Promise.all([
    Promise.all(
      nas.volumes.map(
        async (v) => [v.path, await volumeHistory(nas, v, now)] as const,
      ),
    ),
    !nas.live ? DEMO_LIMITS : member ? readVolumeLimits(nas.id) : null,
  ]);
  return (
    <StorageSection
      lang={lang}
      nas={nas}
      forecasts={
        new Map<string, FillForecast>(
          forecasts.map(([k, h]) => [k, h.forecast]),
        )
      }
      limits={limits}
      weighs={member || !nas.live}
      histories={new Map(forecasts.map(([k, h]) => [k, h.points]))}
      now={now}
      tz={consoleTimeZone()}
    />
  );
}
