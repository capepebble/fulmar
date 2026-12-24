"use client";

import type { Locale } from "@/i18n";
import {
  FOLDERS,
  NO_WRITER_KEY,
  RIGHT_LABEL,
  toggleAct,
  WRITE_ACT_LABEL,
  WRITE_ACT_ORDER,
  type WriteAct,
} from "@/lib/agents/releveur";
import { Switch } from "../ui/switch";

// Les actions qu'un texte permet sur ordre signé (conception 2026-12-11-ecritures-ordre-signe,
// section 9) : toutes éteintes par défaut ; éteintes, le NAS reste en lecture seule. Chaque ordre
// se signe ensuite d'un Touch ID ou d'un Face ID, et le NAS le vérifie lui-même.

const LABELS = WRITE_ACT_LABEL;
const ORDER = WRITE_ACT_ORDER;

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
      <legend className="mb-1 p-0 font-semibold text-body">
        {t("Allow, on a signed order", "Autoriser, sur ordre signé")}
      </legend>
      {ORDER.map((act) => {
        const on = value.includes(act);
        return (
          <div
            key={act}
            className="flex items-center justify-between gap-3 text-body"
          >
            <span>{LABELS[act][lang]}</span>
            <Switch
              on={on}
              label={LABELS[act][lang]}
              disabled={!licensed}
              onToggle={() => onChange(toggleAct(value, act))}
            />
          </div>
        );
      })}
      {licensed ? null : (
        <p className="m-0 text-body text-fg-2 leading-[1.5]">
          {t(
            "Actions come with Personal or Pro; reading stays free. Add your plan to this hub in ",
            "Les actions viennent avec Perso ou Pro ; la lecture reste gratuite. Ajoutez votre abonnement à ce hub dans ",
          )}
          <a href="/settings/actions">
            {t("Settings › Actions", "Réglages › Actions")}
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
        <p role="alert" className="m-0 text-small text-crit-text">
          {NO_WRITER_KEY[lang]}
        </p>
      ) : null}
    </fieldset>
  );
}

/** Lire le poids des dossiers partagés (conception 2026-12-23-pour-la-0.7.0, section 8) : une
 * lecture que ce texte permet ou non, gratuite, éteinte par défaut. */
export function FoldersSwitch({
  on,
  onChange,
  lang,
}: {
  on: boolean;
  onChange: (next: boolean) => void;
  lang: Locale;
}) {
  return (
    <div className="flex flex-col gap-1 text-body">
      <div className="flex items-center justify-between gap-3">
        <span className="font-semibold">{RIGHT_LABEL[FOLDERS][lang]}</span>
        <Switch
          on={on}
          label={RIGHT_LABEL[FOLDERS][lang]}
          onToggle={() => onChange(!on)}
        />
      </div>
      <p className="meta m-0">
        {lang === "fr"
          ? "Pour voir ce qui prend de la place dans un dossier partagé, quand vous le demandez. Le NAS envoie à ce hub le nom et la taille des dossiers, et le nom des 50 plus gros fichiers si vous le demandez ; Fulmar n'ouvre aucun fichier."
          : "To see what takes up space in a shared folder, when you ask for it. The NAS sends this hub the names and sizes of folders, and the names of the 50 largest files if you ask; Fulmar opens no file."}
      </p>
    </div>
  );
}
