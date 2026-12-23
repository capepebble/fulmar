"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { releveurStateAction } from "@/app/[lang]/(console)/nas/add/actions";
import { tr } from "@/i18n";
import { useLocale } from "@/i18n/client";
import { type DepositState, textWaiting } from "@/lib/agents/releveur";

const POLL_MS = 5_000;

/** Ce qui change l'encart du NAS : un texte qui attend ou non, à coller ou à exécuter, un texte
 * de cette version ou non, un premier dépôt, un premier relevé complet. */
function signature(state: DepositState | null, now: Date): string {
  if (!state) return "?";
  return [
    textWaiting(state, now) ?? "-",
    state.textCurrent,
    state.lastAt === null ? "never" : "seen",
    // L'heure du dernier relevé complet : un relevé demandé (« Revérifier ») rend la page à jour.
    state.surveyAt ?? "no-survey",
    state.refused?.at ?? "-",
    // SSH ouvert, prolongé ou refermé par le NAS (2026-12-22).
    state.sshClosesAt ?? "-",
    state.sshClosed,
  ].join("|");
}

/** Relit l'état du NAS toutes les cinq secondes tant que quelque chose attend, et rend la page
 * à jour dès qu'il change : l'encart suit ce qui se passe sur le NAS, sans recharger la page
 * (vu le 2026-12-16 : un encart qui ne bougeait pas faisait croire que rien ne s'était passé). */
export function useTextWatch(
  nasId: string,
  active: boolean,
): DepositState | null {
  const router = useRouter();
  const [state, setState] = useState<DepositState | null>(null);
  const seen = useRef<string | null>(null);
  useEffect(() => {
    if (!active) return;
    let stop = false;
    async function poll() {
      const got = await releveurStateAction(nasId).catch(() => null);
      if (stop || !got) return;
      setState(got);
      const now = signature(got, new Date());
      if (seen.current !== null && seen.current !== now) router.refresh();
      seen.current = now;
    }
    void poll();
    const timer = setInterval(poll, POLL_MS);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [nasId, active, router]);
  return state;
}

/** Dans l'encart du haut de la page du NAS : rien à l'écran, seulement la veille. */
export function TextWatch({ nasId }: { nasId: string }) {
  useTextWatch(nasId, true);
  return null;
}

/** Sous le texte qu'on vient de préparer : où en est le NAS, en direct. */
export function ReplaceProgress({ nasId }: { nasId: string }) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const state = useTextWatch(nasId, true);
  const [sawPending, setSawPending] = useState(false);
  const pending = Boolean(state?.textPendingSince);
  useEffect(() => {
    if (pending) setSawPending(true);
  }, [pending]);
  if (!state) return null;
  const waiting = textWaiting(state, new Date());
  const arrived = sawPending && !pending;
  return (
    <p
      role="status"
      className={`m-0 rounded-[10px] px-3 py-2.5 text-body ${arrived ? "bg-ok-bg text-ok-text" : "bg-warn-bg"}`}
    >
      {arrived
        ? t(
            "Received: this NAS now runs the new text. Nothing else to do.",
            "Reçu : ce NAS tourne maintenant le nouveau texte. Plus rien à faire.",
          )
        : waiting === "run"
          ? t(
              "The text is in the task and the previous program has stopped. One gesture left in DSM: select the “Fulmar” task, then Run. DSM does not restart a boot-up task you edit.",
              "Le texte est dans la tâche et l'ancien programme s'est arrêté. Il reste un geste dans DSM : sélectionnez la tâche « Fulmar », puis Exécuter. DSM ne relance pas une tâche de démarrage qu'on modifie.",
            )
          : t(
              "Waiting for the NAS: paste the text, OK, then Run. This line changes by itself when the NAS answers.",
              "En attente du NAS : collez le texte, OK, puis Exécuter. Cette ligne change d'elle-même quand le NAS répond.",
            )}
    </p>
  );
}
