// Le constat d'un contrôle, dit pour décider (revue du 2026-12-21) : la première phrase que le hub
// écrit nomme le problème (« Pare-feu coupé ») et sert de titre ; le nom du contrôle passe en
// dessous. La console ne réécrit rien : elle coupe à la première phrase.

import { type Locale, tr } from "@/i18n";
import { plural } from "@/lib/format";
import type { Issue } from "./issues";
import type { CategoryId } from "./types";

/** Un point suivi d'une espace et d'une majuscule, d'un chiffre ou d'un guillemet : la fin d'une
 * phrase. « DSM 7.4.2 » et « 1.6 TB » n'en ont pas. */
const SENTENCE_END = /\.\s+(?=[\p{Lu}\d«“])/u;

export function headline(
  observed: string,
  fallback: string,
): { title: string; rest: string } {
  const text = observed.trim();
  if (!text) return { title: fallback, rest: "" };
  const end = text.search(SENTENCE_END);
  const first = end < 0 ? text : text.slice(0, end);
  const rest = end < 0 ? "" : text.slice(end + 1).trim();
  return { title: first.replace(/\.$/, ""), rest };
}

/** Les étapes d'un conseil numéroté (« 1. … 2. … ») ; rien quand il tient en une phrase. */
export function adviceSteps(advice: string): string[] | null {
  if (!/^1\. /.test(advice)) return null;
  const steps: string[] = [];
  let rest = advice;
  for (let n = 1; rest; n += 1) {
    const next = rest.indexOf(` ${n + 1}. `);
    const step = next < 0 ? rest : rest.slice(0, next);
    steps.push(step.slice(`${n}. `.length).trim());
    rest = next < 0 ? "" : rest.slice(next + 1);
  }
  return steps.length > 1 ? steps : null;
}

/** Par quoi commencer, selon ce que le premier point en échec touche. */
const START: Record<CategoryId, { en: string; fr: string }> = {
  system: { en: "the system", fr: "le système" },
  updates: { en: "the updates", fr: "les mises à jour" },
  accounts: { en: "the accounts", fr: "les comptes" },
  access: { en: "the access settings", fr: "les accès" },
  certificates: { en: "the certificates", fr: "les certificats" },
  backup: { en: "the backups", fr: "les sauvegardes" },
  storage: { en: "the storage", fr: "le stockage" },
  containers: { en: "the containers", fr: "les conteneurs" },
  ups: { en: "the UPS", fr: "l'onduleur" },
  security_advisor: { en: "Security Advisor", fr: "Security Advisor" },
  shares: { en: "the shared folders", fr: "les dossiers partagés" },
};

/** « 18 points sur 3 NAS. Commencez par les sauvegardes. » : combien, puis par où. */
export function todoSentence(issues: Issue[], lang: Locale): string {
  if (!issues.length)
    return tr(lang, {
      en: "Nothing to do. Every check read is fine and every NAS answers.",
      fr: "Rien à faire. Tous les contrôles lus sont bons et chaque NAS répond.",
    });
  const nas = new Set(issues.map((i) => i.nas.id)).size;
  const count = tr(lang, {
    en: `${plural(issues.length, "item", "items", lang)} on ${nas} NAS.`,
    fr: `${plural(issues.length, "point", "points", lang)} sur ${nas} NAS.`,
  });
  const first = issues[0];
  const check = first.nas.checks.find((c) => c.id === first.checkId);
  if (first.level === "warning")
    return `${count} ${tr(lang, { en: "Nothing urgent.", fr: "Rien d'urgent." })}`;
  if (!check)
    return `${count} ${tr(lang, {
      en: `Start with ${first.nas.name}, which no longer answers.`,
      fr: `Commencez par ${first.nas.name}, qui ne répond plus.`,
    })}`;
  const what = START[check.category];
  return `${count} ${tr(lang, {
    en: `Start with ${what.en}.`,
    fr: `Commencez par ${what.fr}.`,
  })}`;
}
