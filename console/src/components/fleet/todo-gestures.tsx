"use client";

import { Clock, Ellipsis, Eye, EyeOff } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { setDiskAside, setFollow, snoozeCheck, wakeCheck } from "@/app/actions";
import { tr } from "@/i18n";
import { useLocale } from "@/i18n/client";

// « Plus tard » et « Ignorer » (2026-12-21) : vider « À faire » de ce qu'on sait mais qu'on fera
// plus tard, comme on archive ses courriels. Des réglages du hub, que les téléphones et les
// alertes suivent, jamais une action sur le NAS ; tout se retrouve dans les filtres « Plus tard » et « Ignorés » de « À faire ».

type Open = null | "menu" | "later" | "ignore";

const CHOICES = [
  { id: "1w", label: { en: "1 week", fr: "1 semaine" } },
  { id: "1m", label: { en: "1 month", fr: "1 mois" } },
  { id: "3m", label: { en: "3 months", fr: "3 mois" } },
] as const;

/** Le menu « ··· » d'une ligne : la mettre en pause jusqu'à une date, ou ne plus la suivre. Deux
 * boutons sur chaque ligne pesaient plus que le problème lui-même (revue du 2026-12-21). */
export function TodoMenu({
  nasId,
  nasName,
  checkId,
  disk,
  aside,
  about,
}: {
  nasId: string;
  nasName: string;
  checkId: string;
  /** Un seul disque (« Drive 7 »), depuis Stockage : le hub garde ses compteurs, et il revient
   * dès que l'un d'eux monte (2026-12-23). Absent : le contrôle entier. */
  disk?: string;
  /** Déjà mis de côté : seul (« disk »), ou avec tout le contrôle (`whole`, et comment). */
  aside?: "disk" | { whole: "ignored" | "later" };
  /** Le problème de la ligne, pour nommer le menu aux lecteurs d'écran. */
  about: string;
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
  const box = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLSpanElement>(null);

  // Un menu se ferme en cliquant ailleurs ou par Échap, et le clavier y entre à l'ouverture.
  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLElement>("button, input")?.focus();
    const outside = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(null);
    };
    const onEscape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(null);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", onEscape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", onEscape);
    };
  }, [open]);

  function later() {
    setError(null);
    start(async () => {
      const until = choice === "date" ? date : choice;
      const r = disk
        ? await setDiskAside(nasId, disk, until, note, lang)
        : await snoozeCheck(nasId, checkId, until, note, lang);
      if (!r.ok) return setError(r.reason ?? t("Not kept.", "Non retenu."));
      setOpen(null);
      router.refresh();
    });
  }

  function ignore(scope: string) {
    setError(null);
    start(async () => {
      const r = disk
        ? await setDiskAside(nasId, disk, "ignored", note, lang)
        : await setFollow(scope, checkId, false, lang);
      if (!r.ok) return setError(r.reason ?? t("Not kept.", "Non retenu."));
      setOpen(null);
      router.refresh();
    });
  }

  function follow() {
    setError(null);
    start(async () => {
      const r =
        aside === "disk" && disk
          ? await setDiskAside(nasId, disk, "follow", "", lang)
          : aside !== "disk" && aside?.whole === "later"
            ? await wakeCheck(nasId, checkId, lang)
            : await setFollow(nasId, checkId, true, lang);
      if (!r.ok) return setError(r.reason ?? t("Not kept.", "Non retenu."));
      setOpen(null);
      router.refresh();
    });
  }

  const go = (which: Open) => {
    setError(null);
    setOpen(which);
  };

  return (
    <span ref={box} className="relative flex" data-open={open ? "" : undefined}>
      <button
        ref={button}
        type="button"
        className="dots"
        aria-haspopup="dialog"
        aria-expanded={open !== null}
        aria-label={t(
          `Later or ignore: ${about}`,
          `Plus tard ou ignorer : ${about}`,
        )}
        onClick={() => go(open ? null : "menu")}
      >
        <Ellipsis className="size-5" aria-hidden="true" />
      </button>
      {open === "menu" ? (
        <span
          ref={panel}
          role="dialog"
          aria-label={t("Later or ignore", "Plus tard ou ignorer")}
          className="menu"
        >
          {aside ? (
            <button type="button" disabled={busy} onClick={follow}>
              <Eye aria-hidden="true" />
              {t("Follow again", "Suivre de nouveau")}
            </button>
          ) : null}
          <button type="button" onClick={() => go("later")}>
            <Clock aria-hidden="true" />
            {t("Later…", "Plus tard…")}
          </button>
          <button type="button" onClick={() => go("ignore")}>
            <EyeOff aria-hidden="true" />
            {t("Ignore…", "Ignorer…")}
          </button>
          {error ? (
            <span
              role="alert"
              className="px-2.5 py-1 text-crit-text text-small"
            >
              {error}
            </span>
          ) : null}
        </span>
      ) : open ? (
        <span
          ref={panel}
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
              <span className="text-small text-fg-2">
                {disk
                  ? t(
                      "No color, no line in To do, no alert until then. This disk comes back at that date, or at once if one of its counts goes up.",
                      "Ni couleur, ni ligne dans « À faire », ni alerte jusque-là. Ce disque revient à cette date, ou tout de suite si l'un de ses compteurs monte.",
                    )
                  : t(
                      "Out of To do until then, with no alert. It comes back by itself at that date, or at once if it gets worse.",
                      "Hors de « À faire » jusque-là, sans alerte. La ligne revient d'elle-même à cette date, ou tout de suite si la situation empire.",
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
              <span className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  className="btn h-8 px-3 text-small"
                  onClick={() => setOpen(null)}
                >
                  {t("Cancel", "Annuler")}
                </button>
                <button
                  type="button"
                  className="btn btn-primary h-8 px-3 text-small"
                  disabled={busy || (choice === "date" && !date)}
                  onClick={later}
                >
                  {t("Postpone", "Mettre en pause")}
                </button>
              </span>
            </>
          ) : (
            <>
              <span className="text-small text-fg-2">
                {disk
                  ? t(
                      "No color, no line in To do, no alert for this disk. If one of its counts goes up, it comes back and says so: ignore it again, or postpone it.",
                      "Ni couleur, ni ligne dans « À faire », ni alerte pour ce disque. Si l'un de ses compteurs monte, il revient et le dit : à ignorer de nouveau, ou à reporter.",
                    )
                  : t(
                      "This check stops counting: no color, no line in To do, no alert. It stays under Ignored, to follow again in one click.",
                      "Ce contrôle ne compte plus : ni couleur, ni ligne dans « À faire », ni alerte. Il reste sous « Ignorés », à suivre de nouveau d'un clic.",
                    )}
              </span>
              {disk ? (
                <span className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    className="btn h-8 px-3 text-small"
                    onClick={() => setOpen(null)}
                  >
                    {t("Cancel", "Annuler")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary h-8 px-3 text-small"
                    disabled={busy}
                    onClick={() => ignore(nasId)}
                  >
                    {t("Ignore this disk", "Ignorer ce disque")}
                  </button>
                </span>
              ) : (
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
              )}
            </>
          )}
          {error ? (
            <span role="alert" className="text-small text-crit-text">
              {error}
            </span>
          ) : null}
        </span>
      ) : null}
    </span>
  );
}

/** Un bouton qui remet une ligne dans « À faire » ; un hub qui ne répond pas se dit dessous. */
function ReturnButton({
  label,
  run,
}: {
  label: string;
  run: () => Promise<{ ok: boolean; reason?: string }>;
}) {
  const lang = useLocale();
  const router = useRouter();
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="flex flex-col items-end gap-1">
      <button
        type="button"
        className="btn h-8 px-3 text-small"
        disabled={busy}
        onClick={() =>
          start(async () => {
            const r = await run();
            setError(
              r.ok
                ? null
                : (r.reason ??
                    tr(lang, { en: "Not kept.", fr: "Non retenu." })),
            );
            router.refresh();
          })
        }
      >
        {label}
      </button>
      {error ? (
        <span role="alert" className="text-small text-crit-text">
          {error}
        </span>
      ) : null}
    </span>
  );
}

/** « Plus tard » : reprendre une ligne en pause ; `disk` : un disque mis de côté seul. */
export function WakeButton({
  nasId,
  checkId,
  disk,
}: {
  nasId: string;
  checkId: string;
  disk?: string;
}) {
  const lang = useLocale();
  return (
    <ReturnButton
      label={tr(lang, { en: "Back to To do", fr: "Remettre à faire" })}
      run={() =>
        disk
          ? setDiskAside(nasId, disk, "follow", "", lang)
          : wakeCheck(nasId, checkId, lang)
      }
    />
  );
}

/** « Ignorés » : suivre de nouveau un contrôle. */
export function FollowAgainButton({
  scope,
  checkId,
  disk,
}: {
  scope: string;
  checkId: string;
  disk?: string;
}) {
  const lang = useLocale();
  return (
    <ReturnButton
      label={tr(lang, { en: "Follow again", fr: "Suivre de nouveau" })}
      run={() =>
        disk
          ? setDiskAside(scope, disk, "follow", "", lang)
          : setFollow(scope, checkId, true, lang)
      }
    />
  );
}
