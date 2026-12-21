import { Clock3, Eye, PenLine } from "lucide-react";
import Link from "next/link";
import { type Locale, tr } from "@/i18n";
import type { NasRights } from "@/lib/agents/actions-ready";
import { MODE_LABEL } from "@/lib/agents/rights-words";

// Ce que Fulmar peut sur un NAS, d'un mot et d'un pictogramme, le même partout (retour d'essai du
// 2026-12-17) : un œil pour la lecture seule, une plume pour l'écriture, une horloge quand
// l'écriture attend quelque chose. Gris, orange de Fulmar, ambre.

const ICON = { read: Eye, write: PenLine, held: Clock3 } as const;
const TONE = { read: "b-off", write: "b-accent", held: "b-warn" } as const;

export function RightsChip({
  mode,
  lang,
  href,
}: {
  mode: NasRights["mode"];
  lang: Locale;
  /** Où l'on règle ces droits ; sans lien, le mot seul. */
  href?: string;
}) {
  const Icon = ICON[mode];
  const label = MODE_LABEL[mode][lang];
  const body = (
    <>
      <Icon className="size-3.5 flex-none" aria-hidden="true" />
      {label}
    </>
  );
  return href ? (
    <Link
      href={href}
      className={`b ${TONE[mode]} hover:no-underline`}
      title={tr(lang, {
        en: `${label}: see this NAS's rights`,
        fr: `${label} : voir les droits sur ce NAS`,
      })}
    >
      {body}
    </Link>
  ) : (
    <span className={`b ${TONE[mode]}`}>{body}</span>
  );
}
