import Link from "next/link";
import { type Locale, tr } from "@/i18n";
import {
  ORDER_STATES,
  type OrderRow,
  outcomeText,
  settled,
  warningCode,
} from "@/lib/agents/orders";
import { culprit, orderText } from "@/lib/fleet/fulmar-log";
import type { Package } from "@/lib/fleet/types";
import { Card, CardHeader } from "../ui/card";
import { OrderButton } from "./order-button";

// Les ordres signés de ce NAS dont il reste quelque chose à dire, avec leur issue, rendue par le
// NAS lui-même dans ses dépôts (conception 2026-12-11-ecritures-ordre-signe, section 7). Un échec
// nomme ce qui a échoué et ce qu'on peut faire ; réglé, il se lit dans « Activité », avec tout ce
// que Fulmar a fait. Un avertissement de DSM se lève en signant de nouveau, l'avertissement accepté.

const ACTS: Record<string, { en: string; fr: string }> = {
  "dsm.update": { en: "Update DSM", fr: "Mettre à jour DSM" },
  "packages.update": { en: "Update packages", fr: "Mettre à jour les paquets" },
  "access.close": { en: "Close access", fr: "Fermer un accès" },
  "access.open": { en: "Open SSH", fr: "Ouvrir SSH" },
  "containers.restart": {
    en: "Restart a container",
    fr: "Redémarrer un conteneur",
  },
  "rights.change": { en: "Change rights", fr: "Changer les droits" },
};

export function OrderOutcomes({
  nas,
  rows,
  packages,
  lang,
  tz,
}: {
  nas: string;
  rows: OrderRow[];
  packages: readonly Package[];
  lang: Locale;
  tz: string;
}) {
  if (!rows.length) return null;
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const when = (at: string) =>
    new Intl.DateTimeFormat(lang === "fr" ? "fr-FR" : "en-GB", {
      dateStyle: "short",
      timeStyle: "short",
      timeZone: tz,
    }).format(new Date(at));
  return (
    <Card labelledBy="ordres">
      <CardHeader
        id="ordres"
        title={t("Signed orders", "Ordres signés")}
        meta={
          <Link
            href={`/nas/${nas}/activity`}
            className="text-[var(--accent-text)]"
          >
            {t(
              "All that Fulmar did on this NAS",
              "Tout ce que Fulmar a fait sur ce NAS",
            )}
          </Link>
        }
      />
      {rows.slice(0, 5).map((r) => {
        const state = ORDER_STATES[r.state] ?? ORDER_STATES.queued;
        const failed = culprit(r);
        const said = settled(r.state)
          ? r.act === "access.open" && r.state === "done"
            ? outcomeText(r, lang, tz)
            : orderText(r, packages, lang, tz)
          : null;
        const code = r.state === "refused" ? warningCode(r.detail) : null;
        return (
          <div
            key={r.id}
            className="flex flex-col gap-1 border-border border-t px-[18px] py-3 first-of-type:border-t-0"
          >
            <span className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="font-semibold">
                {(ACTS[r.act] ?? { en: r.act, fr: r.act })[lang]}
              </span>
              <span className={`text-small ${state.tone}`}>
                {state[lang]}
                {r.code !== null ? ` (DSM ${r.code})` : ""}
              </span>
            </span>
            {said ? <span className="text-small">{said}</span> : null}
            {failed ? (
              <span className="text-fg-2 text-small">
                {t(
                  "Try it from DSM’s Package Center, which often shows the reason. Your next order starts with the other packages.",
                  "Essayez-le depuis le Centre de paquets de DSM, qui en montre souvent la raison. Votre prochain ordre commence par les autres paquets.",
                )}
              </span>
            ) : null}
            <span className="meta">{when(r.updated ?? r.at)}</span>
            {code && (r.act === "dsm.update" || r.act === "packages.update") ? (
              <OrderButton
                act={r.act}
                nas={[nas]}
                ack={[code]}
                allowed
                label={{
                  en: "Sign again, accepting the warning",
                  fr: "Signer de nouveau, en acceptant l'avertissement",
                }}
              />
            ) : null}
          </div>
        );
      })}
    </Card>
  );
}
