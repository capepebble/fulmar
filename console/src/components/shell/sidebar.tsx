"use client";

import {
  CircleAlert,
  LayoutGrid,
  LogOut,
  Monitor,
  Moon,
  Plus,
  Search,
  Settings,
  Smartphone,
  Sun,
} from "lucide-react";
import Link from "next/link";
import { useTheme } from "next-themes";
import { useEffect, useState } from "react";
import { signOut } from "@/app/[lang]/(acces)/actions";
import { tr } from "@/i18n";
import { switchLocale, useLocale, usePathname } from "@/i18n/client";
import { LOCALE_NAME, LOCALES, type Locale } from "@/i18n/locales";
import { folderSections } from "@/lib/fleet/folders";
import { sidebarMark } from "@/lib/fleet/state";
import { PRODUCT_NAME } from "@/lib/product";
import {
  type FleetEntry,
  useConsole,
  useFleet,
  useIssues,
} from "../console-provider";
import { useConnectPhone } from "../phones/phone-sheet";
import { PlanCard, type PlanSummary } from "../rights/plan";
import { Dot } from "../ui/dot";
import { LegalLine } from "./legal-line";
import { Logo } from "./logo";
import { FLEET_PAGES, nasHref, SETTINGS_LABEL, settingsHref } from "./nav";

const ICONS = {
  "/": LayoutGrid,
  "/issues": CircleAlert,
} as const;

function current(pathname: string, href: string): "page" | undefined {
  if (href === "/") return pathname === "/" ? "page" : undefined;
  return pathname === href || pathname.startsWith(`${href}/`)
    ? "page"
    : undefined;
}

/** Barre latérale, à la manière d'un Mac de 2026 : un panneau de verre qui flotte, le parc, les
 * NAS dans l'ordre de la liste (la pastille dit l'urgence, l'ordre reste stable pour la mémoire
 * des gestes), « + » pour en relier un, et un seul « Réglages » en bas. */
export function Sidebar({
  canSignOut = false,
  plan = null,
}: {
  canSignOut?: boolean;
  /** L'abonnement du hub ; null sans hub. */
  plan?: PlanSummary | null;
}) {
  const fleet = useFleet();
  const issues = useIssues();
  const pathname = usePathname();
  const { setPaletteOpen } = useConsole();
  const connectPhone = useConnectPhone();
  const lang = useLocale();
  // Des titres de groupe dès qu'un NAS est rangé ; sinon la liste reste d'un seul tenant.
  const sectioned = fleet.some((nas) => nas.folder);
  return (
    <aside className="sticky top-2 my-2 ml-2 hidden h-[calc(100dvh-16px)] w-[252px] flex-none flex-col gap-3.5 overflow-y-auto rounded-[20px] border-[0.5px] border-[var(--glass-edge)] bg-[var(--sidebar)] px-2.5 pt-4 pb-3 shadow-[var(--shadow-glass)] backdrop-blur-2xl backdrop-saturate-150 md:flex">
      <Link
        href="/"
        aria-label={tr(lang, {
          en: `${PRODUCT_NAME}, overview`,
          fr: `${PRODUCT_NAME}, vue d'ensemble`,
        })}
        className="flex items-center px-2.5 text-fg hover:no-underline"
      >
        <Logo className="h-[22px] w-auto" />
      </Link>
      <button
        type="button"
        className="btn w-full justify-start font-normal text-fg-3"
        onClick={() => setPaletteOpen(true)}
      >
        <Search className="icon" aria-hidden="true" />
        <span className="grow text-left">
          {tr(lang, { en: "Search", fr: "Rechercher" })}
        </span>
        <span className="kbd">⌘K</span>
      </button>
      {connectPhone ? (
        <button
          type="button"
          className="btn -mt-1.5 w-full justify-start"
          onClick={connectPhone}
        >
          <Smartphone
            className="icon text-[var(--accent-text)]"
            aria-hidden="true"
          />
          {tr(lang, { en: "Phone", fr: "Téléphone" })}
        </button>
      ) : null}
      <nav
        className="flex flex-col gap-0.5"
        aria-label={tr(lang, { en: "Fleet pages", fr: "Pages du parc" })}
      >
        <span className="side-h">{tr(lang, { en: "Fleet", fr: "Parc" })}</span>
        {FLEET_PAGES.map(({ href, label }) => {
          const Icon = ICONS[href];
          return (
            <Link
              key={href}
              href={href}
              className="nav-i"
              aria-current={current(pathname, href)}
            >
              <Icon className="icon" aria-hidden="true" />
              {label[lang]}
              {href === "/issues" && issues.length ? (
                <span className="count">{issues.length}</span>
              ) : null}
            </Link>
          );
        })}
      </nav>
      <nav className="flex flex-col gap-0.5" aria-label="NAS">
        <div className="flex items-center justify-between pr-1">
          <span className="side-h">NAS</span>
          <Link
            href="/nas/add"
            className="round"
            aria-label={tr(lang, { en: "Add a NAS", fr: "Ajouter un NAS" })}
            title={tr(lang, { en: "Add a NAS", fr: "Ajouter un NAS" })}
            aria-current={current(pathname, "/nas/add")}
          >
            <Plus className="icon" aria-hidden="true" />
          </Link>
        </div>
        {fleet.length ? null : (
          <Link href="/nas/add" className="nav-i text-[var(--accent-text)]">
            <Plus className="icon" aria-hidden="true" />
            {tr(lang, { en: "Link a first NAS", fr: "Relier un premier NAS" })}
          </Link>
        )}
        {folderSections(fleet).map((section) => (
          <div key={section.key} className="flex flex-col gap-0.5">
            {sectioned ? (
              <div className="meta truncate px-2.5 pt-2 pb-0.5">
                {section.folder?.name ??
                  tr(lang, { en: "No group", fr: "Sans groupe" })}
              </div>
            ) : null}
            {section.items.map((nas) => (
              <Link
                key={nas.id}
                href={nasHref(nas.id)}
                className="nav-i"
                aria-current={
                  pathname === nasHref(nas.id) ||
                  pathname.startsWith(`${nasHref(nas.id)}/`)
                    ? "page"
                    : undefined
                }
              >
                <span className="flex w-4 justify-center">
                  <Dot state={nas.status} />
                </span>
                <span className="grow truncate">{nas.name}</span>
                <NasMark nas={nas} lang={lang} />
              </Link>
            ))}
          </div>
        ))}
      </nav>
      <div className="mt-auto flex flex-col gap-2.5">
        {plan ? <PlanCard plan={plan} /> : null}
        <div className="flex items-center gap-1 pr-1">
          <Link
            href={settingsHref()}
            className="nav-i grow"
            aria-current={current(pathname, settingsHref())}
          >
            <Settings className="icon" aria-hidden="true" />
            {SETTINGS_LABEL[lang]}
          </Link>
          {canSignOut ? (
            <form action={signOut}>
              <button
                type="submit"
                className="round"
                aria-label={tr(lang, { en: "Sign out", fr: "Se déconnecter" })}
                title={tr(lang, { en: "Sign out", fr: "Se déconnecter" })}
              >
                <LogOut className="icon" aria-hidden="true" />
              </button>
            </form>
          ) : null}
        </div>
        <LegalLine className="px-2.5 text-caption" />
      </div>
    </aside>
  );
}

const THEMES = [
  { value: "system", label: { en: "System", fr: "Système" }, Icon: Monitor },
  { value: "light", label: { en: "Light", fr: "Clair" }, Icon: Sun },
  { value: "dark", label: { en: "Dark", fr: "Sombre" }, Icon: Moon },
] as const;

/** Thème : celui du système, ou un choix manuel. `labels` : avec les mots (Réglages). */
export function ThemeChoice({ labels = false }: { labels?: boolean }) {
  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  const lang = useLocale();
  useEffect(() => setMounted(true), []);
  return (
    <fieldset className="seg m-0 self-start">
      <legend className="sr-only">
        {tr(lang, { en: "Theme", fr: "Thème" })}
      </legend>
      {THEMES.map(({ value, label: names, Icon }) => {
        const label = names[lang];
        return (
          <button
            key={value}
            type="button"
            aria-pressed={mounted ? theme === value : undefined}
            aria-current={mounted && theme === value ? "true" : undefined}
            className="seg-b gap-1.5"
            onClick={() => setTheme(value)}
            title={label}
          >
            <Icon className="size-3.5" aria-hidden="true" />
            <span className={labels ? undefined : "sr-only"}>{label}</span>
          </button>
        );
      })}
    </fieldset>
  );
}

/** Langue de la console : retenue par un cookie, la page se recharge dans la langue choisie.
 * `labels` : le nom de la langue en entier (Réglages). */
export function LanguageChoice({ labels = false }: { labels?: boolean }) {
  const lang = useLocale();
  return (
    <fieldset className="seg m-0 self-start">
      <legend className="sr-only">
        {tr(lang, { en: "Language", fr: "Langue" })}
      </legend>
      {LOCALES.map((code) => (
        <button
          key={code}
          type="button"
          lang={code}
          aria-pressed={code === lang}
          aria-current={code === lang ? "true" : undefined}
          className={
            labels ? "seg-b" : "seg-b px-2 font-medium text-caption uppercase"
          }
          title={LOCALE_NAME[code]}
          onClick={() => code !== lang && switchLocale(code)}
        >
          {labels ? LOCALE_NAME[code] : code}
          {labels ? null : (
            <span className="sr-only"> {LOCALE_NAME[code]}</span>
          )}
        </button>
      ))}
    </fieldset>
  );
}

export function SidebarSkeleton() {
  return (
    <aside className="sticky top-2 my-2 ml-2 hidden h-[calc(100dvh-16px)] w-[252px] flex-none rounded-[20px] border-[0.5px] border-[var(--glass-edge)] bg-[var(--sidebar)] shadow-[var(--shadow-glass)] md:block" />
  );
}

/** À droite du nom : le nombre de points à traiter d'un NAS lu, ou un mot s'il ne l'est pas. */
function NasMark({ nas, lang }: { nas: FleetEntry; lang: Locale }) {
  const mark = sidebarMark(nas.status, nas.issues);
  if (!mark) return null;
  if (mark.kind === "count") return <span className="count">{mark.n}</span>;
  return (
    <span className="meta shrink-0 text-caption">
      {mark.word === "waiting"
        ? tr(lang, { en: "waiting", fr: "en attente" })
        : tr(lang, { en: "offline", fr: "hors ligne" })}
    </span>
  );
}
