"use client";

import { Languages } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { alertLanguageAction } from "@/app/actions";
import { Row } from "@/components/ui/settings";
import type { Locale } from "@/i18n";
import { useLocale } from "@/i18n/client";
import { languageGap } from "@/lib/agents/alerts";

/** « Vos alertes et vos téléphones parlent anglais » : une ligne et son geste, là où l'on règle
 * la langue de la console et là où l'on appaire un téléphone. Rien quand les deux s'accordent. */
export function LanguageGap({ hub, phones }: { hub: Locale; phones: number }) {
  const lang = useLocale();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const gap = languageGap(hub, lang, phones);
  if (!gap) return null;
  return (
    <Row icon={Languages} title={gap.title} detail={error ?? gap.detail}>
      <button
        type="button"
        className="btn"
        disabled={busy}
        onClick={() =>
          start(async () => {
            const r = await alertLanguageAction(lang, lang);
            setError(r.ok ? null : r.reason);
            router.refresh();
          })
        }
      >
        {gap.action}
      </button>
    </Row>
  );
}
