"use client";

import { ChevronDown } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { tr } from "@/i18n";
import { useLocale } from "@/i18n/client";

/** Une ligne de « À faire » qui se déplie sur place (retour d'essai du 2026-12-21 : « Tu cliques
 * dessus et d'un coup tu te retrouves sur la liste détaillée [...] on veut pas se retrouver sur une
 * autre page »). La ligne entière ouvre sa fiche juste en dessous et le dit (« Voir quoi faire ») ;
 * le bouton qui la règle et le menu « ··· » restent à droite, toujours à portée. */
export function TodoRow({
  info,
  act,
  menu,
  facts,
}: {
  info: ReactNode;
  act?: ReactNode;
  menu?: ReactNode;
  facts: ReactNode;
}) {
  const lang = useLocale();
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <li className="todo">
      <div className="todo-line">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
          className="todo-open"
        >
          {info}
          <span className="todo-more">
            {open
              ? tr(lang, { en: "Close", fr: "Replier" })
              : tr(lang, { en: "See what to do", fr: "Voir quoi faire" })}
            <ChevronDown
              aria-hidden="true"
              className={`size-4 flex-none transition-transform duration-200 motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
            />
          </span>
        </button>
        {act ? <span className="todo-act">{act}</span> : null}
        {menu ? <span className="todo-menu">{menu}</span> : null}
      </div>
      <div id={id} hidden={!open} className="todo-facts">
        {open ? facts : null}
      </div>
    </li>
  );
}
