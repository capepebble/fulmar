import type { Metadata } from "next";
import { headers } from "next/headers";
import { connection } from "next/server";
import { Suspense } from "react";
import { AccountSettings } from "@/components/auth/account";
import { type Locale, tr } from "@/i18n";
import { pageLocale } from "@/i18n/locales";
import { authStore, passwordMode } from "@/lib/auth";
import { rpIdFor } from "@/lib/auth/webauthn";
import { keyPrefix } from "@/lib/auth/writer-keys";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ lang: string }>;
}): Promise<Metadata> {
  const lang = await pageLocale(params);
  return {
    title: tr(lang, {
      en: "Sign-in & security",
      fr: "Connexion et sécurité",
    }),
  };
}

export default async function SecurityPage({
  params,
}: {
  params: Promise<{ lang: string }>;
}) {
  const lang = await pageLocale(params);
  return (
    <Suspense
      fallback={<div className="card h-[320px] animate-pulse" aria-hidden />}
    >
      <Security lang={lang} />
    </Suspense>
  );
}

/** Réglages › Connexion et sécurité : les clés d'accès, la façon d'entrer et le verrou de la
 * console (conception du 2026-12-08). */
async function Security({ lang }: { lang: Locale }) {
  await connection();
  if (!passwordMode())
    return (
      <p className="group-note m-0">
        {tr(lang, {
          en: "This console has no sign-in of its own, hence no passkey and no lock: whoever reaches it reads it. The project to install (deploy/) gives it one.",
          fr: "Cette console n'a pas de connexion propre, donc ni clé d'accès ni verrou : qui la joint la lit. Le projet à installer (deploy/) lui en donne une.",
        })}
      </p>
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
  );
}
