// Navigation de la console : pages du parc, onglets d'un NAS, réglages (refonte du 2026-12-16 :
// ce qu'on lit d'un côté, ce qu'on règle de l'autre, chaque chose à un seul endroit).

import type { Texts } from "@/i18n";

export const FLEET_PAGES: readonly {
  href: "/" | "/issues" | "/backups" | "/updates" | "/reports";
  label: Texts;
}[] = [
  { href: "/", label: { en: "Overview", fr: "Vue d'ensemble" } },
  { href: "/issues", label: { en: "To handle", fr: "À traiter" } },
  { href: "/backups", label: { en: "Backups", fr: "Sauvegardes" } },
  { href: "/updates", label: { en: "Updates", fr: "Mises à jour" } },
  { href: "/reports", label: { en: "Reports", fr: "Bilans" } },
];

/** Les onglets d'un NAS : ce qu'on y lit. Ce qui le règle vit dans ses réglages. */
export const NAS_SECTIONS: readonly { slug: string; label: Texts }[] = [
  { slug: "", label: { en: "Overview", fr: "Synthèse" } },
  { slug: "checks", label: { en: "Checks", fr: "Points" } },
  { slug: "storage", label: { en: "Storage", fr: "Stockage" } },
  { slug: "backups", label: { en: "Backups", fr: "Sauvegardes" } },
  { slug: "security", label: { en: "Security", fr: "Sécurité" } },
  { slug: "activity", label: { en: "Activity", fr: "Activité" } },
  { slug: "system", label: { en: "System", fr: "Système" } },
];

export const SETTINGS_LABEL: Texts = { en: "Settings", fr: "Réglages" };

/** Les réglages de la console, comme ceux d'un Mac : une page par sujet. */
export const SETTINGS_PAGES: readonly {
  slug: "" | "security" | "actions" | "groups";
  label: Texts;
  /** Ce qu'on y trouve, pour la palette et le sommaire. */
  hint: Texts;
}[] = [
  {
    slug: "",
    label: { en: "General", fr: "Général" },
    hint: {
      en: "Appearance, language, about",
      fr: "Apparence, langue, à propos",
    },
  },
  {
    slug: "security",
    label: { en: "Sign-in & security", fr: "Connexion et sécurité" },
    hint: {
      en: "Passkeys, password, lock, sign out",
      fr: "Clés d'accès, mot de passe, verrou, déconnexion",
    },
  },
  {
    slug: "actions",
    label: { en: "Actions", fr: "Actions" },
    hint: {
      en: "Plan, signing key, NAS allowed to act",
      fr: "Abonnement, clé qui signe, NAS autorisés à agir",
    },
  },
  {
    slug: "groups",
    label: { en: "Groups", fr: "Groupes" },
    hint: {
      en: "Sort your NAS by client or site",
      fr: "Ranger vos NAS par client ou par site",
    },
  },
];

export function settingsHref(slug = ""): string {
  return `/settings${slug ? `/${slug}` : ""}`;
}

export function nasHref(id: string, slug = ""): string {
  return `/nas/${id}${slug ? `/${slug}` : ""}`;
}

/** Les réglages d'un NAS : sa liaison, ses actions, ses téléphones ; `access` : qui le lit. */
export function nasSettingsHref(id: string, sub: "" | "access" = ""): string {
  return `${nasHref(id, "settings")}${sub ? `/${sub}` : ""}`;
}

/** Où mène un point : le contrôle sur la page du NAS, ou le NAS lui-même. */
export function issueHref(nasId: string, checkId: string | null): string {
  return checkId ? `${nasHref(nasId, "checks")}#${checkId}` : nasHref(nasId);
}

/** Les adresses d'avant la refonte et celles qui les remplacent, au format des redirections de
 * Next.js (next.config.ts les sert) : les liens gardés (favoris, notes, guides déjà lus)
 * continuent de mener quelque part. */
export const MOVED: readonly { source: string; destination: string }[] = [
  { source: "/account", destination: settingsHref("security") },
  { source: "/groups", destination: settingsHref("groups") },
  { source: "/nas/:nasId/access", destination: "/nas/:nasId/settings" },
  { source: "/nas/:nasId/phones", destination: "/nas/:nasId/settings" },
];

/** Où mène une ancienne adresse ; `null` : elle n'a pas bougé. */
export function movedTo(pathname: string): string | null {
  for (const { source, destination } of MOVED) {
    const shape = new RegExp(`^${source.replace(":nasId", "([^/]+)")}$`);
    const found = shape.exec(pathname);
    if (found) return destination.replace(":nasId", found[1] ?? "");
  }
  return null;
}
