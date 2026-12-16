import type { Metadata } from "next";
import { Suspense } from "react";
import { ProgramCard } from "@/components/fleet/program-card";
import {
  type UpdatableNas,
  UpdatesBoard,
} from "@/components/fleet/updates-board";
import { PageHeader } from "@/components/shell/page-header";
import { type Locale, tr } from "@/i18n";
import { pageLocale } from "@/i18n/locales";
import { actionsReadiness } from "@/lib/agents/actions-ready";
import { fleetMembers, isHub } from "@/lib/agents/config";
import { fleetAllow, licenceStatus, programUpdates } from "@/lib/agents/setup";
import { authStore, passwordMode } from "@/lib/auth";
import { writerKeys } from "@/lib/auth/writer-keys";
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

/** DSM et les paquets en retard sur le catalogue de Synology, NAS par NAS : où les installer dans
 * DSM, ou un ordre signé là où le texte du NAS le permet. */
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
  // Le releveur de Fulmar sur chaque NAS (conception 2026-12-13-mise-a-jour-signee) : sur un hub.
  const program = isHub() ? await programUpdates() : null;
  // La version de ce hub, et la dernière publiée quand le relais l'a dite (Perso, Pro).
  const licence = isHub() ? await licenceStatus() : null;
  const allow = isHub() ? await fleetAllow() : {};
  const names = Object.fromEntries(fleet.map((n) => [n.id, n.name]));
  // Une version de Fulmar à prendre compte comme une mise à jour : l'en-tête ne dit pas « à jour ».
  const fulmarLate = (program ?? []).filter(
    (r) => r.state === "behind" || r.state === "refused",
  ).length;
  const fulmarOffered = (program ?? []).filter(
    (r) => r.state === "offered",
  ).length;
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
          licence?.newer && licence.latest && !total
            ? t(
                `Fulmar ${licence.latest} is available`,
                `Fulmar ${licence.latest} est disponible`,
              )
            : fulmarOffered && !fulmarLate && !total
              ? t(
                  `Fulmar is updating on ${fulmarOffered} NAS, within a minute`,
                  `Fulmar se met à jour sur ${fulmarOffered} NAS, dans la minute`,
                )
              : fulmarLate && !total
                ? t(
                    `Fulmar can be updated on ${fulmarLate} NAS`,
                    `Fulmar peut être mis à jour sur ${fulmarLate} NAS`,
                  )
                : total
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
        state={
          security || fulmarLate || licence?.newer
            ? "warning"
            : unread.length || fulmarOffered
              ? "unknown"
              : "ok"
        }
        readAt={readAt}
        now={now}
      />
      <UpdatesBoard
        lang={lang}
        fleet={updatable}
        unread={unread.map((n) => ({ id: n.id, name: n.name }))}
        allow={allow}
        actionsLeft={
          isHub()
            ? actionsReadiness({
                licence,
                writers: passwordMode()
                  ? writerKeys(authStore().passkeys()).length
                  : 0,
                nas: fleetMembers().map((m) => ({ id: m.id, name: m.name })),
                allow,
              }).left
            : null
        }
      />
      {program ? (
        <ProgramCard
          rows={program}
          names={names}
          version={{
            current: licence?.version ?? null,
            latest: licence?.latest ?? null,
            newer: licence?.newer === true,
            licensed: licence?.active === true,
          }}
        />
      ) : null}
    </>
  );
}
