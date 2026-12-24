"use client";

import Link from "next/link";
import { unstable_isUnrecognizedActionError } from "next/navigation";
import { useEffect } from "react";
import { tr } from "@/i18n";
import { useLocale } from "@/i18n/client";
import { PRODUCT_NAME } from "@/lib/product";

/** Une page qui casse le dit dans les mots de la console, avec le geste qui la répare. Le cas
 * courant : le hub vient d'être mis à jour, et l'onglet resté ouvert parle à l'ancienne console
 * (revue du 2026-12-24 ; avant, l'écran brut de Next.js, en anglais). */
export function PageError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  useEffect(() => console.error(error), [error]);
  const outdated = unstable_isUnrecognizedActionError(error);
  const mark =
    error instanceof Error && "digest" in error ? String(error.digest) : null;
  return (
    <div
      role="alert"
      className="mx-auto flex max-w-md flex-col items-center gap-3 px-4 py-20 text-center"
    >
      <h1 className="m-0 font-semibold text-head tracking-[-0.02em]">
        {outdated
          ? t(
              `${PRODUCT_NAME} has been updated.`,
              `${PRODUCT_NAME} a été mis à jour.`,
            )
          : t(
              "This page could not be shown.",
              "Cette page n'a pas pu s'afficher.",
            )}
      </h1>
      <p className="m-0 text-fg-2">
        {outdated
          ? t(
              "This page dates from before the update. Reload it, then do it again: nothing was sent.",
              "Cette page date d'avant la mise à jour. Rechargez-la, puis recommencez : rien n'est parti.",
            )
          : t(
              "Your NAS are still being watched. Try again; if it goes on, the console's log says why.",
              "Vos NAS restent surveillés. Réessayez ; si cela continue, le journal de la console dit pourquoi.",
            )}
        {mark ? (
          <span className="meta mt-1 block">
            {t("Mark in the log:", "Repère dans le journal :")} {mark}
          </span>
        ) : null}
      </p>
      <div className="mt-3 flex flex-wrap justify-center gap-2">
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => (outdated ? window.location.reload() : retry())}
        >
          {outdated
            ? t("Reload the page", "Recharger la page")
            : t("Try again", "Réessayer")}
        </button>
        {outdated ? null : (
          <Link href="/" className="btn">
            {t("Back to the fleet", "Revenir au parc")}
          </Link>
        )}
      </div>
    </div>
  );
}
