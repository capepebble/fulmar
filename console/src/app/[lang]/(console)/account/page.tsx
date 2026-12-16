import type { Metadata } from "next";
import { headers } from "next/headers";
import { connection } from "next/server";
import { Suspense } from "react";
import { AccountSettings } from "@/components/auth/account";
import { ActionsLicenceCard } from "@/components/auth/actions-licence";
import { PageHeader } from "@/components/shell/page-header";
import { type Locale, tr } from "@/i18n";
import { pageLocale } from "@/i18n/locales";
import { licenceStatus } from "@/lib/agents/setup";
import { authStore, passwordMode } from "@/lib/auth";
import { rpIdFor } from "@/lib/auth/webauthn";
import { keyPrefix } from "@/lib/auth/writer-keys";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ lang: string }>;
}): Promise<Metadata> {
  const lang = await pageLocale(params);
  return { title: tr(lang, { en: "Your access", fr: "Votre accès" }) };
}

export default async function AccountPage({
  params,
}: {
  params: Promise<{ lang: string }>;
}) {
  const lang = await pageLocale(params);
  return (
    <Suspense
      fallback={<div className="card h-[320px] animate-pulse" aria-hidden />}
    >
      <Account lang={lang} />
    </Suspense>
  );
}

/** Le verrou de la console et ses clés d'accès (conception du 2026-12-08). */
async function Account({ lang }: { lang: Locale }) {
  await connection();
  const header = (
    <PageHeader
      lang={lang}
      title={tr(lang, { en: "Your access", fr: "Votre accès" })}
      sentence={tr(lang, {
        en: "Reading never asks for anything. Actions that change what is watched, or who can read, ask you to confirm it's you.",
        fr: "La lecture ne demande jamais rien. Les actions qui changent ce qui est surveillé, ou qui peut lire, vous demandent de confirmer que c'est bien vous.",
      })}
    />
  );
  // La licence des actions vaut avec ou sans verrou : voir est gratuit, agir est payant.
  const licence = await licenceStatus();
  const actions = <ActionsLicenceCard licence={licence} />;
  if (!passwordMode())
    return (
      <>
        {header}
        {actions}
        <p className="meta m-0">
          {tr(lang, {
            en: "This console has no sign-in of its own, hence no lock.",
            fr: "Cette console n'a pas de connexion propre, donc pas de verrou.",
          })}
        </p>
      </>
    );
  const h = await headers();
  const proto = h.get("x-forwarded-proto") === "https" ? "https" : "http";
  // Le même hôte que celui que Next.js compare à l'origine des actions : derrière un proxy
  // inversé, celui qu'il transmet.
  const host =
    h.get("x-forwarded-host")?.split(",")[0]?.trim() || h.get("host") || "";
  const origin = `${proto}://${host}`;
  const store = authStore();
  return (
    <>
      {header}
      {actions}
      <AccountSettings
        locked={store.lockEnabled()}
        strict={store.passkeyRequired()}
        rpId={rpIdFor(origin)}
        keys={store.passkeys().map((k) => ({
          id: k.id,
          name: k.name,
          rpId: k.rpId,
          created: k.created,
          lastUsed: k.lastUsed ?? null,
          here: k.origin === origin,
          signs: keyPrefix(k),
        }))}
      />
    </>
  );
}
