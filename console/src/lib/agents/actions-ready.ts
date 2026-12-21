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

/** L'abonnement de ce hub, dit d'un mot partout : voir est gratuit, agir vient avec Perso ou Pro. */
export type Tier = "free" | "perso" | "pro";

export interface ActionsReadiness {
  tier: Tier;
  /** Les NAS sur lesquels un ordre signé peut partir maintenant. */
  writable: number;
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
  const tier: Tier = !planDone
    ? "free"
    : licence?.plan === "perso"
      ? "perso"
      : "pro";
  return {
    tier,
    writable:
      planDone && done.key ? nas.filter((n) => n.state === "ready").length : 0,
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

/** Ce que Fulmar peut sur un NAS, le même mot partout (retour d'essai du 2026-12-17 : « bien écrire
 * partout si on a des droits en écriture ou en lecture »). */
export interface NasRights {
  /** `read` : lecture seule ; `write` : un ordre signé peut partir ; `held` : son texte permet
   * des actions, mais il manque quelque chose sur ce hub. */
  mode: "read" | "write" | "held";
  allow: WriteAct[];
  /** Ce qui manque pour écrire, le premier dans l'ordre : l'abonnement, une clé qui signe, un
   * texte qui permet une action, une place dans l'abonnement ; `null` quand rien ne manque. */
  missing: "plan" | "key" | "text" | "place" | null;
}

export function nasRights(ready: ActionsReadiness, id: string): NasRights {
  const nas = ready.nas.find((n) => n.id === id);
  const allow = nas?.allow ?? [];
  const missing: NasRights["missing"] = !ready.plan.done
    ? "plan"
    : !allow.length
      ? "text"
      : !ready.key.done
        ? "key"
        : nas?.state === "waiting"
          ? "place"
          : null;
  return {
    mode: !allow.length ? "read" : missing ? "held" : "write",
    allow,
    missing,
  };
}
