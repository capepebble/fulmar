import { type Locale, tr } from "@/i18n";

/** Les seuils d'un volume tels que le hub les garde, en Go libres (1 Go = 1024³ octets). */
export interface VolumeLimit {
  warning_free_gb: number | null;
  failure_free_gb: number | null;
}

/** Ce que le hub répond : les seuils posés, et la règle commune qui vaut pour les autres. */
export interface VolumeLimits {
  volumes: Record<string, VolumeLimit>;
  defaults: {
    warning_pct: number;
    failure_pct: number;
    warning_free_gb: number;
    failure_free_gb: number;
  };
}

/** Un NAS fictif suit la règle commune, et ses réglages ne s'enregistrent pas. */
export const DEMO_LIMITS: VolumeLimits = {
  volumes: {},
  defaults: {
    warning_pct: 80,
    failure_pct: 90,
    warning_free_gb: 5120,
    failure_free_gb: 1024,
  },
};

/** La règle qui vaut pour un volume, en une phrase. */
export function limitText(
  own: VolumeLimit | undefined,
  d: VolumeLimits["defaults"],
  lang: Locale,
): string {
  const tb = (gb: number) => tbFromGb(gb, lang);
  if (!own)
    return tr(lang, {
      en: `Alert: yellow below ${tb(d.warning_free_gb)} TB free (past ${d.warning_pct}%), red below ${tb(d.failure_free_gb)} TB (past ${d.failure_pct}%)`,
      fr: `Alerte : jaune sous ${tb(d.warning_free_gb)} To libres (passé ${d.warning_pct} %), rouge sous ${tb(d.failure_free_gb)} To (passé ${d.failure_pct} %)`,
    });
  const { warning_free_gb: w, failure_free_gb: f } = own;
  const parts = [
    w === null
      ? null
      : tr(lang, {
          en: `yellow below ${tb(w)} TB free`,
          fr: `jaune sous ${tb(w)} To libres`,
        }),
    f === null
      ? null
      : tr(lang, {
          en: `red below ${tb(f)} TB${w === null ? " free" : ""}`,
          fr: `rouge sous ${tb(f)} To${w === null ? " libres" : ""}`,
        }),
  ].filter(Boolean);
  return tr(lang, {
    en: `Your alert: ${parts.join(", ")}`,
    fr: `Votre alerte : ${parts.join(", ")}`,
  });
}

/** Des To tapés (« 4,5 », « 0.5 ») en Go ; vide : pas de seuil. */
export function gbFromTb(text: string): number | null | "invalid" {
  const clean = text.trim().replace(",", ".");
  if (!clean) return null;
  const tb = Number(clean);
  if (!Number.isFinite(tb) || tb <= 0 || tb > 100_000) return "invalid";
  return Math.max(1, Math.round(tb * 1024));
}

/** Des Go en To lisibles, au centième près. */
export function tbFromGb(gb: number | null, lang: Locale): string {
  if (gb === null) return "";
  const text = String(Math.round((gb / 1024) * 100) / 100);
  return lang === "fr" ? text.replace(".", ",") : text;
}

/** Ce qui part au hub : les volumes qui ont au moins un seuil, le rouge sous le jaune. */
export function limitsBody(
  fields: Record<string, { warning: string; failure: string }>,
):
  | { ok: true; volumes: Record<string, VolumeLimit> }
  | { ok: false; path: string } {
  const volumes: Record<string, VolumeLimit> = {};
  for (const [path, f] of Object.entries(fields)) {
    const warning = gbFromTb(f.warning);
    const failure = gbFromTb(f.failure);
    if (warning === "invalid" || failure === "invalid")
      return { ok: false, path };
    if (warning !== null && failure !== null && failure > warning)
      return { ok: false, path };
    if (warning === null && failure === null) continue;
    volumes[path] = { warning_free_gb: warning, failure_free_gb: failure };
  }
  return { ok: true, volumes };
}
