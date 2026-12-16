import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { GroupsEditor } from "@/components/fleet/groups-editor";
import { type Locale, tr } from "@/i18n";
import { pageLocale } from "@/i18n/locales";
import { listNasIds, nasName } from "@/lib/fleet";
import { memory } from "@/lib/store/memory";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ lang: string }>;
}): Promise<Metadata> {
  const lang = await pageLocale(params);
  return { title: tr(lang, { en: "Groups", fr: "Groupes" }) };
}

export default async function GroupsPage({
  params,
}: {
  params: Promise<{ lang: string }>;
}) {
  const lang = await pageLocale(params);
  return (
    <Suspense
      fallback={<div className="card h-[320px] animate-pulse" aria-hidden />}
    >
      <Groups lang={lang} />
    </Suspense>
  );
}

/** Les groupes de NAS (conception 2026-11-26-groupes-protections-parc, section 1). */
async function Groups({ lang }: { lang: Locale }) {
  await connection();
  const m = memory();
  const placed = m.nasFolders();
  const nas = listNasIds().map((id) => ({
    id,
    name: nasName(id, lang) ?? id,
    folderId: placed[id] ?? null,
  }));
  return (
    <>
      <p className="group-note m-0">
        {tr(lang, {
          en: "Sort your NAS by client, by site, or any way you like: the sidebar and the overview follow. A NAS is in one group at most.",
          fr: "Rangez vos NAS par client, par site ou comme vous l'entendez : la barre latérale et la vue d'ensemble suivent. Un NAS est dans un groupe au plus.",
        })}
      </p>
      <GroupsEditor
        persistent={m.persistent}
        folders={m.folders().map(({ id, name, kind }) => ({ id, name, kind }))}
        nas={nas}
      />
    </>
  );
}
