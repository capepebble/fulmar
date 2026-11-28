import { type Locale, tr } from "@/i18n";
// Disques lus par l'agent : état, verdict de santé, usure lue dans SMART.

import type { Disk, DiskWear } from "./types";

/** Verdict d'un disque, d'après l'agent : son contrôle d'usure d'abord, puis l'état de DSM. */
export function diskVerdict(
  disk: Disk,
  lang: Locale,
): {
  tone: "ok" | "warn" | "crit" | "off";
  label: string;
} {
  // Le contrôle « Disques qui faiblissent » de l'agent nomme le disque : son verdict d'abord.
  const wear = disk.wear?.status;
  if (wear === "failed")
    return {
      tone: "crit",
      label: tr(lang, { en: "Weakening", fr: "Faiblit" }),
    };
  if (wear === "warning")
    return {
      tone: "warn",
      label: tr(lang, { en: "Watch", fr: "À surveiller" }),
    };
  return disk.healthy
    ? { tone: "ok", label: tr(lang, { en: "Healthy", fr: "Sain" }) }
    : {
        tone: "crit",
        label: tr(lang, { en: "In bad health", fr: "En mauvais état" }),
      };
}

const TEST_RESULT: Record<string, { en: string; fr: string }> = {
  damage: { en: "attention required", fr: "à vérifier" },
  aborted: { en: "aborted", fr: "interrompu" },
  interrupted: { en: "interrupted", fr: "interrompu" },
  extended_test_suggested: {
    en: "extended test advised",
    fr: "test étendu conseillé",
  },
};

/** Ce que SMART dit de l'usure, seulement ce qui compte ; `null` quand rien n'est à dire. */
export function wearText(w: DiskWear, lang: Locale): string | null {
  const parts: string[] = [];
  const n = (count: number, en: [string, string], fr: [string, string]) =>
    tr(lang, {
      en: `${count} ${count === 1 ? en[0] : en[1]}`,
      fr: `${count} ${count === 1 ? fr[0] : fr[1]}`,
    });
  if (w.reallocated)
    parts.push(
      n(
        w.reallocated,
        ["reallocated sector", "reallocated sectors"],
        ["secteur réalloué", "secteurs réalloués"],
      ),
    );
  if (w.pending)
    parts.push(
      parts.length
        ? n(w.pending, ["pending", "pending"], ["en attente", "en attente"])
        : n(
            w.pending,
            ["pending sector", "pending sectors"],
            ["secteur en attente", "secteurs en attente"],
          ),
    );
  if (w.uncorrectable)
    parts.push(
      n(
        w.uncorrectable,
        ["unreadable sector", "unreadable sectors"],
        ["secteur illisible", "secteurs illisibles"],
      ),
    );
  if (w.crc)
    parts.push(
      n(
        w.crc,
        ["cable error", "cable errors"],
        ["erreur de câble", "erreurs de câble"],
      ),
    );
  if (w.ssdLife != null)
    parts.push(
      tr(lang, {
        en: `${w.ssdLife} % life left`,
        fr: `${w.ssdLife} % de vie restante`,
      }),
    );
  const test = w.lastTest ? TEST_RESULT[w.lastTest] : undefined;
  if (test)
    parts.push(
      tr(lang, {
        en: `last SMART test: ${test.en}`,
        fr: `dernier test SMART : ${test.fr}`,
      }),
    );
  return parts.length ? parts.join(", ") : null;
}
