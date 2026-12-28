"use client";

import { tr } from "@/i18n";
import { useLocale } from "@/i18n/client";
import { qrPath } from "@/lib/agents/phones";

const MARGIN = 4;

/** Le QR code, sombre sur clair dans les deux thèmes : c'est ce que lisent les appareils photo.
 * Seule exception aux jetons de couleur de la console. */
export function Qr({
  modules,
  size = 232,
}: {
  modules: string[];
  size?: number;
}) {
  const side = modules.length + 2 * MARGIN;
  const lang = useLocale();
  return (
    <svg
      viewBox={`0 0 ${side} ${side}`}
      width={size}
      height={size}
      role="img"
      aria-label={tr(lang, {
        en: "QR code to scan with the phone",
        fr: "QR code à viser avec le téléphone",
      })}
      shapeRendering="crispEdges"
      className="h-auto max-w-full rounded-[12px] border border-[var(--border)]"
    >
      <rect width={side} height={side} fill="#ffffff" />
      <path d={qrPath(modules, MARGIN)} fill="#000000" />
    </svg>
  );
}
