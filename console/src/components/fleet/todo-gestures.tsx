"use client";

import { Clock, EyeOff } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { setFollow, snoozeCheck, wakeCheck } from "@/app/actions";
import { tr } from "@/i18n";
import { useLocale } from "@/i18n/client";

// « Plus tard » et « Ignorer » (2026-12-21) : vider « À faire » de ce qu'on sait mais qu'on fera
// plus tard, comme on archive ses courriels. Des préférences de la console, jamais une action sur
// le NAS ; tout se retrouve dans les filtres « Plus tard » et « Ignorés » de « À faire ».

type Open = null | "later" | "ignore";

const CHOICES = [
  { id: "1w", label: { en: "1 week", fr: "1 semaine" } },
  { id: "1m", label: { en: "1 month", fr: "1 mois" } },
  { id: "3m", label: { en: "3 months", fr: "3 mois" } },
] as const;

/** Les deux gestes d'une ligne : la mettre en pause jusqu'à une date, ou ne plus la suivre. */
export function TodoGestures({
  nasId,
  nasName,
  checkId,
}: {
  nasId: string;
  nasName: string;
  checkId: string;
}) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const router = useRouter();
  const [open, setOpen] = useState<Open>(null);
  const [choice, setChoice] = useState<string>("1m");
  const [date, setDate] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();

  function later() {
    setError(null);
    start(async () => {
      const r = await snoozeCheck(
        nasId,
        checkId,
        choice === "date" ? date : choice,
        note,
        lang,
      );
      if (!r.ok) return setError(r.reason ?? t("Not kept.", "Non retenu."));
      setOpen(null);
      router.refresh();
    });
  }

  function ignore(scope: string) {
    setError(null);
    start(async () => {
      const r = await setFollow(scope, checkId, false, lang);
      if (!r.ok) return setError(r.reason ?? t("Not kept.", "Non retenu."));
      setOpen(null);
      router.refresh();
    });
  }

  const toggle = (which: Exclude<Open, null>) => {
    setError(null);
    setOpen(open === which ? null : which);
  };

  return (
    <span className="relative flex items-center gap-1">
      <button
        type="button"
        className="btn h-8 px-3 text-[13px]"
        aria-expanded={open === "later"}
        onClick={() => toggle("later")}
      >
        <Clock className="size-3.5" aria-hidden="true" />
        {t("Later", "Plus tard")}
      </button>
      <button
        type="button"
        className="btn h-8 px-3 text-[13px]"
        aria-expanded={open === "ignore"}
        onClick={() => toggle("ignore")}
      >
        <EyeOff className="size-3.5" aria-hidden="true" />
        {t("Ignore", "Ignorer")}
      </button>
      {open ? (
        <span
          role="dialog"
          aria-label={
            open === "later"
              ? t("Postpone", "Mettre en pause")
              : t("Ignore", "Ignorer")
          }
          className="absolute top-full right-0 z-30 mt-2 flex w-[300px] max-w-[calc(100vw-32px)] flex-col gap-3 rounded-[16px] bg-[var(--glass-strong)] p-4 text-left shadow-[var(--shadow-pop)] backdrop-blur-[20px]"
        >
          {open === "later" ? (
            <>
              <span className="text-[13px] text-fg-2">
                {t(
                  "Out of To do until then. It comes back by itself at that date, or at once if it gets worse.",
                  "Hors de « À faire » jusque-là. La ligne revient d'elle-même à cette date, ou tout de suite si la situation empire.",
                )}
              </span>
              <span className="seg self-start">
                {CHOICES.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className="seg-b"
                    aria-current={choice === c.id ? "true" : undefined}
                    onClick={() => setChoice(c.id)}
                  >
                    {c.label[lang]}
                  </button>
                ))}
                <button
                  type="button"
                  className="seg-b"
                  aria-current={choice === "date" ? "true" : undefined}
                  onClick={() => setChoice("date")}
                >
                  {t("Date", "Date")}
                </button>
              </span>
              {choice === "date" ? (
                <input
                  type="date"
                  className="field h-9"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  aria-label={t("Until", "Jusqu'au")}
                />
              ) : null}
              <input
                type="text"
                className="field h-9"
                maxLength={140}
                placeholder={t(
                  "Note (optional): no budget before March",
                  "Note (facultative) : pas de budget avant mars",
                )}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                aria-label={t("Note", "Note")}
              />
              <span className="flex justify-end gap-2">
                <button
                  type="button"
                  className="btn h-8 px-3 text-[13px]"
                  onClick={() => setOpen(null)}
                >
                  {t("Cancel", "Annuler")}
                </button>
                <button
                  type="button"
                  className="btn btn-primary h-8 px-3 text-[13px]"
                  disabled={busy || (choice === "date" && !date)}
                  onClick={later}
                >
                  {t("Postpone", "Mettre en pause")}
                </button>
              </span>
            </>
          ) : (
            <>
              <span className="text-[13px] text-fg-2">
                {t(
                  "This check stops counting: no color, no line in To do. It stays under Ignored, to follow again in one click.",
                  "Ce contrôle ne compte plus : ni couleur, ni ligne dans « À faire ». Il reste sous « Ignorés », à suivre de nouveau d'un clic.",
                )}
              </span>
              <span className="flex flex-col gap-2">
                <button
                  type="button"
                  className="btn justify-start"
                  disabled={busy}
                  onClick={() => ignore(nasId)}
                >
                  {t(`On ${nasName} only`, `Sur ${nasName} seulement`)}
                </button>
                <button
                  type="button"
                  className="btn justify-start"
                  disabled={busy}
                  onClick={() => ignore("*")}
                >
                  {t("On every NAS", "Sur tous les NAS")}
                </button>
              </span>
            </>
          )}
          {error ? (
            <span role="alert" className="text-[12.5px] text-crit-text">
              {error}
            </span>
          ) : null}
        </span>
      ) : null}
    </span>
  );
}

/** « Plus tard » : reprendre une ligne en pause. */
export function WakeButton({
  nasId,
  checkId,
}: {
  nasId: string;
  checkId: string;
}) {
  const lang = useLocale();
  const router = useRouter();
  const [busy, start] = useTransition();
  return (
    <button
      type="button"
      className="btn h-8 px-3 text-[13px]"
      disabled={busy}
      onClick={() =>
        start(async () => {
          await wakeCheck(nasId, checkId);
          router.refresh();
        })
      }
    >
      {tr(lang, { en: "Back to To do", fr: "Remettre à faire" })}
    </button>
  );
}

/** « Ignorés » : suivre de nouveau un contrôle. */
export function FollowAgainButton({
  scope,
  checkId,
}: {
  scope: string;
  checkId: string;
}) {
  const lang = useLocale();
  const router = useRouter();
  const [busy, start] = useTransition();
  return (
    <button
      type="button"
      className="btn h-8 px-3 text-[13px]"
      disabled={busy}
      onClick={() =>
        start(async () => {
          await setFollow(scope, checkId, true, lang);
          router.refresh();
        })
      }
    >
      {tr(lang, { en: "Follow again", fr: "Suivre de nouveau" })}
    </button>
  );
}
