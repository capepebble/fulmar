import { KeyRound, Smartphone } from "lucide-react";
import Link from "next/link";
import { type Locale, tr } from "@/i18n";
import {
  type AccessOk,
  type AccessView,
  type JournalLine,
  rightsWords,
  scopeWords,
  tokenName,
} from "@/lib/agents/access";
import type { DepositState } from "@/lib/agents/releveur";
import { depositAddress } from "@/lib/agents/releveur";
import { date, formatDateTime } from "@/lib/agents/time";
import { authStore } from "@/lib/auth";
import { writerKeys } from "@/lib/auth/writer-keys";
import { plural } from "@/lib/format";
import { nasHref } from "../shell/nav";
import { ToneBadge } from "../ui/badge";
import { Card, CardHeader } from "../ui/card";
import {
  ReleveurConnections,
  ReleveurCut,
  ReleveurLead,
  ReleveurState,
  ReleveurTools,
} from "./releveur-access";
import { RemoveNas } from "./remove-nas";
import { ReplaceText } from "./replace-text";

// Onglet Accès (conception 2026-11-26-carte-sur-table) : comment Fulmar lit ce NAS (la tâche
// « Fulmar » de son DSM, bloc 1 du 2026-12-08), ce qu'il lit, qui y accède, vers où il se
// connecte, comment le couper depuis DSM, son journal ; puis le geste pour le retirer du parc.

function WhatItDoes({ view, lang }: { view: AccessOk; lang: Locale }) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  return (
    <Card labelledBy="ce-que-fulmar-fait">
      <CardHeader
        id="ce-que-fulmar-fait"
        title={t("What Fulmar does here", "Ce que Fulmar fait ici")}
        meta={view.agentVersion ? `agent ${view.agentVersion}` : undefined}
      />
      <div className="px-[18px] pt-3 pb-1">
        <h3 className="meta m-0 font-medium uppercase tracking-[0.04em]">
          {t("Reads", "Lit")}
        </h3>
      </div>
      {view.reads.map((r) => (
        <div key={r.scope} className="row justify-between py-2.5">
          <span className="first-letter:uppercase">
            {scopeWords(r.scope, lang)}
          </span>
          <span className="meta tabular-nums">
            {lang === "en"
              ? plural(r.count, "read", "reads", lang)
              : plural(r.count, "lecture", "lectures", lang)}
          </span>
        </div>
      ))}
      <div className="px-[18px] pt-4 pb-1">
        <h3 className="meta m-0 font-medium uppercase tracking-[0.04em]">
          {t("May change", "Peut modifier")}
        </h3>
      </div>
      <div className="row flex-col items-start gap-0.5 py-2.5">
        <span>{t("Nothing in DSM", "Rien dans DSM")}</span>
        <span className="meta">
          {t(
            "The task only reads, and runs nothing the hub sends back.",
            "La tâche ne fait que lire, et n'exécute rien de ce que le hub lui répond.",
          )}
        </span>
      </div>
      <p className="meta m-0 px-[18px] pt-2 pb-4">
        {t(
          "Nothing else: each read is a fixed call written in the pasted text, the same on every NAS of this version.",
          "Rien d'autre : chaque lecture est un appel fixe écrit dans le texte collé, le même sur tous les NAS de cette version.",
        )}
      </p>
    </Card>
  );
}

function Who({
  view,
  lang,
  nasId,
  now,
  tz,
}: {
  view: AccessOk;
  lang: Locale;
  nasId: string;
  now: Date;
  tz: string;
}) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const count = view.tokens.length + view.tokensOthers;
  return (
    <Card labelledBy="qui-y-accede">
      <CardHeader
        id="qui-y-accede"
        title={t("Who reaches it", "Qui y accède")}
        meta={
          lang === "en"
            ? plural(count, "active token", "active tokens", lang)
            : plural(count, "jeton actif", "jetons actifs", lang)
        }
      />
      {view.tokens.map((tk) => (
        <div key={tk.id} className="row items-start justify-between">
          <div className="flex min-w-0 items-start gap-3">
            <KeyRound
              className="icon mt-0.5 shrink-0 text-fg-3"
              aria-hidden="true"
            />
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="font-medium">{tokenName(tk.label, lang)}</span>
              <span className="meta">{rightsWords(tk.scopes, lang)}</span>
              <span className="meta">
                {tk.lastUsedAt
                  ? t(
                      `last used ${formatDateTime(tk.lastUsedAt, now, tz, lang)}`,
                      `dernier usage ${formatDateTime(tk.lastUsedAt, now, tz, lang)}`,
                    )
                  : t("never used", "jamais utilisé")}{" "}
                ·{" "}
                {t(
                  `expires ${date(tk.expiresAt, lang)}`,
                  `expire le ${date(tk.expiresAt, lang)}`,
                )}{" "}
                ·{" "}
                {tk.networks.length
                  ? t(
                      `from ${tk.networks.join(", ")}`,
                      `depuis ${tk.networks.join(", ")}`,
                    )
                  : t("from any address", "depuis toute adresse")}
              </span>
            </div>
          </div>
        </div>
      ))}
      {view.tokensOthers > 0 ? (
        <p className="meta m-0 px-[18px] py-3">
          {lang === "en"
            ? `And ${plural(view.tokensOthers, "other token", "other tokens", lang)}, listed only to the project console.`
            : `Et ${plural(view.tokensOthers, "autre jeton", "autres jetons", lang)}, montrés à la seule console du projet.`}
        </p>
      ) : null}
      {view.phones !== null ? (
        <Link href={nasHref(nasId, "phones")} className="row">
          <Smartphone className="icon shrink-0 text-fg-3" aria-hidden="true" />
          <span className="flex-1">
            {view.phones === 0
              ? t("No paired phone", "Aucun téléphone appairé")
              : lang === "en"
                ? `${plural(view.phones, "paired phone", "paired phones", lang)}, reading only`
                : `${plural(view.phones, "téléphone appairé", "téléphones appairés", lang)}, en lecture seule`}
          </span>
          <span className="chev" aria-hidden="true">
            ›
          </span>
        </Link>
      ) : null}
    </Card>
  );
}

function channelWords(line: JournalLine, lang: Locale): string {
  const words: Record<JournalLine["channel"], { en: string; fr: string }> = {
    rest: { en: "API", fr: "API" },
    mcp: { en: "MCP", fr: "MCP" },
    cli: { en: "command line", fr: "ligne de commande" },
    internal: { en: "agent", fr: "agent" },
    phone: { en: "phone", fr: "téléphone" },
  };
  return tr(lang, words[line.channel]);
}

function Journal({
  view,
  lang,
  now,
  tz,
}: {
  view: AccessOk;
  lang: Locale;
  now: Date;
  tz: string;
}) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  return (
    <Card labelledBy="journal">
      <CardHeader
        id="journal"
        title={t("Journal", "Journal")}
        meta={
          view.journalAll
            ? t("latest calls", "derniers appels")
            : t("this token’s calls only", "les appels de ce jeton seulement")
        }
        action={
          view.journalOk ? (
            <ToneBadge tone="ok">
              {t("Chain intact", "Chaîne intacte")}
            </ToneBadge>
          ) : (
            <ToneBadge tone="crit">
              {t("Chain broken", "Chaîne rompue")}
            </ToneBadge>
          )
        }
      />
      {view.journal.length === 0 ? (
        <p className="m-0 px-[18px] py-4 text-fg-2">
          {t("No call yet.", "Aucun appel pour l'instant.")}
        </p>
      ) : (
        view.journal.map((line, i) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: deux lignes peuvent tomber à la même seconde ; l'ordre du journal, jamais réordonné, départage.
            key={`${line.ts}-${i}`}
            className="row justify-between py-2.5"
          >
            <div className="flex min-w-0 flex-col">
              <span className="truncate font-mono text-[13px]">
                {line.op ?? "–"}
              </span>
              <span className="meta">
                {channelWords(line, lang)}
                {line.token ? ` · ${tokenName(line.token, lang)}` : ""}
              </span>
            </div>
            <span className="flex shrink-0 items-center gap-2">
              {line.outcome === "ok" ? null : (
                <ToneBadge tone={line.outcome === "denied" ? "warn" : "crit"}>
                  {line.outcome === "denied"
                    ? t("refused", "refusé")
                    : t("failed", "échec")}
                </ToneBadge>
              )}
              <span className="meta tabular-nums">
                {formatDateTime(line.ts, now, tz, lang)}
              </span>
            </span>
          </div>
        ))
      )}
    </Card>
  );
}

export function AccessSection({
  view,
  lang,
  nasId,
  nasName,
  member,
  deposit,
  host,
  now,
  tz,
  licensed = false,
}: {
  view: AccessView;
  lang: Locale;
  nasId: string;
  nasName: string;
  /** Un NAS du parc du hub : il se retire du parc depuis ici. */
  member: boolean;
  /** Où en sont les dépôts de sa tâche, lus au hub ; `null` : pas lus. */
  deposit: DepositState | null;
  /** L'hôte par lequel on lit la console, pour les adresses de l'API et du MCP. */
  host: string | null;
  /** Le hub a une licence des actions (Perso ou Pro). */
  licensed?: boolean;
  now: Date;
  tz: string;
}) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  if (view.kind !== "ok")
    return (
      <Card labelledBy="acces">
        <CardHeader id="acces" title={t("Access", "Accès")} />
        <p className="m-0 px-[18px] py-4 text-fg-2">{view.reason}</p>
      </Card>
    );
  return (
    <div className="flex flex-col gap-4">
      <ReleveurLead lang={lang} />
      {view.demo ? (
        <p className="meta m-0">
          {t(
            "Fictitious NAS: an example, without any gesture.",
            "NAS fictif : un exemple, sans geste.",
          )}
        </p>
      ) : null}
      <div className="grid items-start gap-4 md:grid-cols-[repeat(auto-fit,minmax(340px,1fr))]">
        <ReleveurState state={deposit} lang={lang} now={now} tz={tz} />
        <ReleveurConnections view={view} lang={lang} />
      </div>
      <WhatItDoes view={view} lang={lang} />
      <Who view={view} lang={lang} nasId={nasId} now={now} tz={tz} />
      {view.link === "releveur" || view.demo ? (
        <ReleveurTools nasId={nasId} host={host} lang={lang} />
      ) : null}
      <div className="grid items-start gap-4 md:grid-cols-[repeat(auto-fit,minmax(340px,1fr))]">
        <ReleveurCut lang={lang} />
        {member && !view.demo ? (
          <ReplaceText
            nasId={nasId}
            name={nasName}
            deposit={depositAddress(
              process.env.NAS_CONSOLE_DEPOSIT_HOST?.trim() || host,
              Number(process.env.NAS_CONSOLE_DEPOSIT_PORT ?? 0),
            )}
            writers={writerKeys(authStore().passkeys()).length}
            licensed={licensed}
            relay={deposit?.relay === true}
            reason={
              deposit?.textCurrent === false
                ? "older"
                : deposit && deposit.lastAt === null && !deposit.refused
                  ? "silent"
                  : undefined
            }
          />
        ) : null}
        {member && !view.demo ? (
          <RemoveNas nasId={nasId} name={nasName} />
        ) : null}
      </div>
      <Journal view={view} lang={lang} now={now} tz={tz} />
    </div>
  );
}
