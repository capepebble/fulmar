// La vue du parc : ce que montre chaque NAS (sa façade, son problème principal en clair, sa
// place libre ; revue du 2026-12-21) et les groupes d'état des filtres et des colonnes.

import { type Locale, type Texts, tr } from "@/i18n";
import { bytes } from "@/lib/agents/time";
import { formatPct, plural } from "@/lib/format";
import { type Front, front } from "./chassis";
import { diskSentence } from "./disks";
import { inProgress } from "./in-progress";
import { fleetIssues } from "./issues";
import { type CategoryLight, lights } from "./lights";
import { formatSince, volumeTone } from "./present";
import {
  NAS_STATE_LABEL,
  NAS_STATE_ORDER,
  type NasState,
  nasState,
} from "./state";
import type { Nas, NasFolder } from "./types";
import { fullestVolume } from "./vitals";

/** Les quatre groupes d'état : colonnes de la vue en colonnes et pastilles de filtre. */
export type StateGroup = "failed" | "watch" | "unreachable" | "ok";

export const STATE_GROUPS: { id: StateGroup; label: Texts }[] = [
  { id: "failed", label: { en: "Failed", fr: "En échec" } },
  { id: "watch", label: { en: "Warning", fr: "À surveiller" } },
  { id: "unreachable", label: { en: "Unreachable", fr: "Injoignables" } },
  { id: "ok", label: { en: "OK", fr: "OK" } },
];

export function stateGroup(state: NasState): StateGroup {
  switch (state) {
    case "failed":
      return "failed";
    case "warning":
    case "unlinked":
    case "unknown":
    case "pending":
      return "watch";
    case "offline":
    case "agent_down":
    case "denied":
      return "unreachable";
    default:
      return "ok";
  }
}

/** Une ligne (ou une carte) du parc : rien que des valeurs sérialisables. */
export interface BoardItem {
  id: string;
  name: string;
  place: string;
  folder: NasFolder | null;
  model: string;
  state: NasState;
  stateLabel: string;
  group: StateGroup;
  /** Rang de l'état, du pire (0) au meilleur. */
  rank: number;
  lights: CategoryLight[];
  /** Le problème principal, en clair (« Pare-feu coupé »), ou « Tout va bien ». */
  trouble: string;
  /** Les autres points à traiter (« et 3 autres points »), vide s'il n'y en a pas. */
  more: string;
  front: Front;
  /** Ce que dit le dessin, pour un lecteur d'écran (« DS923+, 4 disques sains »). */
  frontLabel: string;
  cpu: number | null;
  temp: number | null;
  /** Le volume le plus rempli, en %. */
  volume: number | null;
  /** Sa place libre (« 2,7 To libres ») ; vide sans tailles. */
  free: string;
  /** Sa couleur : celle du contrôle de remplissage, qui compte aussi la place libre (un grand
   * volume à 87 % avec 11 To libres reste gris, 2026-12-21). */
  volumeTone: "ok" | "warn" | "crit";
  fictive: boolean;
  /** Ce qui tourne en ce moment, en quelques mots (« Nettoyage des données 7,6 % ») ; vide sinon. */
  busy: string;
}

export function boardItem(
  nas: Nas,
  lang: Locale,
  now: Date,
  tz: string,
): BoardItem {
  const state = nasState(nas);
  const fullest = fullestVolume(nas.volumes);
  const model = nas.model && nas.model !== "–" ? nas.model : "";
  const free =
    fullest?.totalBytes != null && fullest.usedBytes != null
      ? bytes(Math.max(0, fullest.totalBytes - fullest.usedBytes), lang)
      : null;
  return {
    id: nas.id,
    name: nas.name,
    place: nas.place && nas.place !== "–" ? nas.place : "",
    folder: nas.folder ?? null,
    model,
    state,
    stateLabel: NAS_STATE_LABEL[state][lang],
    group: stateGroup(state),
    rank: NAS_STATE_ORDER.indexOf(state),
    lights: lights(nas),
    ...trouble(nas, state, lang, now, tz),
    front: front(nas, nas.agent.kind === "ok"),
    frontLabel: [model, diskSentence(nas, lang)].filter(Boolean).join(", "),
    cpu: nas.vitals.cpu,
    temp: nas.vitals.temp,
    volume: fullest ? fullest.pct : null,
    free: free ? tr(lang, { en: `${free} free`, fr: `${free} libres` }) : "",
    volumeTone: fullest ? volumeTone(nas, fullest) : "ok",
    fictive: !nas.live,
    busy: busyText(nas, lang),
  };
}

/** Le premier point de « À faire » de ce NAS, et combien d'autres le suivent. */
function trouble(
  nas: Nas,
  state: NasState,
  lang: Locale,
  now: Date,
  tz: string,
): Pick<BoardItem, "trouble" | "more"> {
  const [first, ...rest] = fleetIssues([nas], lang);
  if (!first)
    return {
      trouble:
        state === "ok"
          ? tr(lang, { en: "All good", fr: "Tout va bien" })
          : NAS_STATE_LABEL[state][lang],
      more: "",
    };
  const since = first.checkId ? "" : formatSince(first.since, now, tz, lang);
  // La ligne porte déjà le nom du NAS : « Ne répond plus depuis 20:09 ».
  const title =
    first.level === "offline"
      ? tr(lang, { en: "No longer answers", fr: "Ne répond plus" })
      : state === "unlinked"
        ? NAS_STATE_LABEL.unlinked[lang]
        : first.title;
  return {
    trouble: [title, since].filter(Boolean).join(" "),
    more: rest.length
      ? tr(lang, {
          en: `and ${plural(rest.length, "other item", "other items", "en")}`,
          fr: `et ${plural(rest.length, "autre point", "autres points", "fr")}`,
        })
      : "",
  };
}

/** La première chose en cours, et combien d'autres. */
function busyText(nas: Nas, lang: Locale): string {
  const [first, ...rest] = inProgress(nas, lang);
  if (!first) return "";
  const pct = first.pct === null ? "" : ` ${formatPct(first.pct, lang, 1)}`;
  const more = rest.length ? ` +${rest.length}` : "";
  return `${first.short}${pct}${more}`;
}
