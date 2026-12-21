"use client";

import { ChevronDown } from "lucide-react";
import { type ReactNode, useState } from "react";

/** Une ligne de « À faire » qui se déplie sur place (retour d'essai du 2026-12-21 : « Tu cliques
 * dessus et d'un coup tu te retrouves sur la liste détaillée [...] on veut pas se retrouver sur une
 * autre page ») : un clic sur la ligne ouvre sa fiche juste en dessous ; ses boutons restent à
 * droite, toujours à portée. */
export function TodoRow({
  info,
  actions,
  facts,
}: {
  info: ReactNode;
  actions?: ReactNode;
  facts: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="@container border-border border-t first:border-t-0">
      <div className="row flex-col items-stretch gap-2.5 @xl:flex-row @xl:items-center @xl:gap-4">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex min-w-0 grow cursor-pointer items-start gap-3 bg-transparent p-0 text-left text-inherit"
        >
          <span className="flex min-w-0 grow flex-col gap-1.5 @xl:flex-row @xl:items-center @xl:gap-4">
            {info}
          </span>
          <ChevronDown
            aria-hidden="true"
            className={`icon mt-0.5 size-4 flex-none text-fg-3 transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
          />
        </button>
        {actions ? (
          <span className="flex flex-none items-center">{actions}</span>
        ) : null}
      </div>
      {open ? facts : null}
    </div>
  );
}
