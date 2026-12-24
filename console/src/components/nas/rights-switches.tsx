"use client";

import { useEffect, useState } from "react";
import { type Texts, tr } from "@/i18n";
import { useLocale } from "@/i18n/client";
import {
  FOLDERS,
  RIGHT_LABEL,
  RIGHT_ORDER,
  type Right,
  rightsChange,
  toggleRight,
} from "@/lib/agents/releveur";
import { formatDateTime } from "@/lib/agents/time";
import { Switch } from "../ui/switch";
import { OrderButton } from "./order-button";

/** Ce qu'un droit fait, quand son nom ne suffit pas. */
export const RIGHT_HINT: Partial<Record<Right, Texts>> = {
  "rights.change": {
    en: "With Touch ID, without pasting anything in DSM. A right you add waits 24 hours and is announced in the DSM log. A right you remove is gone at once.",
    fr: "D'un Touch ID, sans rien coller dans DSM. Un droit ajouté attend 24 heures et s'annonce au Journal de DSM. Un droit retiré l'est tout de suite.",
  },
  [FOLDERS]: {
    en: "Names and sizes of folders, when you ask for them. Fulmar opens no file.",
    fr: "Le nom et la taille des dossiers, quand vous le demandez. Fulmar n'ouvre aucun fichier.",
  },
};

/** Les droits d'un NAS dont le texte permet qu'on les change d'ici (conception
 * 2026-12-23-pour-la-0.7.0, section 7) : des interrupteurs, puis une signature. Le NAS vérifie
 * l'ordre, applique un retrait aussitôt et fait attendre un ajout un jour. */
export function RightsSwitches({
  nasId,
  now,
  waiting,
  tz,
  loadedAt,
}: {
  nasId: string;
  now: Right[];
  waiting: { right: Right; from: string }[];
  tz: string;
  /** L'heure de la page, pour dire « demain » sans dépendre de l'horloge du navigateur. */
  loadedAt: string;
}) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const pending = waiting.map((w) => w.right);
  const current = RIGHT_ORDER.filter(
    (r) => now.includes(r) || pending.includes(r),
  );
  const said = current.join();
  const [wanted, setWanted] = useState<Right[]>(current);
  const [sent, setSent] = useState(false);
  // Le NAS a répondu : les interrupteurs suivent ce qu'il applique.
  useEffect(() => {
    setWanted(RIGHT_ORDER.filter((r) => said.split(",").includes(r)));
  }, [said]);
  const change = rightsChange(now, pending, wanted);
  const changed =
    change.added.length + change.removed.length + change.cancelled.length > 0;
  return (
    <>
      {RIGHT_ORDER.map((r) => {
        const from = waiting.find((w) => w.right === r)?.from;
        const hint = RIGHT_HINT[r]?.[lang];
        return (
          <div key={r} className="srow plain">
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="srow-t">{RIGHT_LABEL[r][lang]}</span>
              {hint ? <span className="srow-d">{hint}</span> : null}
              {from && wanted.includes(r) ? (
                <span className="text-small text-warn-text">
                  {t(
                    `Waiting: allowed ${formatDateTime(from, new Date(loadedAt), tz, lang)}.`,
                    `En attente : permis ${formatDateTime(from, new Date(loadedAt), tz, lang)}.`,
                  )}
                </span>
              ) : null}
            </span>
            <span className="srow-v">
              <Switch
                on={wanted.includes(r)}
                label={RIGHT_LABEL[r][lang]}
                onToggle={() => {
                  setSent(false);
                  setWanted(toggleRight(wanted, r));
                }}
              />
            </span>
          </div>
        );
      })}
      {changed || sent ? (
        <div className="srow plain flex-col items-start gap-2 py-4">
          <OrderButton
            // Un autre choix, un autre ordre : le plan affiché ne ment jamais.
            key={wanted.join()}
            act="rights.change"
            nas={[nasId]}
            rights={{ wanted, now, waiting: pending }}
            note={
              change.removed.includes("rights.change")
                ? t(
                    "Without “Change these rights from here”, the next change takes a new text pasted in DSM.",
                    "Sans « Changer ces droits d'ici », le prochain changement demandera un nouveau texte collé dans DSM.",
                  )
                : undefined
            }
            allowed
            primary
            label={{ en: "Apply…", fr: "Appliquer…" }}
            onCancel={() => setWanted(current)}
            onSent={() => setSent(true)}
          />
        </div>
      ) : null}
    </>
  );
}
