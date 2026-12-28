"use client";

import {
  CircleAlert,
  LayoutGrid,
  Plus,
  RefreshCw,
  Search,
  Server,
  Settings,
  Smartphone,
  X,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { tr } from "@/i18n";
import { useLocale, usePathname } from "@/i18n/client";
import { NAS_STATE_LABEL } from "@/lib/fleet/state";
import { cn } from "@/lib/format";
import { PRODUCT_NAME } from "@/lib/product";
import { useConsole, useFleet, useIssues } from "../console-provider";
import { useConnectPhone } from "../phones/phone-sheet";
import { PlanChip, type PlanSummary } from "../rights/plan";
import { Dot } from "../ui/dot";
import { Logo } from "./logo";
import { nasHref, SETTINGS_LABEL, settingsHref } from "./nav";

/** Téléphone : en-tête collant (nom, Relire) et barre d'onglets sous le pouce. */
export function MobileBars({ plan = null }: { plan?: PlanSummary | null }) {
  const fleet = useFleet();
  const issues = useIssues();
  const pathname = usePathname();
  const { reload, reading, setPaletteOpen } = useConsole();
  const connectPhone = useConnectPhone();
  const [listOpen, setListOpen] = useState(false);

  // Changer de page referme la liste des NAS.
  // biome-ignore lint/correctness/useExhaustiveDependencies: on réagit à la seule adresse.
  useEffect(() => setListOpen(false), [pathname]);

  const onNas = pathname.startsWith("/nas/");
  const lang = useLocale();
  return (
    <>
      <header className="sticky top-0 z-20 flex items-center justify-between border-border border-b-[0.5px] bg-[var(--blur)] px-4 pt-3 pb-2.5 backdrop-blur-xl backdrop-saturate-150 md:hidden">
        <Link
          href="/"
          aria-label={tr(lang, {
            en: `${PRODUCT_NAME}, overview`,
            fr: `${PRODUCT_NAME}, vue d'ensemble`,
          })}
          className="flex items-center text-fg hover:no-underline"
        >
          <Logo className="h-[22px] w-auto" />
        </Link>
        <span className="flex items-center gap-1">
          {plan ? <PlanChip plan={plan} /> : null}
          {connectPhone ? (
            <button
              type="button"
              aria-label={tr(lang, {
                en: "Connect a phone",
                fr: "Connecter un téléphone",
              })}
              onClick={connectPhone}
              className="flex size-11 items-center justify-center rounded-full text-[var(--accent-text)] transition-transform active:scale-90"
            >
              <Smartphone className="icon size-5" aria-hidden="true" />
            </button>
          ) : null}
          <Link
            href={settingsHref()}
            aria-label={SETTINGS_LABEL[lang]}
            aria-current={pathname.startsWith("/settings") ? "page" : undefined}
            className="flex size-11 items-center justify-center rounded-full text-fg-3 transition-transform active:scale-90 aria-[current=page]:text-[var(--accent-text)]"
          >
            <Settings className="icon size-5" aria-hidden="true" />
          </Link>
          <button
            type="button"
            aria-label={tr(lang, { en: "Read again", fr: "Relire" })}
            onClick={reload}
            disabled={reading}
            className="flex size-11 items-center justify-center rounded-full text-[var(--accent-text)] active:scale-90 transition-transform"
          >
            <RefreshCw
              className={cn("icon size-5", reading && "animate-spin")}
              aria-hidden="true"
            />
          </button>
        </span>
      </header>

      {listOpen ? (
        <div className="fixed inset-0 z-30 md:hidden">
          <button
            type="button"
            aria-label={tr(lang, {
              en: "Close the NAS list",
              fr: "Fermer la liste des NAS",
            })}
            className="absolute inset-0 bg-black/30"
            onClick={() => setListOpen(false)}
          />
          <section
            className="absolute inset-x-0 bottom-0 max-h-[75dvh] overflow-y-auto rounded-t-[22px] border-[0.5px] border-[var(--glass-edge)] bg-[var(--glass-strong)] pb-[calc(env(safe-area-inset-bottom)+92px)] shadow-[var(--shadow-pop)] backdrop-blur-2xl backdrop-saturate-150"
            aria-labelledby="mobile-nas"
          >
            <div className="flex items-center justify-between px-4 pt-4 pb-2">
              <h2 className="h2" id="mobile-nas">
                NAS
              </h2>
              <button
                type="button"
                aria-label={tr(lang, { en: "Close", fr: "Fermer" })}
                className="flex size-11 items-center justify-center text-fg-3"
                onClick={() => setListOpen(false)}
              >
                <X className="icon size-5" aria-hidden="true" />
              </button>
            </div>
            {fleet.map((nas) => (
              <Link
                key={nas.id}
                href={nasHref(nas.id)}
                className="flex min-h-[52px] items-center gap-3 border-border border-t px-4 text-fg hover:no-underline"
              >
                <Dot state={nas.status} />
                <span className="grow truncate font-medium">{nas.name}</span>
                <span className="meta">
                  {NAS_STATE_LABEL[nas.status][lang]}
                </span>
              </Link>
            ))}
            <Link
              href="/nas/add"
              className="flex min-h-[52px] items-center gap-3 border-border border-t px-4 font-medium text-[var(--accent-text)] hover:no-underline"
            >
              <Plus className="icon size-4" aria-hidden="true" />
              {tr(lang, { en: "Add a NAS", fr: "Ajouter un NAS" })}
            </Link>
          </section>
        </div>
      ) : null}

      <nav
        aria-label={tr(lang, { en: "Navigation", fr: "Navigation" })}
        className="fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+8px)] z-40 flex rounded-full border-[0.5px] border-[var(--glass-edge)] bg-[var(--sidebar)] px-2 py-1 shadow-[var(--shadow-glass)] backdrop-blur-2xl backdrop-saturate-150 md:hidden"
      >
        <Link
          href="/"
          className="tabbar-i"
          aria-current={pathname === "/" ? "page" : undefined}
        >
          <LayoutGrid className="icon size-5" aria-hidden="true" />
          {tr(lang, { en: "Fleet", fr: "Parc" })}
        </Link>
        <Link
          href="/issues"
          className="tabbar-i"
          aria-current={pathname.startsWith("/issues") ? "page" : undefined}
        >
          <span className="relative">
            <CircleAlert className="icon size-5" aria-hidden="true" />
            {issues.length ? (
              <span className="-top-1.5 -right-2.5 absolute rounded-full bg-crit-bg px-1 font-semibold text-caption text-crit-text leading-[15px]">
                {issues.length}
              </span>
            ) : null}
          </span>
          {tr(lang, { en: "To do", fr: "À faire" })}
        </Link>
        <button
          type="button"
          className="tabbar-i"
          aria-current={onNas ? "page" : undefined}
          aria-expanded={listOpen}
          onClick={() => setListOpen((open) => !open)}
        >
          <Server className="icon size-5" aria-hidden="true" />
          NAS
        </button>
        <button
          type="button"
          className="tabbar-i"
          onClick={() => setPaletteOpen(true)}
        >
          <Search className="icon size-5" aria-hidden="true" />
          {tr(lang, { en: "Search", fr: "Chercher" })}
        </button>
      </nav>
    </>
  );
}

export function MobileBarsSkeleton() {
  return (
    <header className="sticky top-0 z-20 h-[69px] border-border border-b bg-[var(--blur)] md:hidden" />
  );
}
