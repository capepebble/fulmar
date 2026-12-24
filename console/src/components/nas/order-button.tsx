"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import {
  orderStateAction,
  prepareOrderAction,
  submitOrderAction,
} from "@/app/actions";
import { tr } from "@/i18n";
import { useLocale } from "@/i18n/client";
import {
  OPEN_FOR,
  type OpenMinutes,
  ORDER_STATES,
  type OrderAct,
  type OrderRow,
  type Prepared,
  reasonText,
  settled,
} from "@/lib/agents/orders";
import type { Right } from "@/lib/agents/releveur";
import { NO_SIGNATURE, NOT_HERE, signLabel } from "@/lib/auth/passkey-words";
import { passkeyGesture, passkeysPossible } from "@/lib/auth/webauthn-browser";
import { followedText, rightsPlanText } from "@/lib/fleet/fulmar-log";
import { useTextWatch } from "./text-watch";

// Un ordre signé depuis un point (conception 2026-12-11-ecritures-ordre-signe, section 9) : le hub
// le rédige, la page montre ce qui va se passer, la clé d'accès signe (Touch ID, Face ID ou clé de
// sécurité), le hub puis le NAS le vérifient. Le NAS l'exécute à son dépôt suivant, et le bouton
// suit l'ordre jusqu'à son issue (2026-12-22).

const FOLLOW_MS = 3_000;
// Une mise à jour de DSM dure plus longtemps : son issue se lit alors dans « À faire ».
const FOLLOW_AT_MOST_MS = 30 * 60_000;

type Phase =
  | { kind: "idle" }
  | { kind: "plan"; prepared: Prepared; keys: string[] }
  | {
      kind: "sent";
      id: string;
      queued: number;
      refused: { nas: string; reason: string }[];
    };

export function OrderButton({
  act,
  nas,
  names = {},
  service,
  minutes,
  container,
  rights,
  ack,
  note,
  allowed,
  label,
  primary = false,
  auto = false,
  onCancel,
  onSent,
}: {
  act: OrderAct;
  /** Un ou plusieurs NAS : un ordre pour plusieurs NAS se signe d'un seul geste. */
  nas: string[];
  /** Les noms des NAS, pour dire le plan d'un ordre groupé. */
  names?: Record<string, string>;
  service?: "ssh" | "telnet";
  /** Combien de temps SSH reste ouvert (`access.open`). */
  minutes?: OpenMinutes;
  /** Le conteneur à redémarrer (`containers.restart`). */
  container?: string;
  /** Tous les droits voulus, et ceux d'aujourd'hui, pour dire ce qui change (`rights.change`). */
  rights?: { wanted: Right[]; now: Right[]; waiting: Right[] };
  ack?: string[];
  /** Une phrase de plus au plan, avant de signer. */
  note?: string;
  /** Le texte collé sur ce NAS permet-il cette action ? */
  allowed: boolean;
  label: { en: string; fr: string };
  primary?: boolean;
  /** Le geste a déjà été demandé ailleurs (la ligne d'un tableau) : le plan se montre aussitôt. */
  auto?: boolean;
  onCancel?: () => void;
  onSent?: () => void;
}) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const asked = useRef(false);
  useEffect(() => {
    if (!auto || asked.current) return;
    asked.current = true;
    prepare();
  });

  if (!allowed)
    return (
      <span className="flex flex-col items-start gap-1">
        <button type="button" className="btn" disabled>
          {label[lang]}
        </button>
        <span className="meta">
          {t(
            "This NAS does not allow this action yet. ",
            "Ce NAS ne permet pas encore cette action. ",
          )}
          <Link href={`/nas/${nas[0]}/settings#droits`}>
            {t("Allow it", "La permettre")}
          </Link>
        </span>
      </span>
    );

  function prepare() {
    setError(null);
    start(async () => {
      const result = await prepareOrderAction(act, nas, {
        service,
        minutes,
        container,
        rights: rights?.wanted,
        ack,
      });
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
      if (!passkeysPossible()) return setError(NOT_HERE[lang]);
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
        id: result.submitted.id,
        queued: result.submitted.queued.length,
        refused: result.submitted.refused,
      });
      if (result.submitted.queued.length) onSent?.();
    });
  }

  return (
    <span className="flex flex-col items-start gap-2">
      {phase.kind === "idle" ? (
        <span className="flex gap-2">
          <button
            type="button"
            className={primary ? "btn btn-primary" : "btn"}
            disabled={busy}
            onClick={prepare}
          >
            {busy ? t("Preparing…", "Préparation…") : label[lang]}
          </button>
          {onCancel ? (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={onCancel}
            >
              {t("Cancel", "Annuler")}
            </button>
          ) : null}
        </span>
      ) : null}
      {phase.kind === "plan" ? (
        <span className="flex flex-col items-start gap-2 rounded-[10px] bg-surface-2 p-3">
          <span className="text-small">
            {act === "rights.change" && rights
              ? rightsPlanText(rights, lang)
              : planText(act, phase.prepared, names, lang)}
          </span>
          {note ? <span className="meta">{note}</span> : null}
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
                : signLabel(navigator.platform, navigator.maxTouchPoints, lang)}
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => {
                setPhase({ kind: "idle" });
                onCancel?.();
              }}
            >
              {t("Cancel", "Annuler")}
            </button>
          </span>
        </span>
      ) : null}
      {phase.kind === "sent" && !phase.queued ? (
        <span role="alert" className="text-small text-crit-text">
          {phase.refused.map((r) => reasonText(r.reason, lang)).join(" ; ")}
        </span>
      ) : null}
      {phase.kind === "sent" && phase.queued && nas.length === 1 ? (
        <OrderProgress nas={nas[0]} id={phase.id} act={act} />
      ) : null}
      {phase.kind === "sent" && phase.queued && nas.length > 1 ? (
        <span role="status" className="text-small">
          {t(
            "Sent. Each NAS checks it and runs it within 30 seconds; the outcome shows in its To do tab.",
            "Envoyé. Chaque NAS le vérifie et l'exécute dans les 30 secondes ; l'issue s'affiche dans son onglet À faire.",
          )}
        </span>
      ) : null}
      {error ? (
        <span role="alert" className="text-small text-crit-text">
          {error}
        </span>
      ) : null}
    </span>
  );
}

/** Un ordre envoyé à un NAS, suivi jusqu'à ce qu'il en dise l'issue ; la page se relit alors, et
 * encore au relevé complet qui suit l'action. */
function OrderProgress({
  nas,
  id,
  act,
}: {
  nas: string;
  id: string;
  act: OrderAct;
}) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const router = useRouter();
  const [row, setRow] = useState<OrderRow | null>(null);
  const over = row !== null && settled(row.state);
  useTextWatch(nas, true);
  useEffect(() => {
    if (over) return;
    const since = Date.now();
    let stop = false;
    const timer = setInterval(async () => {
      if (Date.now() - since > FOLLOW_AT_MOST_MS) return clearInterval(timer);
      const got = await orderStateAction(nas, id).catch(() => null);
      if (stop || !got) return;
      setRow(got);
      if (settled(got.state)) router.refresh();
    }, FOLLOW_MS);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [nas, id, over, router]);
  if (!row || !over)
    return (
      <span role="status" className="text-small">
        {!row || row.state === "queued"
          ? t(
              "Sent. The NAS takes it within 30 seconds, checks it, then runs it.",
              "Envoyé. Le NAS le prend dans les 30 secondes, le vérifie, puis l'exécute.",
            )
          : act === "dsm.update"
            ? t(
                "The NAS is running it. It restarts: count about ten minutes.",
                "Le NAS l'exécute. Il redémarre : comptez une dizaine de minutes.",
              )
            : act === "containers.restart"
              ? t(
                  "The NAS restarts it and checks that it keeps running. Count a minute.",
                  "Le NAS le relance et vérifie qu'il tient. Comptez une minute.",
                )
              : t("The NAS is running it…", "Le NAS l'exécute…")}
      </span>
    );
  const state = ORDER_STATES[row.state] ?? ORDER_STATES.queued;
  return (
    <span role="status" className={`text-small ${state.tone}`}>
      {followedText(
        row,
        lang,
        Intl.DateTimeFormat().resolvedOptions().timeZone,
      )}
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
    if (act === "access.open") {
      const minutes = Array.isArray(args) ? (args[1] as OpenMinutes) : 15;
      return lang === "fr"
        ? `SSH s'ouvrira, et ce NAS le refermera lui-même dans ${OPEN_FOR[minutes].fr}, même si ce hub est éteint`
        : `SSH will open, and this NAS will close it by itself in ${OPEN_FOR[minutes].en}, even if this hub is off`;
    }
    if (act === "containers.restart") {
      const name = Array.isArray(args) ? String(args[1]) : String(args);
      return lang === "fr"
        ? `Le conteneur ${name} va redémarrer`
        : `Container ${name} will restart`;
    }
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
        : act === "access.open"
          ? lang === "fr"
            ? " Entrer demande toujours un compte administrateur du NAS. Si votre routeur renvoie ce port, il est visible d'Internet pendant ce temps."
            : " Signing in still takes an administrator account of the NAS. If your router forwards this port, it is visible from the Internet meanwhile."
          : act === "containers.restart"
            ? lang === "fr"
              ? " Son service s'arrête quelques secondes ; son image et ses réglages ne changent pas."
              : " Its service stops for a few seconds; its image and settings do not change."
            : lang === "fr"
              ? " Rien d'autre ne change."
              : " Nothing else changes.";
  const lead =
    act === "packages.update"
      ? lang === "fr"
        ? "Mise à jour vers les versions exactes : "
        : "Update to the exact versions: "
      : "";
  return `${lead}${lines}.${after}`;
}
