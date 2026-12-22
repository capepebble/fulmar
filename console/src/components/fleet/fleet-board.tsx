"use client";

import {
  ArrowDownUp,
  ChevronDown,
  Columns3,
  Folder,
  LayoutList,
  ListFilter,
  MapPin,
  Search,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { type Locale, type Texts, tr } from "@/i18n";
import { useLocale, usePathname } from "@/i18n/client";
import {
  type BoardItem,
  STATE_GROUPS,
  type StateGroup,
} from "@/lib/fleet/board";
import { folderSections } from "@/lib/fleet/folders";
import { LIGHT_LABEL, LIGHT_ORDER } from "@/lib/fleet/lights";
import type { CategoryId } from "@/lib/fleet/types";
import { cn, formatPct, formatTemp } from "@/lib/format";
import { nasHref } from "../shell/nav";
import { LightDot } from "../ui/lights";
import { NasFront } from "../ui/nas-front";

// La vue du parc : un NAS par ligne, avec sa façade dessinée, son problème principal en clair et
// sa place libre (revue du 2026-12-21 : les onze voyants sans légende ne disaient rien). Un petit
// parc se lit d'un coup d'œil : seuls ses états se filtrent. À partir de `LARGE` NAS viennent la
// recherche, le tri, les colonnes et les autres filtres (conception 2026-11-24, section 4) ; tout
// est gardé dans l'adresse, sous des noms neutres (view, sort, order, state, cause, place,
// folder, group, q), les mêmes dans toutes les langues.

/** À partir de combien de NAS chercher et trier sert à quelque chose. */
const LARGE = 8;

type View = "list" | "columns";
type SortKey = "state" | "name" | "volume" | "cpu";

const SORTS: { id: SortKey; label: Texts }[] = [
  { id: "state", label: { en: "State", fr: "État" } },
  { id: "name", label: { en: "Name", fr: "Nom" } },
  { id: "volume", label: { en: "Usage", fr: "Remplissage" } },
  { id: "cpu", label: { en: "Processor", fr: "Processeur" } },
];

const GROUP_DOT: Record<StateGroup, string> = {
  failed: "d-crit",
  watch: "d-warn",
  unreachable: "d-off",
  ok: "d-ok",
};

/** Sens naturel de chaque tri : le pire ou le plus chargé d'abord, les noms de A à Z. */
const NATURAL_DESC: Record<SortKey, boolean> = {
  state: false,
  name: false,
  volume: true,
  cpu: true,
};

function list(value: string | null): string[] {
  return value ? value.split(",").filter(Boolean) : [];
}

function compare(a: BoardItem, b: BoardItem, key: SortKey): number {
  const num = (x: number | null) => (x === null ? -1 : x);
  switch (key) {
    case "state":
      return a.rank - b.rank || a.name.localeCompare(b.name);
    case "name":
      return a.name.localeCompare(b.name);
    case "volume":
      return num(a.volume) - num(b.volume);
    case "cpu":
      return num(a.cpu) - num(b.cpu);
  }
}

export function FleetBoard({ items }: { items: BoardItem[] }) {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const search = useRef<HTMLInputElement>(null);
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });

  const large = items.length >= LARGE;
  const view: View =
    large && params.get("view") === "columns" ? "columns" : "list";
  const sort = (SORTS.find((s) => s.id === params.get("sort"))?.id ??
    "state") as SortKey;
  const desc =
    params.get("order") === "reverse"
      ? !NATURAL_DESC[sort]
      : NATURAL_DESC[sort];
  const groups = list(params.get("state")) as StateGroup[];
  const causes = list(params.get("cause")) as CategoryId[];
  const places = list(params.get("place"));
  const folders = list(params.get("folder"));
  const byPlace = params.get("group") === "place";
  const byFolder = params.get("group") === "folder";
  const [query, setQuery] = useState(params.get("q") ?? "");
  const [showFilters, setShowFilters] = useState(false);

  // L'adresse garde la vue : rechargée ou partagée, la page revient réglée de même.
  const update = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === "") next.delete(k);
      else next.set(k, v);
    }
    const qs = next.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };
  const toggle = (key: string, current: string[], value: string) => {
    const set = current.includes(value)
      ? current.filter((x) => x !== value)
      : [...current, value];
    update({ [key]: set.join(",") || null });
  };

  // La recherche suit la frappe sans attendre ; l'adresse, elle, suit un peu après.
  useEffect(() => {
    const t = setTimeout(() => {
      if ((params.get("q") ?? "") !== query) update({ q: query || null });
    }, 250);
    return () => clearTimeout(t);
  });

  // « / » ouvre la recherche ; Échap la vide.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        target?.tagName === "INPUT" || target?.tagName === "TEXTAREA";
      if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        search.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const allPlaces = useMemo(
    () =>
      [...new Set(items.map((i) => i.place).filter(Boolean))].sort((a, b) =>
        a.localeCompare(b),
      ),
    [items],
  );

  // Les groupes présents dans le parc, dans leur ordre ; « none » pour les NAS sans groupe.
  const allFolders = useMemo(() => {
    const seen = new Map<string, { id: string; name: string; rank: number }>();
    for (const i of items) if (i.folder) seen.set(i.folder.id, i.folder);
    return [...seen.values()].sort((a, b) => a.rank - b.rank);
  }, [items]);
  const hasLoose = items.some((i) => !i.folder);

  const q = query.trim().toLocaleLowerCase();
  const shown = useMemo(() => {
    const out = items.filter((i) => {
      if (q) {
        const hay =
          `${i.name} ${i.place} ${i.model} ${i.folder?.name ?? ""}`.toLocaleLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (groups.length && !groups.includes(i.group)) return false;
      if (places.length && !places.includes(i.place)) return false;
      if (folders.length && !folders.includes(i.folder?.id ?? "none"))
        return false;
      if (
        causes.length &&
        !causes.some((c) =>
          i.lights.some(
            (l) =>
              l.id === c && (l.light === "failed" || l.light === "warning"),
          ),
        )
      )
        return false;
      return true;
    });
    out.sort((a, b) => {
      const d = compare(a, b, sort);
      return desc ? -d : d;
    });
    return out;
  }, [items, q, groups, places, folders, causes, sort, desc]);

  // Les voyants en cause dans le parc : seulement ceux qui ne sont pas verts quelque part.
  const causeCounts = useMemo(() => {
    const counts = new Map<CategoryId, number>();
    for (const i of items)
      for (const l of i.lights)
        if (l.light === "failed" || l.light === "warning")
          counts.set(l.id, (counts.get(l.id) ?? 0) + 1);
    return LIGHT_ORDER.filter((c) => counts.has(c)).map((c) => ({
      id: c,
      count: counts.get(c) ?? 0,
    }));
  }, [items]);

  const groupCounts = useMemo(() => {
    const counts = new Map<StateGroup, number>();
    for (const i of items) counts.set(i.group, (counts.get(i.group) ?? 0) + 1);
    return counts;
  }, [items]);

  const filtered =
    q !== "" ||
    groups.length > 0 ||
    causes.length > 0 ||
    places.length > 0 ||
    folders.length > 0;

  const stateChips = STATE_GROUPS.filter((g) => groupCounts.has(g.id)).map(
    (g) => (
      <FilterChip
        key={`state-${g.id}`}
        on={groups.includes(g.id)}
        onClick={() => toggle("state", groups, g.id)}
      >
        <span className={cn("dot", GROUP_DOT[g.id])} aria-hidden="true" />
        {g.label[lang]}
        <span className="chip-n tabular-nums">{groupCounts.get(g.id)}</span>
      </FilterChip>
    ),
  );
  const causeChips = causeCounts.map((c) => (
    <FilterChip
      key={`cause-${c.id}`}
      on={causes.includes(c.id)}
      onClick={() => toggle("cause", causes, c.id)}
      label={t(
        `${LIGHT_LABEL[c.id].en} at fault: ${c.count} NAS`,
        `${LIGHT_LABEL[c.id].fr} en cause : ${c.count} NAS`,
      )}
    >
      <LightDot id={c.id} light="warning" />
      <span className="max-md:hidden">{LIGHT_LABEL[c.id][lang]}</span>
      <span className="chip-n tabular-nums">{c.count}</span>
    </FilterChip>
  ));
  const folderChips = allFolders.length
    ? [
        ...allFolders.map((f) => ({ id: f.id, name: f.name })),
        ...(hasLoose
          ? [{ id: "none", name: t("No group", "Sans groupe") }]
          : []),
      ].map((f) => (
        <FilterChip
          key={`folder-${f.id}`}
          on={folders.includes(f.id)}
          onClick={() => toggle("folder", folders, f.id)}
        >
          {f.name}
        </FilterChip>
      ))
    : [];
  const placeChips =
    allPlaces.length > 1
      ? allPlaces.map((p) => (
          <FilterChip
            key={`place-${p}`}
            on={places.includes(p)}
            onClick={() => toggle("place", places, p)}
          >
            {p}
          </FilterChip>
        ))
      : [];
  // Un seul état dans le parc : rien à trier, la phrase de la page suffit.
  const allChip =
    stateChips.length > 1 ? (
      <FilterChip
        key="state-all"
        on={groups.length === 0}
        onClick={() => update({ state: null })}
      >
        {t("All", "Tous")}
        <span className="chip-n tabular-nums">{items.length}</span>
      </FilterChip>
    ) : null;
  // Les familles rangées derrière « Filtres », séparées d'un filet.
  const families = [causeChips, folderChips, placeChips].filter(
    (f) => f.length,
  );
  const extraChips = families.flatMap((family, i) =>
    i === 0
      ? family
      : [
          <span
            key={`sep-${family[0].key}`}
            className="mx-1 h-4 w-px bg-border-2"
            aria-hidden="true"
          />,
          ...family,
        ],
  );
  // Panneau fermé : les filtres actifs restent à vue, pour qu'une liste réduite dise pourquoi.
  const activeExtraChips = [
    ...causeChips,
    ...folderChips,
    ...placeChips,
  ].filter((chip) => chip.props.on);
  const hidden = causes.length + folders.length + places.length;
  const grouping = allFolders.length > 0 || (large && allPlaces.length > 1);

  return (
    <section aria-label={t("Fleet", "Le parc")} className="flex flex-col gap-3">
      {large ? (
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative flex h-[34px] min-w-[200px] flex-1 items-center md:max-w-[320px]">
            <Search
              className="icon pointer-events-none absolute left-2.5 size-3.5 text-fg-3"
              aria-hidden="true"
            />
            <span className="sr-only">
              {t("Search for a NAS", "Rechercher un NAS")}
            </span>
            <input
              ref={search}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setQuery("");
              }}
              placeholder={t(
                "Search for a NAS, a place, a model",
                "Rechercher un NAS, un lieu, un modèle",
              )}
              className="h-full w-full rounded-[8px] bg-surface pr-8 pl-8 text-small shadow-[var(--control)] outline-none placeholder:text-fg-3 focus:shadow-[0_0_0_3px_color-mix(in_srgb,var(--accent)_30%,transparent)] max-md:text-lead"
            />
            {query ? null : (
              <span className="kbd pointer-events-none absolute right-2 max-md:hidden">
                /
              </span>
            )}
          </label>
          <fieldset className="seg m-0">
            <legend className="sr-only">{t("Layout", "Présentation")}</legend>
            <button
              type="button"
              className="seg-b gap-1.5"
              aria-current={view === "list"}
              onClick={() => update({ view: null })}
            >
              <LayoutList className="size-3.5" aria-hidden="true" />
              {t("List", "Liste")}
            </button>
            <button
              type="button"
              className="seg-b gap-1.5"
              aria-current={view === "columns"}
              onClick={() => update({ view: "columns" })}
            >
              <Columns3 className="size-3.5" aria-hidden="true" />
              {t("Columns", "Colonnes")}
            </button>
          </fieldset>
          <label className="flex items-center gap-1.5 text-small text-fg-2">
            <ArrowDownUp
              className="size-4 text-fg-3 md:hidden"
              aria-hidden="true"
            />
            <span className="max-md:sr-only">{t("Sort by", "Trier par")}</span>
            <select
              value={sort}
              onChange={(e) =>
                update({
                  sort: e.target.value === "state" ? null : e.target.value,
                  order: null,
                })
              }
              className="btn appearance-none pr-3 font-normal"
            >
              {SORTS.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label[lang]}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : null}

      {/* Les états du parc, qui se cumulent ; le reste (cause, groupe, lieu) se range derrière
          « Filtres » dans un grand parc. Un filtre actif reste toujours à vue. */}
      {allChip || large || grouping ? (
        <div className="flex flex-wrap items-center gap-2">
          {allChip}
          {allChip ? stateChips : null}
          {large && extraChips.length ? (
            <button
              type="button"
              className="btn"
              aria-expanded={showFilters}
              aria-controls="fleet-filters"
              onClick={() => setShowFilters((v) => !v)}
            >
              <ListFilter className="size-4" aria-hidden="true" />
              {t("Filters", "Filtres")}
              {hidden ? <span className="pill b-off">{hidden}</span> : null}
            </button>
          ) : null}
          {showFilters ? null : activeExtraChips}
          {grouping ? (
            <span className="ml-auto flex gap-2">
              {allFolders.length ? (
                <button
                  type="button"
                  className="btn"
                  aria-pressed={byFolder}
                  onClick={() => update({ group: byFolder ? null : "folder" })}
                >
                  <Folder className="size-3.5" aria-hidden="true" />
                  {t("By group", "Par groupe")}
                </button>
              ) : null}
              {large && allPlaces.length > 1 ? (
                <button
                  type="button"
                  className="btn"
                  aria-pressed={byPlace}
                  onClick={() => update({ group: byPlace ? null : "place" })}
                >
                  <MapPin className="size-3.5" aria-hidden="true" />
                  {t("By place", "Par lieu")}
                </button>
              ) : null}
            </span>
          ) : null}
          {filtered ? (
            <button
              type="button"
              className="inline-flex items-center gap-1 text-small text-[var(--accent-text)]"
              onClick={() => {
                setQuery("");
                update({
                  q: null,
                  state: null,
                  cause: null,
                  place: null,
                  folder: null,
                });
              }}
            >
              <X className="size-3" aria-hidden="true" />
              {t(
                `${shown.length} of ${items.length}, show all`,
                `${shown.length} sur ${items.length}, tout afficher`,
              )}
            </button>
          ) : null}
        </div>
      ) : null}
      {large && showFilters ? (
        <div id="fleet-filters" className="flex flex-wrap items-center gap-2">
          {extraChips}
        </div>
      ) : null}

      {shown.length === 0 ? (
        <div className="card flex flex-col items-center gap-2 px-6 py-12 text-center">
          <p className="m-0 font-semibold">
            {t("No NAS matches.", "Aucun NAS ne correspond.")}
          </p>
          <p className="meta m-0">
            {t(
              "Remove a filter or change the search.",
              "Retirez un filtre ou changez la recherche.",
            )}
          </p>
        </div>
      ) : view === "columns" ? (
        <Columns items={shown} />
      ) : byPlace || byFolder ? (
        <Grouped
          sections={
            byFolder ? folderGroups(shown, lang) : placeGroups(shown, lang)
          }
        />
      ) : (
        <div className="card overflow-clip">
          <Rows items={shown} />
        </div>
      )}
    </section>
  );
}

function FilterChip({
  on,
  onClick,
  label,
  children,
}: {
  on: boolean;
  onClick: () => void;
  label?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      className="chip"
      aria-pressed={on}
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/** Un NAS par ligne : sa façade, son problème principal, sa place libre, ses deux constantes. */
function Rows({ items }: { items: BoardItem[] }) {
  const lang = useLocale();
  return (
    <ul className="m-0 list-none p-0">
      {items.map((i) => (
        <li
          key={i.id}
          className="row !p-0 [contain-intrinsic-size:auto_104px] [content-visibility:auto]"
        >
          <Link
            href={nasHref(i.id)}
            className="grid w-full grid-cols-[72px_minmax(0,1fr)] items-center gap-x-4 gap-y-3 px-[18px] py-4 text-fg hover:bg-[var(--hover)] hover:no-underline active:bg-[color-mix(in_srgb,var(--text)_8%,transparent)] md:grid-cols-[96px_minmax(0,1fr)_minmax(150px,220px)] md:gap-x-6 md:px-6 md:py-5 xl:grid-cols-[96px_minmax(0,1fr)_240px_112px]"
          >
            <Drawing item={i} />
            <Story item={i} />
            <Space item={i} className="max-md:col-start-2" />
            <span className="hidden flex-col gap-1 text-right text-small text-fg-3 xl:flex">
              {i.group === "unreachable" ? null : (
                <>
                  {i.cpu === null ? null : (
                    <span>
                      <span className="text-fg-2 tabular-nums">
                        {formatPct(i.cpu, lang)}
                      </span>{" "}
                      {tr(lang, { en: "processor", fr: "processeur" })}
                    </span>
                  )}
                  {i.temp === null ? null : (
                    <span className="text-fg-2 tabular-nums">
                      {formatTemp(i.temp, lang)}
                    </span>
                  )}
                </>
              )}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** La façade, à sa taille : un NAS à deux baies est plus étroit qu'un NAS à huit. */
function Drawing({ item: i }: { item: BoardItem }) {
  return (
    <span className="grid place-items-center self-center">
      <NasFront
        front={i.front}
        label={i.frontLabel}
        className={cn(
          "h-auto max-h-[56px] max-w-full",
          i.front.rack ? "w-full" : "w-auto md:max-h-[64px]",
          i.group === "unreachable" && "opacity-55",
        )}
      />
    </span>
  );
}

function Story({ item: i }: { item: BoardItem }) {
  const lang = useLocale();
  const aside = [
    i.place,
    i.fictive ? tr(lang, { en: "fictitious", fr: "fictif" }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <span className="flex min-w-0 flex-col gap-1">
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        <span className="font-semibold text-lead tracking-[-0.01em] md:text-head">
          {i.name}
        </span>
        {aside ? <span className="meta">{aside}</span> : null}
      </span>
      <span className="flex items-baseline gap-2 text-body">
        <span
          className={cn("dot flex-none -translate-y-px", GROUP_DOT[i.group])}
          role="img"
          aria-label={i.stateLabel}
          title={i.stateLabel}
        />
        <span className="min-w-0">{i.trouble}</span>
      </span>
      {i.more || i.busy ? (
        <span className="meta">
          {i.more}
          {i.more && i.busy ? " · " : null}
          {i.busy ? (
            <span className="text-[var(--accent-text)]">{i.busy}</span>
          ) : null}
        </span>
      ) : null}
    </span>
  );
}

/** Le volume le plus rempli : la place qui reste, la jauge, le pourcentage. */
function Space({
  item: i,
  className,
}: {
  item: BoardItem;
  className?: string;
}) {
  const lang = useLocale();
  if (i.volume === null)
    return (
      <span className={cn("meta", className)}>
        {i.group === "unreachable"
          ? null
          : tr(lang, { en: "No volume read", fr: "Aucun volume lu" })}
      </span>
    );
  return (
    <span className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <span className="flex items-baseline justify-between gap-3 text-small text-fg-2">
        <span className="font-semibold text-fg">
          {i.free || tr(lang, { en: "Fullest volume", fr: "Volume" })}
        </span>
        <span className="tabular-nums">{formatPct(i.volume, lang)}</span>
      </span>
      <span className="bar h-2" aria-hidden="true">
        <span
          className={`fill-${i.group === "unreachable" ? "ok" : i.volumeTone}`}
          style={{ width: `${Math.max(1, Math.min(100, i.volume))}%` }}
        />
      </span>
    </span>
  );
}

type Section = [title: string, items: BoardItem[]];

/** Par lieu : le lieu le plus mal en point d'abord. */
function placeGroups(items: BoardItem[], lang: Locale): Section[] {
  const byPlace = new Map<string, BoardItem[]>();
  for (const i of items) {
    const key = i.place || tr(lang, { en: "No place", fr: "Sans lieu" });
    byPlace.set(key, [...(byPlace.get(key) ?? []), i]);
  }
  return [...byPlace.entries()].sort(
    (a, b) =>
      Math.min(...a[1].map((i) => i.rank)) -
        Math.min(...b[1].map((i) => i.rank)) || a[0].localeCompare(b[0]),
  );
}

/** Par groupe : dans l'ordre choisi sur la page Groupes, puis les NAS sans groupe. */
function folderGroups(items: BoardItem[], lang: Locale): Section[] {
  return folderSections(items).map((s) => [
    s.folder?.name ?? tr(lang, { en: "No group", fr: "Sans groupe" }),
    s.items,
  ]);
}

/** Regroupé par groupe ou par lieu : les groupes tout verts se replient d'eux-mêmes. */
function Grouped({ sections }: { sections: Section[] }) {
  const lang = useLocale();
  return (
    <div className="flex flex-col gap-3">
      {sections.map(([title, items]) => {
        const allGreen = items.every((i) => i.group === "ok");
        return (
          <details
            key={title}
            open={!allGreen || sections.length === 1}
            className="card group overflow-clip"
          >
            <summary className="flex cursor-pointer list-none items-center gap-3 px-[18px] py-3 md:px-6 [&::-webkit-details-marker]:hidden">
              <ChevronDown
                className="size-4 -rotate-90 text-fg-3 transition-transform duration-200 group-open:rotate-0"
                aria-hidden="true"
              />
              <span className="font-semibold">{title}</span>
              <span className="meta">
                {items.length} NAS
                {allGreen
                  ? tr(lang, { en: ", all green", fr: ", tous verts" })
                  : ""}
              </span>
              <span className="ml-auto flex gap-2">
                {STATE_GROUPS.map((g) => {
                  const n = items.filter((i) => i.group === g.id).length;
                  return n ? (
                    <span
                      key={g.id}
                      className="meta flex items-center gap-1 tabular-nums"
                    >
                      <span
                        className={cn("dot", GROUP_DOT[g.id])}
                        aria-hidden="true"
                      />
                      <span className="sr-only">
                        {tr(lang, {
                          en: `${g.label.en}:`,
                          fr: `${g.label.fr} :`,
                        })}
                      </span>
                      {n}
                    </span>
                  ) : null;
                })}
              </span>
            </summary>
            <div className="border-border-2 border-t-[0.5px]">
              <Rows items={items} />
            </div>
          </details>
        );
      })}
    </div>
  );
}

/** Les colonnes (le « kanban ») d'un grand parc : une par groupe d'état, une carte par NAS. */
function Columns({ items }: { items: BoardItem[] }) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  return (
    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
      {STATE_GROUPS.map((g) => {
        const col = items.filter((i) => i.group === g.id);
        return (
          <section
            key={g.id}
            aria-label={t(
              `${g.label.en}: ${col.length} NAS`,
              `${g.label.fr} : ${col.length} NAS`,
            )}
            className="flex min-w-0 flex-col gap-2 rounded-[14px] bg-[var(--segmented)] p-2"
          >
            <h3 className="m-0 flex items-center gap-2 px-1.5 pt-1 font-semibold text-small">
              <span className={cn("dot", GROUP_DOT[g.id])} aria-hidden="true" />
              {g.label[lang]}
              <span className="meta font-normal tabular-nums">
                {col.length}
              </span>
            </h3>
            {col.length === 0 ? (
              <p className="meta m-0 px-1.5 pb-2">
                {t("No NAS.", "Aucun NAS.")}
              </p>
            ) : (
              col.map((i) => (
                <Link
                  key={i.id}
                  href={nasHref(i.id)}
                  className="card flex flex-col gap-3 p-4 text-fg transition-transform duration-100 hover:no-underline active:scale-[0.98] [contain-intrinsic-size:auto_150px] [content-visibility:auto]"
                >
                  <Story item={i} />
                  <Space item={i} />
                </Link>
              ))
            )}
          </section>
        );
      })}
    </div>
  );
}
