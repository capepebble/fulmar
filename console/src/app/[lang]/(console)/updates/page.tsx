import type { Metadata } from "next";
import { Suspense } from "react";
import {
  type UpdatableNas,
  UpdatesBoard,
} from "@/components/fleet/updates-board";
import { PageHeader } from "@/components/shell/page-header";
import { type Locale, tr } from "@/i18n";
import { pageLocale } from "@/i18n/locales";
import { getFleet } from "@/lib/fleet";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ lang: string }>;
}): Promise<Metadata> {
  const lang = await pageLocale(params);
  return { title: tr(lang, { en: "Updates", fr: "Mises à jour" }) };
}

export default async function UpdatesPage({
  params,
}: {
  params: Promise<{ lang: string }>;
}) {
  const lang = await pageLocale(params);
  return (
    <Suspense
      fallback={
        <div aria-hidden="true" className="flex flex-col gap-6">
          <PageHeader
            lang={lang}
            title={tr(lang, { en: "Updates", fr: "Mises à jour" })}
            sentence={tr(lang, {
              en: "Reading the fleet…",
              fr: "Lecture du parc…",
            })}
          />
          <div className="card h-[320px] animate-pulse" />
        </div>
      }
    >
      <Updates lang={lang} />
    </Suspense>
  );
}

/** DSM et les paquets en retard sur le catalogue de Synology, NAS par NAS ; Fulmar n'installe
 * rien, il dit où le faire dans DSM. */
async function Updates({ lang }: { lang: Locale }) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const fleet = await getFleet(lang);
  const now = new Date();
  const withAgent = fleet.filter((n) => n.agent.kind !== "none");
  // Un NAS qui n'a pas été lu ne dit rien de ses mises à jour : il ne compte pas pour « à jour ».
  const read = withAgent.filter((n) => n.agent.kind === "ok");
  const unread = withAgent.filter((n) => n.agent.kind !== "ok");
  const updatable: UpdatableNas[] = read.map((n) => ({
    id: n.id,
    name: n.name,
    model: n.model,
    dsm: n.dsmUpdate?.available
      ? { current: n.dsmUpdate.current, available: n.dsmUpdate.available }
      : null,
    packages: (n.packages ?? []).flatMap((p) =>
      p.id && p.update
        ? [
            {
              id: p.id,
              name: p.name,
              version: p.version,
              update: p.update,
              security: p.security,
            },
          ]
        : [],
    ),
  }));
  const total = updatable.reduce(
    (n, nas) => n + nas.packages.length + (nas.dsm ? 1 : 0),
    0,
  );
  const security = updatable.reduce(
    (n, nas) => n + nas.packages.filter((p) => p.security).length,
    0,
  );
  const readAt =
    fleet
      .flatMap((n) => (n.agent.kind === "ok" ? [n.agent.readAt] : []))
      .sort()
      .at(-1) ?? null;
  return (
    <>
      <PageHeader
        lang={lang}
        title={t("Updates", "Mises à jour")}
        sentence={
          total
            ? t(
                `${total} ${total === 1 ? "update" : "updates"}${security ? `, ${security} for security` : ""}`,
                `${total} ${total > 1 ? "mises à jour" : "mise à jour"}${security ? `, dont ${security} de sécurité` : ""}`,
              )
            : unread.length
              ? t(
                  `Nothing to install on the NAS read; ${unread.length} not read`,
                  `Rien à installer sur les NAS lus ; ${unread.length} non ${unread.length > 1 ? "lus" : "lu"}`,
                )
              : t("All up to date", "Tout est à jour")
        }
        state={security ? "warning" : unread.length ? "unknown" : "ok"}
        readAt={readAt}
        now={now}
      />
      <UpdatesBoard
        lang={lang}
        fleet={updatable}
        unread={unread.map((n) => ({ id: n.id, name: n.name }))}
      />
    </>
  );
}
