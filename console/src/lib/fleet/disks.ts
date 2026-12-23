import { type Locale, tr } from "@/i18n";
// Disques lus par l'agent : état, verdict de santé, usure lue dans SMART.

import { plural } from "@/lib/format";
import type { Disk, DiskWear, Nas } from "./types";

/** L'état que DSM donne à un disque qui n'est dans aucun groupe de stockage. */
const unused = (disk: Disk) => disk.status === "not_use";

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
  // Mis de côté : ni vert ni rouge, on l'a choisi. Un disque que DSM dit en panne reste rouge.
  if (disk.healthy && disk.wear?.aside)
    return {
      tone: "off",
      label:
        disk.wear.aside.kind === "later"
          ? tr(lang, { en: "Later", fr: "Plus tard" })
          : tr(lang, { en: "Ignored", fr: "Ignoré" }),
    };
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
  // Dans aucun groupe de stockage : il ne stocke rien, il n'est pas malade.
  if (disk.healthy && unused(disk))
    return {
      tone: "off",
      label: tr(lang, { en: "Unused", fr: "Inutilisé" }),
    };
  return disk.healthy
    ? { tone: "ok", label: tr(lang, { en: "Healthy", fr: "Sain" }) }
    : {
        tone: "crit",
        label: tr(lang, { en: "In bad health", fr: "En mauvais état" }),
      };
}

/** Les disques en une phrase : « 4 disques sains », « 8 disques, 1 à surveiller ». */
export function diskSentence(nas: Nas, lang: Locale): string {
  const n = nas.disks.length;
  if (!n) return "";
  const tones = nas.disks.map((d) => diskVerdict(d, lang).tone);
  // Le mot de la ligne : un disque qui faiblit n'est pas encore « en mauvais état ».
  const weak = nas.disks.filter((d) => d.wear?.status === "failed").length;
  const bad = tones.filter((t) => t === "crit").length - weak;
  const watch = tones.filter((t) => t === "warn").length;
  const idle = nas.disks.filter(
    (d, i) => tones[i] === "off" && unused(d) && !d.wear?.aside,
  ).length;
  const parked = tones.filter((t) => t === "off").length - idle;
  const all = plural(n, "disque", "disques", lang, "disk", "disks");
  // Un NAS muet : on dit ce qu'il a, pas comment ça va.
  if (nas.agent.kind !== "ok") return all;
  if (!bad && !weak && !watch && !parked && !idle)
    return tr(lang, {
      en: `${n} healthy ${n === 1 ? "disk" : "disks"}`,
      fr: `${all} ${n > 1 ? "sains" : "sain"}`,
    });
  return [
    all,
    bad
      ? tr(lang, {
          en: `${bad} in bad health`,
          fr: `${bad} en mauvais état`,
        })
      : null,
    weak
      ? tr(lang, {
          en: `${weak} weakening`,
          fr: `${weak} ${weak > 1 ? "faiblissent" : "faiblit"}`,
        })
      : null,
    watch
      ? tr(lang, { en: `${watch} to watch`, fr: `${watch} à surveiller` })
      : null,
    idle
      ? tr(lang, {
          en: `${idle} unused`,
          fr: `${idle} inutilisé${idle > 1 ? "s" : ""}`,
        })
      : null,
    parked
      ? tr(lang, {
          en: `${parked} set aside`,
          fr: `${parked} mis de côté`,
        })
      : null,
  ]
    .filter(Boolean)
    .join(", ");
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
        en: `${w.ssdLife}% life left`,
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
