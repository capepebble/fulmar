// Où en sont les actions (mettre à jour DSM et les paquets, fermer SSH ou Telnet) sur ce hub :
// trois étapes, dans l'ordre, chacune avec son état. Une seule page les montre, avec un bouton
// par étape, au lieu de quatre endroits à trouver (refonte du 2026-12-16).

import type { LicenceState } from "./licence";
import type { WriteAct } from "./releveur";

export type ActionsStep = "plan" | "key" | "nas";

export interface NasActions {
  id: string;
  name: string;
  /** Ce que le texte de ce NAS permet, sur ordre signé. */
  allow: WriteAct[];
  /** `ready` : son texte permet au moins une action ; `waiting` : il la permet, mais attend une
   * place dans l'abonnement ; `read-only` : son texte ne permet rien. */
  state: "ready" | "waiting" | "read-only";
}

export interface ActionsReadiness {
  plan: {
    done: boolean;
    name: "Perso" | "Pro" | null;
    used: number;
    limit: number | null;
  };
  key: { done: boolean; count: number };
  nas: NasActions[];
  /** Les trois étapes sont faites : un ordre peut partir. */
  ready: boolean;
  /** La première étape qui reste ; null quand tout est prêt. */
  next: ActionsStep | null;
  /** Combien d'étapes restent. */
  left: number;
}

export function actionsReadiness(input: {
  /** null : le hub ne répond pas, ou n'a pas de service de licence. */
  licence: LicenceState | null;
  /** Les clés d'accès qui peuvent signer un ordre. */
  writers: number;
  nas: { id: string; name: string }[];
  /** Ce que le texte de chaque NAS permet (lu au hub). */
  allow: Record<string, WriteAct[]>;
}): ActionsReadiness {
  const { licence, writers } = input;
  const planDone = licence?.active === true;
  const waiting = new Set(licence?.waiting ?? []);
  const nas = input.nas.map((n): NasActions => {
    const allow = input.allow[n.id] ?? [];
    return {
      id: n.id,
      name: n.name,
      allow,
      state: !allow.length
        ? "read-only"
        : waiting.has(n.id)
          ? "waiting"
          : "ready",
    };
  });
  const done: Record<ActionsStep, boolean> = {
    plan: planDone,
    key: writers > 0,
    nas: nas.some((n) => n.state === "ready"),
  };
  const order: ActionsStep[] = ["plan", "key", "nas"];
  const todo = order.filter((step) => !done[step]);
  return {
    plan: {
      done: planDone,
      name: !planDone ? null : licence?.plan === "perso" ? "Perso" : "Pro",
      used: licence?.granted.length ?? 0,
      limit: licence?.nasLimit ?? null,
    },
    key: { done: done.key, count: writers },
    nas,
    ready: todo.length === 0,
    next: todo[0] ?? null,
    left: todo.length,
  };
}
