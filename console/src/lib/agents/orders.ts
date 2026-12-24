import type { Locale, Texts } from "@/i18n";
import { formatClock } from "./time";

// Les ordres signés dans la console (conception 2026-12-11-ecritures-ordre-signe, sections 7 et
// 9) : préparés par le hub, signés par la clé d'accès, revérifiés par le hub et par le NAS.
// Les raisons sont celles de l'agent (`nas_agent/orders.py`, REASONS), dites ici en deux langues.

export type OrderAct =
  | "access.close"
  | "access.open"
  | "containers.restart"
  | "packages.update"
  | "dsm.update"
  | "rights.change";

/** Combien de temps SSH s'ouvre, en minutes (conception 2026-12-22-ouvrir-ssh) : les seules
 * durées que le NAS accepte (`OPEN_MINUTES` de `nas_agent/releveur/protocol.py`). */
export const OPEN_MINUTES = [15, 60, 240] as const;
export type OpenMinutes = (typeof OPEN_MINUTES)[number];
export const OPEN_FOR: Record<OpenMinutes, Texts> = {
  15: { en: "15 minutes", fr: "15 minutes" },
  60: { en: "1 hour", fr: "1 heure" },
  240: { en: "4 hours", fr: "4 heures" },
};

export type Prepared = {
  order: string | null;
  challenge: string | null;
  plan: { nas: string; args: unknown }[];
  refused: { nas: string; reason: string }[];
};

export type Submitted = {
  id: string;
  queued: string[];
  refused: { nas: string; reason: string }[];
};

export type OrderRow = {
  id: string;
  act: string;
  at: string;
  state: string;
  code: number | null;
  detail: string | null;
  /** Ce que l'ordre demandait à ce NAS, relu dans l'ordre signé : des paquets et leur version, un
   * service, une durée. */
  args?: unknown;
  /** Quand le NAS a rendu son issue. */
  updated?: string | null;
};

export const ORDER_REASONS: Record<string, Texts> = {
  format: { en: "The order is malformed", fr: "L'ordre est mal formé" },
  nas: {
    en: "The order does not name this NAS",
    fr: "L'ordre ne vise pas ce NAS",
  },
  action: {
    en: "This NAS's text does not allow this action",
    fr: "Le texte de ce NAS ne permet pas cette action",
  },
  time: {
    en: "The NAS clock is more than five minutes off, or the order expired",
    fr: "L'horloge du NAS est décalée de plus de cinq minutes, ou l'ordre a expiré",
  },
  replay: { en: "This order was already used", fr: "Cet ordre a déjà servi" },
  key: {
    en: "This NAS's text has no passkey",
    fr: "Le texte de ce NAS n'a aucune clé d'accès",
  },
  signature: {
    en: "The signature is from no key in this NAS's text",
    fr: "La signature n'est d'aucune clé du texte de ce NAS",
  },
  authenticator: {
    en: "The passkey did not verify you, or comes from another console",
    fr: "La clé d'accès ne vous a pas vérifié, ou vient d'une autre console",
  },
  client: {
    en: "The signature is not for this order",
    fr: "La signature ne porte pas sur cet ordre",
  },
  crypto: {
    en: "This NAS's Python cannot verify a signature",
    fr: "Le Python de ce NAS ne peut pas vérifier une signature",
  },
  busy: {
    en: "Another action is still running on this NAS",
    fr: "Une autre action tourne encore sur ce NAS",
  },
  revoked: {
    en: "This passkey was removed from the console",
    fr: "Cette clé d'accès a été retirée de la console",
  },
  not_offered: {
    en: "Synology does not offer this version to this NAS",
    fr: "Synology ne propose pas cette version à ce NAS",
  },
  timeout: {
    en: "The action did not finish in time",
    fr: "L'action n'a pas fini à temps",
  },
  version: {
    en: "The installed version is not the ordered one",
    fr: "La version installée n'est pas celle de l'ordre",
  },
  no_reboot: {
    en: "The NAS did not restart within six hours of the start of the update",
    fr: "Le NAS n'a pas redémarré six heures après le début de la mise à jour",
  },
  still_open: {
    en: "Access is still open after the order",
    fr: "L'accès est toujours ouvert après l'ordre",
  },
  already_open: {
    en: "SSH is already open in DSM: this NAS will not close it for you",
    fr: "SSH est déjà ouvert dans DSM : ce NAS ne le refermera pas à votre place",
  },
  still_closed: {
    en: "SSH is still closed after the order",
    fr: "SSH est toujours fermé après l'ordre",
  },
  container_gone: {
    en: "This container is gone, or was recreated since the last reading",
    fr: "Ce conteneur n'existe plus, ou a été recréé depuis le dernier relevé",
  },
  own_container: {
    en: "This container is part of Fulmar, which does not restart itself",
    fr: "Ce conteneur fait partie de Fulmar, qui ne se redémarre pas lui-même",
  },
  not_running: {
    en: "The container is not running a minute after its restart",
    fr: "Le conteneur ne tourne pas une minute après son redémarrage",
  },
  dsm: { en: "DSM refused the call", fr: "DSM a refusé l'appel" },
  download: {
    en: "DSM could not download the update",
    fr: "DSM n'a pas pu télécharger la mise à jour",
  },
  reread: {
    en: "DSM could not read back the state after the action",
    fr: "DSM n'a pas pu relire l'état après l'action",
  },
  unsupported: {
    en: "Action unknown to this NAS",
    fr: "Action inconnue de ce NAS",
  },
  error: {
    en: "Unexpected error on the NAS",
    fr: "Erreur inattendue sur le NAS",
  },
  memory: {
    en: "The NAS could not remember the order",
    fr: "Le NAS n'a pas pu retenir l'ordre",
  },
  not_found: {
    en: "This hub does not follow this NAS",
    fr: "Ce hub ne suit pas ce NAS",
  },
  not_writer: {
    en: "This NAS is read only: allow actions in this NAS's Settings",
    fr: "Ce NAS est en lecture seule : permettez les actions dans les Réglages de ce NAS",
  },
  not_allowed: {
    en: "This NAS does not allow this action yet: allow it in this NAS's Settings",
    fr: "Ce NAS ne permet pas encore cette action : permettez-la dans les Réglages de ce NAS",
  },
  nothing_to_do: {
    en: "Nothing to do on this NAS",
    fr: "Rien à faire sur ce NAS",
  },
  no_survey: {
    en: "No recent reading of this NAS yet",
    fr: "Pas encore de relevé récent de ce NAS",
  },
  expired: {
    en: "The NAS did not answer in time",
    fr: "Le NAS n'a pas répondu à temps",
  },
};

/** Une raison dite en phrase ; une précision suit les deux-points (le paquet en cause, ou le
 * code et le texte d'un avertissement de DSM). */
export function reasonText(reason: string, lang: Locale): string {
  const i = reason.indexOf(":");
  const base = i < 0 ? reason : reason.slice(0, i);
  const arg = i < 0 ? "" : reason.slice(i + 1);
  if (base === "warning") {
    const j = arg.indexOf(":");
    const said = j < 0 ? arg : `${arg.slice(0, j)}: ${arg.slice(j + 1)}`;
    return lang === "fr"
      ? `DSM avertit avant l'action (${said})`
      : `DSM warns before the action (${said})`;
  }
  if (base === "licence") {
    // Le jeton du jour (conception 2026-12-12-actions-payantes, section 4).
    const said: Record<string, Texts> = {
      nas: {
        en: "Today's token does not name this NAS: no place for it in the plan",
        fr: "Le jeton du jour ne nomme pas ce NAS : pas de place pour lui dans l'abonnement",
      },
      time: {
        en: "Today's token has expired: the hub has not heard from Cape Pebble for fourteen days, or the NAS clock is wrong",
        fr: "Le jeton du jour a expiré : le hub n'a plus de nouvelles de Cape Pebble depuis quatorze jours, ou l'horloge du NAS est fausse",
      },
    };
    return (said[arg] ?? {
      en: "No valid token: actions come with Personal or Pro",
      fr: "Aucun jeton valable : les actions viennent avec Perso ou Pro",
    })[lang];
  }
  if (base === "blocked")
    return lang === "fr"
      ? `DSM refuse l'action${arg ? ` : ${arg}` : ""}`
      : `DSM refuses the action${arg ? `: ${arg}` : ""}`;
  const texts = ORDER_REASONS[base];
  if (!texts)
    return lang === "fr"
      ? `Raison inconnue (${reason})`
      : `Unknown reason (${reason})`;
  return arg ? `${texts[lang]} (${arg})` : texts[lang];
}

/** Un avertissement de DSM qu'un nouvel ordre peut accepter : son code, ou null. */
export function warningCode(reason: string | null): string | null {
  const m = reason?.match(/^warning:([A-Za-z0-9]+)/);
  return m ? m[1] : null;
}

/** L'état d'un ordre, en mots et avec sa teinte. */
export const ORDER_STATES: Record<
  string,
  { en: string; fr: string; tone: string }
> = {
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

/** Un ordre a-t-il fini, bien ou mal ? Sinon, son issue est encore attendue. */
export function settled(state: string): boolean {
  return ["done", "refused", "failed", "expired"].includes(state);
}

/** L'issue d'un ordre en mots, telle que le NAS l'a dite ; `null` : rien à en dire de plus que
 * son état. */
export function outcomeText(
  row: Pick<OrderRow, "act" | "state" | "detail">,
  lang: Locale,
  tz: string,
): string | null {
  const t = (en: string, fr: string) => (lang === "fr" ? fr : en);
  if (row.state === "expired") return reasonText("expired", lang);
  if (!row.detail) return null;
  if (row.state === "refused" || row.state === "failed")
    return row.act === "access.open" && row.detail === "still_open"
      ? t(
          "SSH did not close at its time; the NAS tries again every minute",
          "SSH ne s'est pas refermé à l'heure ; le NAS réessaie chaque minute",
        )
      : reasonText(row.detail, lang);
  if (row.state !== "done") return row.detail;
  const open = /^open:(\d{1,11}):(\d{1,5})$/.exec(row.detail);
  if (open) {
    const at = formatClock(
      new Date(Number(open[1]) * 1000).toISOString(),
      tz,
      lang,
    );
    return t(
      `Open, port ${open[2]}; the NAS closes it by itself at ${at}`,
      `Ouvert, port ${open[2]} ; le NAS le referme lui-même à ${at}`,
    );
  }
  if (row.detail === "extended")
    return t("Extended by a later order", "Prolongé par un ordre suivant");
  if (row.detail === "stopped")
    return t(
      "Closed early: the Fulmar program stopped or restarted",
      "Refermé avant l'heure : le programme de Fulmar s'est arrêté ou a redémarré",
    );
  if (row.act === "containers.restart") return t("Running again", "Relancé");
  if (row.detail === "closed")
    return row.act === "access.open"
      ? t("Closed again", "Refermé")
      : t("Closed", "Fermé");
  return row.detail;
}

const pairs = (v: unknown): { nas: string; reason: string }[] | null =>
  Array.isArray(v) &&
  v.every(
    (r) =>
      r &&
      typeof (r as { nas?: unknown }).nas === "string" &&
      typeof (r as { reason?: unknown }).reason === "string",
  )
    ? (v as { nas: string; reason: string }[])
    : null;

export function prepared(body: Record<string, unknown>): Prepared | null {
  const refused = pairs(body.refused);
  if (!refused || !Array.isArray(body.plan)) return null;
  const order = typeof body.order === "string" ? body.order : null;
  const challenge = typeof body.challenge === "string" ? body.challenge : null;
  if ((order === null) !== (challenge === null)) return null;
  const plan = body.plan.filter(
    (p): p is { nas: string; args: unknown } =>
      !!p && typeof (p as { nas?: unknown }).nas === "string",
  );
  return { order, challenge, plan, refused };
}

export function submitted(body: Record<string, unknown>): Submitted | null {
  const refused = pairs(body.refused);
  if (
    typeof body.id !== "string" ||
    !Array.isArray(body.queued) ||
    !body.queued.every((q) => typeof q === "string") ||
    !refused
  )
    return null;
  return { id: body.id, queued: body.queued as string[], refused };
}

/** Les ordres qui visaient ce NAS, les plus récents d'abord, avec son état. */
export function orderRows(
  body: Record<string, unknown>,
  nas: string,
): OrderRow[] {
  if (!Array.isArray(body.orders)) return [];
  const rows: OrderRow[] = [];
  for (const o of body.orders as Record<string, unknown>[]) {
    if (!o || typeof o.id !== "string" || typeof o.act !== "string") continue;
    const target = (Array.isArray(o.targets) ? o.targets : []).find(
      (t: unknown) => (t as { nas?: unknown } | null)?.nas === nas,
    ) as Record<string, unknown> | undefined;
    if (!target || typeof target.state !== "string") continue;
    rows.push({
      id: o.id,
      act: o.act,
      at: new Date(Number(o.created) * 1000).toISOString(),
      state: target.state,
      code: typeof target.code === "number" ? target.code : null,
      detail: typeof target.detail === "string" ? target.detail : null,
      args: target.args ?? undefined,
      updated:
        typeof target.updated === "number"
          ? new Date(target.updated * 1000).toISOString()
          : undefined,
    });
  }
  return rows;
}
