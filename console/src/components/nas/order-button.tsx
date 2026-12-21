"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { prepareOrderAction, submitOrderAction } from "@/app/actions";
import { tr } from "@/i18n";
import { useLocale } from "@/i18n/client";
import type { OrderAct, Prepared } from "@/lib/agents/orders";
import { reasonText } from "@/lib/agents/orders";
import { NO_SIGNATURE } from "@/lib/auth/passkey-words";
import { passkeyGesture, passkeysPossible } from "@/lib/auth/webauthn-browser";

// Un ordre signé depuis un point (conception 2026-12-11-ecritures-ordre-signe, section 9) : le hub
// le rédige, la page montre ce qui va se passer, la clé d'accès signe (Touch ID, Face ID ou clé de
// sécurité), le hub puis le NAS le vérifient. Le NAS l'exécute à son dépôt suivant.

type Phase =
  | { kind: "idle" }
  | { kind: "plan"; prepared: Prepared; keys: string[] }
  | {
      kind: "sent";
      queued: number;
      refused: { nas: string; reason: string }[];
    };

export function OrderButton({
  act,
  nas,
  names = {},
  service,
  ack,
  allowed,
  label,
}: {
  act: OrderAct;
  /** Un ou plusieurs NAS : un ordre pour plusieurs NAS se signe d'un seul geste. */
  nas: string[];
  /** Les noms des NAS, pour dire le plan d'un ordre groupé. */
  names?: Record<string, string>;
  service?: "ssh" | "telnet";
  ack?: string[];
  /** Le texte collé sur ce NAS permet-il cette action ? */
  allowed: boolean;
  label: { en: string; fr: string };
}) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();

  if (!allowed)
    return (
      <span className="flex flex-col items-start gap-1">
        <button type="button" className="btn" disabled>
          {label[lang]}
        </button>
        <span className="meta">
          {t(
            "This NAS's text does not allow this action. ",
            "Le texte de ce NAS ne permet pas cette action. ",
          )}
          <Link
            href={`/nas/${nas[0]}/settings#remplacer`}
            className="text-[var(--accent)]"
          >
            {t("Allow it", "L'autoriser")}
          </Link>
        </span>
      </span>
    );

  function prepare() {
    setError(null);
    start(async () => {
      const result = await prepareOrderAction(act, nas, { service, ack });
      if (!result.ok) return setError(result.error[lang]);
      if (!result.prepared.order)
        return setError(
          result.prepared.refused
            .map((r) => reasonText(r.reason, lang))
            .join(" ; "),
        );
      setPhase({ kind: "plan", prepared: result.prepared, keys: result.keys });
    });
  }

  function sign(p: Extract<Phase, { kind: "plan" }>) {
    setError(null);
    start(async () => {
      if (!passkeysPossible())
        return setError(
          t(
            "This browser cannot use a passkey here.",
            "Ce navigateur ne peut pas se servir d'une clé d'accès ici.",
          ),
        );
      const assertion = await passkeyGesture({
        challenge: p.prepared.challenge ?? "",
        rpId: window.location.hostname,
        keys: p.keys,
      });
      if (!assertion) return setError(NO_SIGNATURE[lang]);
      const result = await submitOrderAction(p.prepared.order ?? "", assertion);
      if (!result.ok) return setError(result.error[lang]);
      setPhase({
        kind: "sent",
        queued: result.submitted.queued.length,
        refused: result.submitted.refused,
      });
    });
  }

  return (
    <span className="flex flex-col items-start gap-2">
      {phase.kind === "idle" ? (
        <button type="button" className="btn" disabled={busy} onClick={prepare}>
          {busy ? t("Preparing…", "Préparation…") : label[lang]}
        </button>
      ) : null}
      {phase.kind === "plan" ? (
        <span className="flex flex-col items-start gap-2 rounded-[10px] bg-surface-2 p-3">
          <span className="text-[13.5px]">
            {planText(act, phase.prepared, names, lang)}
          </span>
          {phase.prepared.refused.length ? (
            <span className="meta">
              {t("Left out: ", "Laissés de côté : ")}
              {phase.prepared.refused
                .map(
                  (r) =>
                    `${names[r.nas] ?? r.nas} (${reasonText(r.reason, lang)})`,
                )
                .join(" ; ")}
            </span>
          ) : null}
          {ack?.length ? (
            <span className="meta">
              {t(
                `You accept DSM's warning (${ack.join(", ")}) by signing.`,
                `Vous acceptez l'avertissement de DSM (${ack.join(", ")}) en signant.`,
              )}
            </span>
          ) : null}
          <span className="flex gap-2">
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => sign(phase)}
            >
              {busy
                ? t("Signing…", "Signature…")
                : t("Sign with Touch ID", "Signer avec Touch ID")}
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => setPhase({ kind: "idle" })}
            >
              {t("Cancel", "Annuler")}
            </button>
          </span>
        </span>
      ) : null}
      {phase.kind === "sent" ? (
        <span role="status" className="text-[13.5px]">
          {phase.queued
            ? t(
                "Sent. The NAS checks it and runs it within 30 seconds; the outcome shows in its To do tab. The line clears at the next full reading: a minute after the action from Fulmar 0.4.3 on, ten minutes before.",
                "Envoyé. Le NAS le vérifie et l'exécute dans les 30 secondes ; l'issue s'affiche dans son onglet À faire. La ligne s'efface au relevé complet suivant : une minute après l'action à partir de Fulmar 0.4.3, dix minutes avant.",
              )
            : phase.refused.map((r) => reasonText(r.reason, lang)).join(" ; ")}
        </span>
      ) : null}
      {error ? (
        <span role="alert" className="text-[13px] text-crit-text">
          {error}
        </span>
      ) : null}
    </span>
  );
}

function planText(
  act: OrderAct,
  p: Prepared,
  names: Record<string, string>,
  lang: "en" | "fr",
): string {
  const one = (args: unknown): string => {
    if (act === "dsm.update")
      return lang === "fr"
        ? `DSM passera à la version ${String(args)}`
        : `DSM will move to version ${String(args)}`;
    if (act === "packages.update")
      return Array.isArray(args)
        ? args
            .map((a) => (Array.isArray(a) ? `${a[0]} ${a[1]}` : String(a)))
            .join(", ")
        : String(args);
    const name = args === "telnet" ? "Telnet" : "SSH";
    return lang === "fr" ? `${name} sera fermé` : `${name} will be closed`;
  };
  const lines =
    p.plan.length === 1
      ? one(p.plan[0].args)
      : p.plan
          .map((x) => `${names[x.nas] ?? x.nas} : ${one(x.args)}`)
          .join(" ; ");
  const after =
    act === "dsm.update"
      ? lang === "fr"
        ? " Chaque NAS redémarre : ses services s'arrêtent quelques minutes."
        : " Each NAS restarts: its services stop for a few minutes."
      : act === "packages.update"
        ? lang === "fr"
          ? " Chaque paquet s'arrête le temps de sa mise à jour."
          : " Each package stops while it updates."
        : lang === "fr"
          ? " Rien d'autre ne change ; le rouvrir se fait dans DSM."
          : " Nothing else changes; reopening it is done in DSM.";
  const lead =
    act === "packages.update"
      ? lang === "fr"
        ? "Mise à jour vers les versions exactes : "
        : "Update to the exact versions: "
      : "";
  return `${lead}${lines}.${after}`;
}
