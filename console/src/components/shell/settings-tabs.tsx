"use client";

import { type TabItem, Tabs } from "@/components/ui/tabs";
import { tr } from "@/i18n";
import { useLocale } from "@/i18n/client";
import { SETTINGS_LABEL, SETTINGS_PAGES, settingsHref } from "./nav";

/** Les pages des réglages, en contrôle segmenté, comme les onglets d'un NAS. */
export function SettingsTabs() {
  const lang = useLocale();
  const items: TabItem[] = SETTINGS_PAGES.map((page) => ({
    href: settingsHref(page.slug),
    label: page.label[lang],
    exact: page.slug === "",
  }));
  return (
    <Tabs
      items={items}
      label={tr(lang, {
        en: `${SETTINGS_LABEL.en} pages`,
        fr: `Pages des ${SETTINGS_LABEL.fr.toLowerCase()}`,
      })}
    />
  );
}
