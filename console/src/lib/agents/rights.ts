import "server-only";

import { cache } from "react";
import { authStore, passwordMode } from "@/lib/auth";
import { writerKeys } from "@/lib/auth/writer-keys";
import { type ActionsReadiness, actionsReadiness } from "./actions-ready";
import { fleetMembers, isHub } from "./config";
import { fleetAllow, licenceStatus } from "./setup";

/** Où en est ce hub pour écrire : abonnement, clés qui signent, ce que permet chaque NAS. Une
 * lecture par requête, partagée par la barre latérale et la page ; `null` sans hub (parc de
 * démonstration, console seule), ou tant qu'il n'a pas encore dit sa licence : ne rien dire vaut
 * mieux que « Gratuit ». */
export const hubReadiness = cache(
  async (): Promise<ActionsReadiness | null> => {
    if (!isHub()) return null;
    const [licence, allow] = await Promise.all([licenceStatus(), fleetAllow()]);
    if (!licence) return null;
    return actionsReadiness({
      licence,
      writers: passwordMode() ? writerKeys(authStore().passkeys()).length : 0,
      nas: fleetMembers().map((m) => ({ id: m.id, name: m.name })),
      allow,
    });
  },
);
