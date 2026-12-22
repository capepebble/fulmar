import type { Bay, Front } from "@/lib/fleet/chassis";

// La façade d'un NAS, dessinée d'après son modèle et ses disques (revue du 2026-12-21) : une
// baie par emplacement, un voyant par disque. Petite dans Le parc, grande dans Stockage, où
// chaque baie porte aussi son numéro chez DSM. Le dessin double ce que la ligne dit en mots :
// un lecteur d'écran n'en lit que l'étiquette.

const LED: Record<Exclude<Bay, null>, string> = {
  ok: "var(--ok)",
  warn: "var(--warn)",
  crit: "var(--crit)",
  off: "var(--off)",
};

export function NasFront({
  front,
  label,
  numbers = false,
  className,
}: {
  front: Front;
  label: string;
  /** Le numéro de chaque baie, celui de la liste des disques (grand dessin). */
  numbers?: boolean;
  className?: string;
}) {
  return front.rack ? (
    <Rack front={front} label={label} numbers={numbers} className={className} />
  ) : (
    <Tower
      front={front}
      label={label}
      numbers={numbers}
      className={className}
    />
  );
}

type Props = {
  front: Front;
  label: string;
  numbers: boolean;
  className?: string;
};

/** Un NAS de bureau : des tiroirs debout, en une ou deux rangées. */
function Tower({ front, label, numbers, className }: Props) {
  const rows = Math.ceil(front.bays.length / front.perRow);
  const bayH = rows > 1 ? 40 : 58;
  const w = 7 + front.perRow * 19 + 23;
  const h = 8 + rows * (bayH + 4) + 4;
  return (
    <svg
      viewBox={`0 0 ${w} ${h + 4}`}
      role="img"
      aria-label={label}
      className={className}
    >
      <rect x="8" y={h} width="11" height="3.5" rx="1" fill="var(--front-2)" />
      <rect
        x={w - 19}
        y={h}
        width="11"
        height="3.5"
        rx="1"
        fill="var(--front-2)"
      />
      <rect width={w} height={h} rx="6" fill="var(--front)" />
      {front.bays.map((bay, i) => {
        const x = 7 + (i % front.perRow) * 19;
        const y = 8 + Math.floor(i / front.perRow) * (bayH + 4);
        return (
          <g key={`${x}-${y}`}>
            <rect
              x={x}
              y={y}
              width="16"
              height={bayH}
              rx="2.5"
              fill={bay ? "var(--bay)" : "var(--front-2)"}
            />
            {bay ? (
              <>
                <rect
                  x={x + 5}
                  y={y + 5}
                  width="6"
                  height="1.6"
                  rx="0.8"
                  fill="var(--front)"
                  opacity="0.35"
                />
                <circle cx={x + 8} cy={y + bayH - 7} r="2.6" fill={LED[bay]} />
              </>
            ) : null}
            {numbers ? (
              <BayNumber n={i + 1} x={x + 8} y={y + bayH / 2} full={!!bay} />
            ) : null}
          </g>
        );
      })}
      <circle
        cx={w - 12.5}
        cy="14"
        r="2"
        fill={front.bays.includes("off") ? "var(--off)" : "var(--ok)"}
      />
      <circle
        cx={w - 12.5}
        cy={h - 16}
        r="4.6"
        fill="none"
        stroke="var(--bay)"
        strokeWidth="1.4"
      />
    </svg>
  );
}

/** Un NAS en baie : des tiroirs couchés, quatre par rangée. */
function Rack({ front, label, numbers, className }: Props) {
  const rows = Math.ceil(front.bays.length / front.perRow);
  const w = 11 + front.perRow * 25;
  const h = 7 + rows * 14;
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      role="img"
      aria-label={label}
      className={className}
    >
      <rect width={w} height={h} rx="3" fill="var(--front)" />
      {front.bays.map((bay, i) => {
        const x = 7 + (i % front.perRow) * 25;
        const y = 5 + Math.floor(i / front.perRow) * 14;
        return (
          <g key={`${x}-${y}`}>
            <rect
              x={x}
              y={y}
              width="22"
              height="11"
              rx="1.8"
              fill={bay ? "var(--bay)" : "var(--front-2)"}
            />
            {bay ? (
              <circle cx={x + 18} cy={y + 5.5} r="1.7" fill={LED[bay]} />
            ) : null}
            {numbers ? (
              <BayNumber n={i + 1} x={x + 7} y={y + 5.5} full={!!bay} small />
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}

function BayNumber({
  n,
  x,
  y,
  full,
  small = false,
}: {
  n: number;
  x: number;
  y: number;
  full: boolean;
  small?: boolean;
}) {
  return (
    <text
      x={x}
      y={y}
      fill={full ? "var(--front)" : "var(--bay)"}
      fontSize={small ? 6 : 8}
      fontWeight="600"
      textAnchor="middle"
      dominantBaseline="central"
      opacity={full ? 1 : 0.5}
    >
      {n}
    </text>
  );
}
