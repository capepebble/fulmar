// Navigation de la console : le parc, « À faire », les onglets d'un NAS, les réglages (conception
// 2026-12-21-console-un-endroit : un endroit par question ; avant, chaque sujet en double, au parc
// et au NAS). Les anciennes pages du parc (Sauvegardes, Mises à jour) répondent encore à leur
// adresse, sans lien qui y mène.

import type { Texts } from "@/i18n";

export const FLEET_PAGES: readonly {
  href: "/" | "/issues";
  label: Texts;
}[] = [
  { href: "/", label: { en: "Fleet", fr: "Parc" } },
  { href: "/issues", label: { en: "To do", fr: "À faire" } },
];

/** Les onglets d'un NAS, les constantes d'abord (comme Beszel), puis ce qu'il y a à faire
 * (`lib/fleet/sections.ts` donne leur adresse). Ce qui règle le NAS vit dans ses réglages. */
export const NAS_SECTIONS: readonly {
  slug:
    | "vitals"
    | "todo"
    | "storage"
    | "backups"
    | "security"
    | "system"
    | "activity"
    | "checks";
  label: Texts;
}[] = [
  { slug: "vitals", label: { en: "Vitals", fr: "Constantes" } },
  { slug: "todo", label: { en: "To do", fr: "À faire" } },
  { slug: "storage", label: { en: "Storage", fr: "Stockage" } },
  { slug: "backups", label: { en: "Backups", fr: "Sauvegardes" } },
  { slug: "security", label: { en: "Security", fr: "Sécurité" } },
  { slug: "system", label: { en: "System", fr: "Système" } },
  { slug: "activity", label: { en: "Activity", fr: "Activité" } },
  { slug: "checks", label: { en: "Checks", fr: "Contrôles" } },
];

export const SETTINGS_LABEL: Texts = { en: "Settings", fr: "Réglages" };

/** Les réglages de la console, comme ceux d'un Mac : une page par sujet. */
export const SETTINGS_PAGES: readonly {
  slug: "" | "alerts" | "security" | "actions" | "groups";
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
    slug: "alerts",
    label: { en: "Alerts", fr: "Alertes" },
    hint: {
      en: "Email, phone, webhook, language of the messages",
      fr: "Courriel, téléphone, webhook, langue des messages",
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

/** Ce qui pèse dans un dossier partagé ; `folder` : un dossier du résultat, par son rang. */
export function shareHref(id: string, share: string, folder = 0): string {
  const page = nasHref(id, `storage/${encodeURIComponent(share)}`);
  return folder ? `${page}?d=${folder}` : page;
}

/** Les réglages d'un NAS : sa liaison, ses actions, ses téléphones ; `access` : qui le lit. */
export function nasSettingsHref(id: string, sub: "" | "access" = ""): string {
  return `${nasHref(id, "settings")}${sub ? `/${sub}` : ""}`;
}

/** Où mène un point : le contrôle dans l'onglet « Contrôles », ou le NAS lui-même. */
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
