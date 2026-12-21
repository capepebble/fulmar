"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { type Texts, tr } from "@/i18n";
import { useLocale } from "@/i18n/client";
import type { Tier } from "@/lib/agents/actions-ready";
import { TIER_LABEL } from "@/lib/agents/rights-words";

// L'abonnement du hub, toujours en vue (retour d'essai du 2026-12-17 : « il faut que ce soit écrit hyper
// clairement si on est en version gratuite et proposé de manière claire de switcher en version
// Pro ») : au bas de la barre latérale, et d'un mot dans la barre du téléphone. Tout mène à
// Réglages › Actions, où se fait le reste.

export interface PlanSummary {
  tier: Tier;
  /** Ce que cela veut dire pour les NAS, en une ligne. */
  line: Texts;
}

const HREF = "/settings/actions";

export function PlanCard({ plan }: { plan: PlanSummary }) {
  const lang = useLocale();
  const free = plan.tier === "free";
  return (
    <Link
      href={HREF}
      className="plan-card"
      data-tier={plan.tier}
      aria-label={tr(lang, {
        en: `Plan: ${TIER_LABEL[plan.tier].en}. ${plan.line.en}`,
        fr: `Abonnement : ${TIER_LABEL[plan.tier].fr}. ${plan.line.fr}`,
      })}
    >
      <span className="flex items-center justify-between gap-2">
        <span className="plan-tier">{TIER_LABEL[plan.tier][lang]}</span>
        <ChevronRight className="icon text-fg-3" aria-hidden="true" />
      </span>
      <span className="text-[12.5px] text-fg-2 leading-[1.35]">
        {plan.line[lang]}
      </span>
      {free ? (
        <span className="font-medium text-[12.5px] text-accent">
          {tr(lang, {
            en: "Switch to Perso or Pro",
            fr: "Passer à Perso ou Pro",
          })}
        </span>
      ) : null}
    </Link>
  );
}

export function PlanChip({ plan }: { plan: PlanSummary }) {
  const lang = useLocale();
  return (
    <Link
      href={HREF}
      className="plan-chip"
      data-tier={plan.tier}
      aria-label={tr(lang, {
        en: `Plan: ${TIER_LABEL[plan.tier].en}. ${plan.line.en}`,
        fr: `Abonnement : ${TIER_LABEL[plan.tier].fr}. ${plan.line.fr}`,
      })}
    >
      {TIER_LABEL[plan.tier][lang]}
    </Link>
  );
}
