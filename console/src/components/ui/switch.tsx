"use client";

import { cn } from "@/lib/format";

/** Un interrupteur, à la manière d'iOS : la même taille et la même courbe partout. */
export function Switch({
  on,
  label,
  disabled = false,
  onToggle,
}: {
  on: boolean;
  /** Ce qu'il allume, dit aux lecteurs d'écran. */
  label: string;
  disabled?: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={onToggle}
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
  );
}
