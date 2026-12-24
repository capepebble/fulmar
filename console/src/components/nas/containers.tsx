"use client";

import Link from "next/link";
import { Fragment, useState } from "react";
import { type Locale, tr } from "@/i18n";
import { bytes, since } from "@/lib/agents/time";
import type { TodoButton } from "@/lib/fleet/todo";
import type { AgentContainer, Check } from "@/lib/fleet/types";
import { formatPct } from "@/lib/format";
import { ToneBadge } from "../ui/badge";
import { Card, CardHeader } from "../ui/card";
import { DataTable } from "../ui/table";
import type { Tone } from "../ui/tone";
import { OrderButton } from "./order-button";

// Les conteneurs lus par l'agent dans Container Manager (2026-11-26). Le ton d'un conteneur
// en difficulté vient du contrôle « Conteneurs » de l'agent, qui le nomme ; sinon, l'état
// seul, sans verdict : en marche, arrêté, en pause. Chacun se redémarre sur sa ligne, par un ordre
// signé (conception 2026-12-23-pour-la-0.7.0, section 6) ; un conteneur arrêté se démarre ainsi.

function stateOf(
  c: AgentContainer,
  check: Check | undefined,
  lang: Locale,
): { tone: Tone; label: string } {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const item = check?.items.find(
    (i) => i.startsWith(`${c.name} :`) || i.startsWith(`${c.name}:`),
  );
  if (item && (check?.status === "failed" || check?.status === "warning")) {
    const why = item.slice(item.indexOf(":") + 1).trim();
    return {
      tone: check.status === "failed" ? "crit" : "warn",
      label: why.charAt(0).toUpperCase() + why.slice(1),
    };
  }
  if (c.state === "running")
    return {
      tone: "ok",
      label:
        c.health === "healthy"
          ? t("Running, healthy", "En marche, en bonne santé")
          : t("Running", "En marche"),
    };
  if (c.state === "paused")
    return { tone: "off", label: t("Paused", "En pause") };
  return { tone: "off", label: t("Stopped", "Arrêté") };
}

/** Les autres conteneurs du même projet, que ce geste ne touche pas. */
function neighbours(
  c: AgentContainer,
  all: AgentContainer[],
  lang: Locale,
): string | undefined {
  const others = c.project
    ? all.filter((x) => x.project === c.project && x.name !== c.name)
    : [];
  if (!others.length) return undefined;
  const names = others.map((x) => x.name).join(", ");
  return tr(lang, {
    en: `The rest of the ${c.project} project does not restart: ${names}.`,
    fr: `Le reste du projet ${c.project} ne redémarre pas : ${names}.`,
  });
}

export function ContainersCard({
  lang,
  nasId,
  containers,
  checks,
  now,
  restart = null,
}: {
  lang: Locale;
  nasId: string;
  containers: AgentContainer[];
  checks: Check[];
  now: Date;
  /** L'ordre, ou le lien vers ce qui manque ; `null` : NAS fictif, ou lu sans ce hub. */
  restart?: TodoButton;
}) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const [chosen, setChosen] = useState<string | null>(null);
  const check = checks.find((c) => c.id === "containers.state");
  const running = containers.filter((c) => c.state === "running").length;
  const orders = restart?.kind === "order";
  const label = (c: AgentContainer) =>
    c.state === "running" || c.state === "restarting"
      ? { en: "Restart", fr: "Redémarrer" }
      : { en: "Start", fr: "Démarrer" };
  return (
    <Card labelledBy="conteneurs">
      <CardHeader
        id="conteneurs"
        title={t("Containers", "Conteneurs")}
        meta={t(
          `${running} of ${containers.length} running`,
          `${running} en marche sur ${containers.length}`,
        )}
      />
      <DataTable
        label={t("Containers", "Conteneurs")}
        columns={[
          { label: t("Container", "Conteneur"), kind: "name" },
          { label: t("State", "État"), kind: "state" },
          { label: t("Processor", "Processeur") },
          { label: t("Memory", "Mémoire") },
          { label: t("Started", "Démarré") },
          ...(orders
            ? [{ label: t("Action", "Action"), kind: "action" as const }]
            : []),
        ]}
        rows={containers.map((c) => {
          const state = stateOf(c, check, lang);
          const open = orders && chosen === c.name;
          return {
            key: c.name,
            cells: [
              <Fragment key="n">
                <span className="block">{c.name}</span>
                {c.image ? <span className="meta">{c.image}</span> : null}
              </Fragment>,
              <ToneBadge key="s" tone={state.tone}>
                {state.label}
              </ToneBadge>,
              formatPct(c.cpu, lang, 1),
              c.memoryBytes != null ? bytes(c.memoryBytes, lang) : null,
              c.state === "running" && c.startedAt
                ? since(c.startedAt, now, lang)
                : null,
              !orders ? null : c.own ? (
                <span key="a" className="meta">
                  {t("Fulmar itself", "Fulmar lui-même")}
                </span>
              ) : c.state === "paused" ? null : (
                <button
                  key="a"
                  type="button"
                  className="btn"
                  aria-expanded={open}
                  aria-label={`${label(c)[lang]} ${c.name}`}
                  onClick={() => setChosen(open ? null : c.name)}
                >
                  {label(c)[lang]}
                </button>
              ),
            ],
            detail: open ? (
              <OrderButton
                key={c.name}
                act="containers.restart"
                container={c.name}
                nas={[nasId]}
                note={neighbours(c, containers, lang)}
                allowed
                auto
                label={label(c)}
                onCancel={() => setChosen(null)}
              />
            ) : undefined,
          };
        })}
      />
      {restart?.kind === "link" ? (
        <div className="flex flex-wrap items-center justify-between gap-3 border-border border-t px-[18px] py-3">
          <span className="meta">
            {t(
              "Restarting a container from here takes one signature.",
              "Redémarrer un conteneur d'ici demande une signature.",
            )}
          </span>
          <Link href={restart.href} className="btn">
            {restart.label[lang]}
          </Link>
        </div>
      ) : null}
    </Card>
  );
}
