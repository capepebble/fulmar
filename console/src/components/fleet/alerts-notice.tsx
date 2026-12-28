"use client";

import { BellRing, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { type Texts, tr } from "@/i18n";
import { useLocale } from "@/i18n/client";
import { ALERTS_LATER } from "@/lib/agents/alerts";
import { cn } from "@/lib/format";

/** En tête du parc : personne n'est prévenu quand un disque lâche, ou les alertes ne partent
 * plus. Le premier peut attendre (« Plus tard », trente jours sur ce navigateur) ; le second,
 * non : on croit être prévenu, et on ne l'est pas. */
export function AlertsNotice({
  failing,
  quiet = false,
}: {
  /** Ce qui empêche l'envoi ; null : aucun canal n'est réglé. */
  failing: Texts | null;
  /** Un téléphone lit le parc, mais ses alertes sont coupées. */
  quiet?: boolean;
}) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const [gone, setGone] = useState(false);
  if (gone) return null;
  const Icon = failing ? TriangleAlert : BellRing;
  return (
    <section
      aria-label={t("Alerts", "Alertes")}
      className="card flex items-center gap-x-4 gap-y-3 max-md:items-start px-[18px] py-3.5 max-md:flex-wrap"
    >
      <Icon
        className={cn(
          "size-5 flex-none",
          failing ? "text-crit-text" : "text-[var(--accent-text)]",
        )}
        aria-hidden="true"
      />
      <p className="m-0 min-w-0 flex-1 text-body leading-[1.45] max-md:basis-[calc(100%-40px)]">
        <strong className="font-semibold">
          {failing
            ? t("Your alerts no longer leave.", "Vos alertes ne partent plus.")
            : quiet
              ? t("No phone rings yet.", "Aucun téléphone ne sonne encore.")
              : t(
                  "Nobody is told when something breaks.",
                  "Personne n'est prévenu quand quelque chose casse.",
                )}
        </strong>{" "}
        <span className="text-fg-2">
          {failing
            ? failing[lang]
            : quiet
              ? t(
                  "In the app, open Account and turn on “Alerts on this phone”.",
                  "Dans l'appli, ouvrez Compte et activez « Alertes sur ce téléphone ».",
                )
              : t(
                  "Fulmar can write to you by email or on your phone, for free.",
                  "Fulmar peut vous écrire par courriel ou sur votre téléphone, gratuitement.",
                )}
        </span>
      </p>
      <span className="flex flex-none flex-wrap items-center gap-2 max-md:pl-9">
        {/* Le geste est sur le téléphone : ici, il n'y a que les autres moyens. */}
        <Link
          href="/settings/alerts"
          className={cn("btn", !quiet && "btn-primary")}
        >
          {failing
            ? t("Fix the alerts", "Réparer les alertes")
            : quiet
              ? t("Other ways", "Autres moyens")
              : t("Set up alerts", "Régler les alertes")}
        </Link>
        {failing ? null : (
          <button
            type="button"
            className="btn"
            onClick={() => {
              // biome-ignore lint/suspicious/noDocumentCookie: une préférence de ce navigateur, comme la langue
              document.cookie = `${ALERTS_LATER}=1; Path=/; Max-Age=2592000; SameSite=Lax`;
              setGone(true);
            }}
          >
            {t("Later", "Plus tard")}
          </button>
        )}
      </span>
    </section>
  );
}
