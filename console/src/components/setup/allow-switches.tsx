"use client";

import type { Locale } from "@/i18n";
import {
  NO_WRITER_KEY,
  WRITE_ACTS,
  type WriteAct,
} from "@/lib/agents/releveur";
import { cn } from "@/lib/format";

// Les actions qu'un texte permet sur ordre signé (conception 2026-12-11-ecritures-ordre-signe,
// section 9) : toutes éteintes par défaut ; éteintes, le NAS reste en lecture seule. Chaque ordre
// se signe ensuite d'un Touch ID ou d'un Face ID, et le NAS le vérifie lui-même.

const LABELS: Record<WriteAct, { en: string; fr: string }> = {
  "dsm.update": { en: "Update DSM", fr: "Mettre à jour DSM" },
  "packages.update": { en: "Update packages", fr: "Mettre à jour les paquets" },
  "access.close": { en: "Close SSH and Telnet", fr: "Fermer SSH et Telnet" },
};

const ORDER: readonly WriteAct[] = [
  "dsm.update",
  "packages.update",
  "access.close",
];

export function AllowSwitches({
  value,
  onChange,
  writers,
  lang,
  licensed,
}: {
  value: readonly WriteAct[];
  onChange: (next: WriteAct[]) => void;
  writers: number;
  lang: Locale;
  /** Le hub a une licence Perso ou Pro (conception 2026-12-12-actions-payantes) : sans elle, les
   * interrupteurs restent éteints, et la page dit où l'ajouter. */
  licensed: boolean;
}) {
  const t = (en: string, fr: string) => (lang === "fr" ? fr : en);
  return (
    <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
      <legend className="mb-1 p-0 font-semibold text-[14px]">
        {t("Allow, on a signed order", "Autoriser, sur ordre signé")}
      </legend>
      {ORDER.map((act) => {
        const on = value.includes(act);
        return (
          <label
            key={act}
            className="flex items-center justify-between gap-3 text-[14px]"
          >
            <span>{LABELS[act][lang]}</span>
            <button
              type="button"
              role="switch"
              aria-checked={on}
              aria-label={LABELS[act][lang]}
              disabled={!licensed}
              onClick={() =>
                onChange(
                  WRITE_ACTS.filter((a) =>
                    a === act ? !on : value.includes(a),
                  ),
                )
              }
              className={cn(
                "relative h-[22px] w-[38px] flex-none rounded-full transition-colors duration-200 disabled:opacity-40",
                on ? "bg-[var(--accent)]" : "bg-[var(--segmented)]",
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "absolute top-[2px] left-[2px] size-[18px] rounded-full bg-white shadow-[0_2px_4px_rgb(0_0_0/0.2)] transition-transform duration-300 [transition-timing-function:var(--spring)]",
                  on && "translate-x-4",
                )}
              />
            </button>
          </label>
        );
      })}
      {licensed ? null : (
        <p className="m-0 text-[14px] text-fg-2 leading-[1.5]">
          {t(
            "Actions come with Perso or Pro; reading stays free. Add your plan to this hub in ",
            "Les actions viennent avec Perso ou Pro ; la lecture reste gratuite. Ajoutez votre abonnement à ce hub dans ",
          )}
          <a href="/account#actions-licence">
            {t("Your access", "Votre accès")}
          </a>
          .
        </p>
      )}
      <p className="meta m-0">
        {value.length
          ? t(
              "Each order is signed with Touch ID or Face ID, and the NAS checks it itself. Nothing else can be done: no account, no file, no free command.",
              "Chaque ordre se signe d'un Touch ID ou d'un Face ID, et le NAS le vérifie lui-même. Rien d'autre n'est possible : ni compte, ni fichier, ni commande libre.",
            )
          : t(
              "All off: the NAS stays read only.",
              "Tout éteint : le NAS reste en lecture seule.",
            )}
      </p>
      {value.length && !writers ? (
        <p role="alert" className="m-0 text-[13px] text-crit-text">
          {NO_WRITER_KEY[lang]}
        </p>
      ) : null}
    </fieldset>
  );
}
