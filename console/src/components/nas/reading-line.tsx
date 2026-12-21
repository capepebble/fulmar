"use client";

import { RefreshCw } from "lucide-react";
import { useState, useTransition } from "react";
import { recheckAction } from "@/app/[lang]/(console)/nas/add/actions";
import { tr } from "@/i18n";
import { useLocale } from "@/i18n/client";
import { INTL_TAG } from "@/i18n/locales";
import { useTextWatch } from "./text-watch";

/** En tête de l'onglet « À faire » d'un NAS (2026-12-21) : le hub ne lit pas le NAS, c'est le NAS
 * qui envoie son relevé complet ; on dit quand est arrivé le dernier, quand vient le prochain, et
 * « Revérifier maintenant » le demande tout de suite (programme 0.4.3 et plus). La page se met à
 * jour d'elle-même quand le relevé demandé arrive. */
export function ReadingLine({
  nasId,
  surveyAt,
  next,
  canRecheck,
  againPending,
}: {
  nasId: string;
  surveyAt: string | null;
  next: { kind: "due" | "rest"; at: string } | null;
  canRecheck: boolean;
  againPending: boolean;
}) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const [asked, setAsked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  useTextWatch(nasId, asked || againPending);
  const time = (iso: string) =>
    new Intl.DateTimeFormat(INTL_TAG[lang], { timeStyle: "short" }).format(
      new Date(iso),
    );
  const nextText = !next
    ? null
    : next.kind === "rest"
      ? t(
          `disks asleep: next when they wake, by ${time(next.at)}`,
          `disques en veille : le prochain à leur réveil, au plus tard ${time(next.at)}`,
        )
      : Date.parse(next.at) <= Date.now()
        ? t("next any moment", "le prochain d'un instant à l'autre")
        : t(`next by ${time(next.at)}`, `le prochain d'ici ${time(next.at)}`);
  const waiting = asked || againPending;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-1">
      <p className="meta m-0">
        {surveyAt
          ? t(
              `Last full reading at ${time(surveyAt)}`,
              `Dernier relevé complet à ${time(surveyAt)}`,
            )
          : t("No full reading yet", "Pas encore de relevé complet")}
        {nextText ? ` · ${nextText}` : ""}
      </p>
      {canRecheck ? (
        <button
          type="button"
          className="btn h-8 px-3 text-[13px]"
          disabled={busy || waiting}
          onClick={() => {
            setError(null);
            start(async () => {
              const r = await recheckAction(nasId);
              if (r.ok) setAsked(true);
              else setError(r.error[lang]);
            });
          }}
        >
          <RefreshCw
            className={`size-3.5 ${waiting ? "animate-spin motion-reduce:animate-none" : ""}`}
            aria-hidden="true"
          />
          {waiting
            ? t(
                "Asked: the NAS rereads within a minute",
                "Demandé : le NAS relit dans la minute",
              )
            : t("Recheck now", "Revérifier maintenant")}
        </button>
      ) : (
        <span className="meta">
          {t(
            "“Recheck now” comes with Fulmar 0.4.3 on this NAS.",
            "« Revérifier maintenant » viendra avec Fulmar 0.4.3 sur ce NAS.",
          )}
        </span>
      )}
      {error ? (
        <span role="alert" className="text-[12.5px] text-crit-text">
          {error}
        </span>
      ) : null}
    </div>
  );
}
