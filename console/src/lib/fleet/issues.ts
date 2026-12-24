// Points à traiter (conception, § 6) : un point par contrôle qui n'est pas OK, plus un point
// par NAS hors ligne, à l'accès refusé ou à l'agent injoignable. La console n'invente aucun
// autre verdict ; le « Que faire » d'un contrôle est son conseil, tel que l'agent le donne.

import { type Locale, tr } from "@/i18n";
import { headline } from "./headline";
import { nasState } from "./state";
import type { CategoryId, Check, Nas } from "./types";

export type IssueLevel =
  | "offline"
  | "denied"
  | "agent_down"
  | "failed"
  | "warning";

export interface Issue {
  nas: Nas;
  level: IssueLevel;
  /** Le problème, en une phrase courte (la première du constat). */
  title: string;
  /** Le nom du contrôle, sous le titre ; rien pour un NAS muet. */
  about: string | null;
  /** Ce que le constat dit de plus que son titre. */
  detail: string;
  todo: string;
  since: { label: "depuis" | "vu le"; at: string } | null;
  checkId: string | null;
}

const LEVEL_ORDER: IssueLevel[] = [
  "offline",
  "denied",
  "agent_down",
  "failed",
  "warning",
];
const SEVERITY_ORDER = { high: 0, medium: 1, info: 2 } as const;
/** À gravité égale, ce qui peut faire perdre des données passe d'abord. */
const DATA_FIRST: Partial<Record<CategoryId, number>> = {
  backup: 0,
  storage: 1,
};

/** Point d'accessibilité d'un NAS, ou rien s'il répond. */
function reachIssue(nas: Nas, lang: Locale): Issue | null {
  const site = tr(lang, {
    en: "Check the power and the site’s connection.",
    fr: "Vérifier le courant et la connexion du site.",
  });
  const state = nasState(nas);
  const agentAt =
    nas.agent.kind === "down" || nas.agent.kind === "denied"
      ? nas.agent.lastReadAt
      : null;
  const since = (at: string | null) =>
    at ? { label: "depuis" as const, at } : null;
  const base = { nas, about: null, detail: "", checkId: null };
  if (state === "offline") {
    const todo = tr(lang, {
      en: `No more readings from this NAS. ${site}`,
      fr: `Plus aucun relevé de ce NAS. ${site}`,
    });
    return {
      ...base,
      level: "offline",
      title: tr(lang, {
        en: `${nas.name} no longer answers`,
        fr: `${nas.name} ne répond plus`,
      }),
      todo,
      since: since(agentAt),
    };
  }
  // Ajouté, jamais relié : un geste à finir, pas une panne.
  if (state === "unlinked")
    return {
      ...base,
      level: "warning",
      title: tr(lang, {
        en: `${nas.name} is not linked yet`,
        fr: `${nas.name} n'est pas encore relié`,
      }),
      todo: tr(lang, {
        en: "Paste its text in DSM, then run the task.",
        fr: "Coller son texte dans DSM, puis exécuter la tâche.",
      }),
      since: null,
    };
  if (state === "denied")
    return {
      ...base,
      level: "denied",
      title: tr(lang, {
        en: "The agent refuses the console",
        fr: "L'agent refuse la console",
      }),
      todo: tr(lang, {
        en: "Token expired, revoked or address not allowed: renew the console’s token.",
        fr: "Jeton expiré, révoqué ou adresse non admise : renouveler le jeton de la console.",
      }),
      since: since(agentAt),
    };
  if (state === "agent_down")
    return {
      ...base,
      level: "agent_down",
      title: tr(lang, {
        en: "The agent no longer answers",
        fr: "L'agent ne répond plus",
      }),
      todo: tr(lang, {
        en: "Its checks are not read. Check the agent’s container.",
        fr: "Ses contrôles ne sont pas lus. Vérifier le conteneur de l'agent.",
      }),
      since: since(agentAt),
    };
  return null;
}

const SINCE_LAST_SUCCESS = new Set([
  "backup.last_result",
  "backup.recent_success",
]);

/** Sauvegarde en échec : depuis la dernière réussite des tâches en cause, quand toutes en ont
 * une ; sinon, ce que la mémoire a vu. */
function checkSince(nas: Nas, check: Check): Issue["since"] {
  if (SINCE_LAST_SUCCESS.has(check.id)) {
    const named = nas.tasks.filter((t) =>
      // L'agent écrit « nom : … » en français, « name: … » en anglais.
      check.items.some(
        (i) =>
          i === t.name ||
          i.startsWith(`${t.name} : `) ||
          i.startsWith(`${t.name}: `),
      ),
    );
    const tasks = named.length
      ? named
      : nas.tasks.filter((t) => t.result.status === "failed");
    const successes = tasks.map((t) => t.lastSuccessAt);
    if (tasks.length && successes.every(Boolean))
      return { label: "depuis", at: (successes as string[]).sort()[0] };
  }
  const seen = nas.seen[check.id];
  return seen ? { label: "vu le", at: seen } : null;
}

export function fleetIssues(fleet: Nas[], lang: Locale): Issue[] {
  const issues: (Issue & {
    order: number;
    severity: number;
    data: number;
  })[] = [];
  fleet.forEach((nas, order) => {
    const reach = reachIssue(nas, lang);
    if (reach) {
      issues.push({ ...reach, order, severity: 0, data: 0 });
      return;
    }
    if (nas.agent.kind !== "ok") return;
    for (const check of nas.checks) {
      if (check.status !== "failed" && check.status !== "warning") continue;
      // Suivi choisi : ce qu'on ne suit plus n'est pas « à traiter ».
      if (check.followed === false) continue;
      // « À titre indicatif » : ni dans l'état du NAS, ni dans les points.
      if (check.severity === "info") continue;
      const { title, rest } = headline(check.observed, check.title);
      issues.push({
        nas,
        level: check.status,
        title,
        about: check.title,
        detail: rest,
        todo: check.advice ?? "",
        since: checkSince(nas, check),
        checkId: check.id,
        order,
        severity: SEVERITY_ORDER[check.severity],
        data: DATA_FIRST[check.category] ?? 2,
      });
    }
  });
  return issues
    .sort(
      (a, b) =>
        LEVEL_ORDER.indexOf(a.level) - LEVEL_ORDER.indexOf(b.level) ||
        a.severity - b.severity ||
        a.data - b.data ||
        // Le plus ancien d'abord ; un point sans date passe après les points datés.
        (a.since?.at ?? "￿").localeCompare(b.since?.at ?? "￿") ||
        a.order - b.order,
    )
    .map(({ order: _o, severity: _s, data: _d, ...issue }) => issue);
}
