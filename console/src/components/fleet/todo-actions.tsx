import Link from "next/link";
import type { ReactNode } from "react";
import { OrderButton } from "@/components/nas/order-button";
import type { Locale } from "@/i18n";
import { type ActionsReadiness, nasRights } from "@/lib/agents/actions-ready";
import type { Issue } from "@/lib/fleet/issues";
import { todoButton } from "@/lib/fleet/todo";
import { issueKey } from "./issue-list";
import { TodoGestures } from "./todo-gestures";

/** Ce que porte chaque ligne de « À faire » (2026-12-21) : le bouton qui la règle (l'ordre signé,
 * ou le lien vers ce qui manque ; seulement pour un NAS réel, relié à ce hub), puis « Plus tard »
 * et « Ignorer » pour tout point lu d'un contrôle. */
export function todoActions(
  issues: Issue[],
  ready: ActionsReadiness | null,
  lang: Locale,
): Record<string, ReactNode> {
  const out: Record<string, ReactNode> = {};
  for (const issue of issues) {
    if (!issue.checkId) continue;
    const linked =
      ready && issue.nas.live && ready.nas.some((n) => n.id === issue.nas.id);
    const button =
      ready && linked
        ? todoButton(issue.checkId, nasRights(ready, issue.nas.id), issue.nas)
        : null;
    out[issueKey(issue)] = (
      <span className="flex flex-wrap items-center gap-2">
        {button?.kind === "order" ? (
          <OrderButton
            act={button.act.act}
            service={button.act.service}
            nas={[issue.nas.id]}
            allowed
            label={button.act.label}
          />
        ) : button ? (
          <Link href={button.href} className="btn">
            {button.label[lang]}
          </Link>
        ) : null}
        <TodoGestures
          nasId={issue.nas.id}
          nasName={issue.nas.name}
          checkId={issue.checkId}
        />
      </span>
    );
  }
  return out;
}
