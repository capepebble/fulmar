import { ChevronRight, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/format";

// Les briques des réglages (refonte du 2026-12-16), à la manière de ceux d'un Mac ou d'un
// iPhone : un titre de groupe au-dessus de la carte, des lignes à pastille d'icône, la note
// d'explication sous la carte. L'explication longue se replie derrière « En savoir plus ».

export type GlyphTone =
  | "accent"
  | "blue"
  | "green"
  | "indigo"
  | "purple"
  | "red"
  | "teal"
  | "gray";

/** La pastille d'icône d'une ligne, comme dans les Réglages. */
export function Glyph({
  icon: Icon,
  tone = "gray",
}: {
  icon: LucideIcon;
  tone?: GlyphTone;
}) {
  return (
    <span className={`glyph g-${tone}`} aria-hidden="true">
      <Icon className="icon" />
    </span>
  );
}

/** Un groupe de réglages : son titre, sa carte, sa note. */
export function Group({
  id,
  label,
  note,
  children,
  className,
}: {
  /** L'ancre du groupe (liens venus d'ailleurs). */
  id?: string;
  label?: React.ReactNode;
  /** L'explication, sous la carte, discrète. */
  note?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section
      id={id}
      className={cn("flex scroll-mt-24 flex-col gap-2", className)}
      aria-labelledby={id && label ? `${id}-t` : undefined}
    >
      {label ? (
        <h2 className="group-label" id={id ? `${id}-t` : undefined}>
          {label}
        </h2>
      ) : null}
      <div className="card">{children}</div>
      {note ? <div className="group-note">{note}</div> : null}
    </section>
  );
}

/** Une ligne de réglage : pastille, titre, précision ; à droite, une valeur ou un geste. Avec
 * `href`, toute la ligne mène quelque part, et le chevron le dit. */
export function Row({
  icon,
  tone,
  title,
  detail,
  value,
  href,
  children,
}: {
  icon?: LucideIcon;
  tone?: GlyphTone;
  title: React.ReactNode;
  detail?: React.ReactNode;
  /** La valeur du moment, à droite, en gris. */
  value?: React.ReactNode;
  href?: string;
  /** Le geste de la ligne (un bouton), à droite. */
  children?: React.ReactNode;
}) {
  const body = (
    <>
      {icon ? <Glyph icon={icon} tone={tone} /> : null}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="srow-t">{title}</span>
        {detail ? <span className="srow-d">{detail}</span> : null}
      </span>
      {value || children || href ? (
        <span className="srow-v">
          {value}
          {children}
          {href ? (
            <ChevronRight className="icon chev size-4" aria-hidden="true" />
          ) : null}
        </span>
      ) : null}
    </>
  );
  const cls = cn("srow", !icon && "plain");
  return href ? (
    <Link href={href} className={cls}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

/** L'explication longue, repliée : on la lit si on la veut, elle n'encombre pas la page. */
export function More({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <details className="more">
      <summary>{label}</summary>
      <div className="flex flex-col gap-1.5">{children}</div>
    </details>
  );
}
