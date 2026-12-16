import { type Locale, tr } from "@/i18n";
import { type OrderRow, reasonText, warningCode } from "@/lib/agents/orders";
import { Card, CardHeader } from "../ui/card";
import { OrderButton } from "./order-button";

// Les ordres signés de ce NAS et leur issue, rendue par le NAS lui-même dans ses dépôts
// (conception 2026-12-11-ecritures-ordre-signe, section 7). Un avertissement de DSM se lève en
// signant de nouveau, l'avertissement accepté.

const ACTS: Record<string, { en: string; fr: string }> = {
  "dsm.update": { en: "Update DSM", fr: "Mettre à jour DSM" },
  "packages.update": { en: "Update packages", fr: "Mettre à jour les paquets" },
  "access.close": { en: "Close access", fr: "Fermer un accès" },
};

const STATES: Record<string, { en: string; fr: string; tone: string }> = {
  queued: {
    en: "Waiting for the NAS",
    fr: "En attente du NAS",
    tone: "text-fg-2",
  },
  sent: { en: "Received by the NAS", fr: "Reçu par le NAS", tone: "text-fg-2" },
  running: { en: "Running", fr: "En cours", tone: "text-fg-2" },
  done: { en: "Done", fr: "Fait", tone: "text-ok-text" },
  refused: { en: "Refused", fr: "Refusé", tone: "text-warn-text" },
  failed: { en: "Failed", fr: "Échoué", tone: "text-crit-text" },
  expired: { en: "No answer", fr: "Sans réponse", tone: "text-warn-text" },
};

export function OrderOutcomes({
  nas,
  rows,
  lang,
  tz,
}: {
  nas: string;
  rows: OrderRow[];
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
        meta={t(
          "Each one checked by the NAS itself, and written to DSM's Log Center.",
          "Chacun vérifié par le NAS lui-même, et écrit au Journal de DSM.",
        )}
      />
      {rows.slice(0, 5).map((r) => {
        const state = STATES[r.state] ?? STATES.queued;
        const said =
          r.detail &&
          (r.state === "refused" ||
            r.state === "failed" ||
            r.state === "expired")
            ? reasonText(r.state === "expired" ? "expired" : r.detail, lang)
            : r.detail;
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
              <span className={`text-[13px] ${state.tone}`}>
                {state[lang]}
                {r.code !== null ? ` (DSM ${r.code})` : ""}
              </span>
            </span>
            <span className="meta">
              {when(r.at)}
              {said ? ` · ${said}` : ""}
            </span>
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
