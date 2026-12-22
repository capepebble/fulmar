import type { Locale, Texts } from "@/i18n";
import hubChecks from "./hub-checks.json";
import type { CategoryId, Check, Severity, Status } from "./types";

// Les contrôles de l'opération audit.checks, dans l'ordre et avec les mots de l'agent, dans les deux
// langues : `hub-checks.json` est écrit par `agent/tests/test_console_specs.py`, jamais à la main. Ils
// servent quand l'agent ne répond pas, et au parc fictif.

const CATEGORY_DEFS: { id: CategoryId; label: Texts; short: Texts }[] = [
  {
    id: "system",
    label: { en: "System", fr: "Système" },
    short: { en: "Sys.", fr: "Sys." },
  },
  {
    id: "updates",
    label: { en: "Updates", fr: "Mises à jour" },
    short: { en: "Upd.", fr: "Màj" },
  },
  {
    id: "accounts",
    label: { en: "Accounts", fr: "Comptes" },
    short: { en: "Accounts", fr: "Comptes" },
  },
  {
    id: "access",
    label: { en: "Access", fr: "Accès" },
    short: { en: "Access", fr: "Accès" },
  },
  {
    id: "certificates",
    label: { en: "Certificates", fr: "Certificats" },
    short: { en: "Cert.", fr: "Cert." },
  },
  {
    id: "backup",
    label: { en: "Backups", fr: "Sauvegardes" },
    short: { en: "Backup", fr: "Sauveg." },
  },
  {
    id: "storage",
    label: { en: "Storage", fr: "Stockage" },
    short: { en: "Stor.", fr: "Stock." },
  },
  {
    id: "containers",
    label: { en: "Containers", fr: "Conteneurs" },
    short: { en: "Cont.", fr: "Cont." },
  },
  {
    id: "ups",
    label: { en: "UPS", fr: "Onduleur" },
    short: { en: "UPS", fr: "Ond." },
  },
  {
    id: "security_advisor",
    label: { en: "Security Advisor", fr: "Security Advisor" },
    short: { en: "Advisor", fr: "Advisor" },
  },
  {
    id: "shares",
    label: { en: "Shares", fr: "Partages" },
    short: { en: "Shares", fr: "Part." },
  },
];

/** Les catégories dans leur ordre, avec leur nom. */
export function categories(lang: Locale): { id: CategoryId; label: string }[] {
  return CATEGORY_DEFS.map((c) => ({ id: c.id, label: c.label[lang] }));
}

export function categoryLabel(id: CategoryId, lang: Locale): string {
  return CATEGORY_DEFS.find((c) => c.id === id)?.label[lang] ?? id;
}

/** La fiche d'un contrôle, telle que l'agent l'écrit (`hub-checks.json`). */
interface HubCheck {
  id: string;
  severity: string;
  sources: string[];
  title: Texts;
  expected: Texts;
  advice: Texts;
  why: Texts | null;
  caution: Texts | null;
}

interface Spec {
  id: string;
  title: string;
  short: string;
  severity: Severity;
  expected: string;
  advice: string;
  why: string | null;
  caution: string | null;
  sources: string[];
}

/** Le libellé court de chaque contrôle, inscrit sous son module : le seul texte propre à la
 * console. Le reste vient de l'agent. */
const SHORT: Record<string, Texts> = {
  "system.reachable": { en: "Online", fr: "En ligne" },
  "system.releveur": { en: "Task", fr: "Tâche" },
  "system.cpu": { en: "CPU", fr: "Proc." },
  "system.memory": { en: "RAM", fr: "Mém." },
  "system.temperature": { en: "Temp.", fr: "Temp." },
  "system.ntp": { en: "Clock", fr: "Heure" },
  "updates.dsm": { en: "DSM", fr: "DSM" },
  "updates.packages": { en: "Packages", fr: "Paquets" },
  "updates.reboot": { en: "Restart", fr: "Redém." },
  "updates.advisories": { en: "Flaws", fr: "Failles" },
  "updates.lifecycle": { en: "Support", fr: "Suivi" },
  "accounts.admin_two_factor": { en: "2FA", fr: "2FA" },
  "accounts.builtin_admin": { en: "admin", fr: "admin" },
  "accounts.guest": { en: "guest", fr: "guest" },
  "accounts.password_policy": { en: "Passw.", fr: "Mots de p." },
  "accounts.protection": { en: "Lockout", fr: "Blocage" },
  "access.ssh": { en: "SSH", fr: "SSH" },
  "access.telnet": { en: "Telnet", fr: "Telnet" },
  "access.firewall": { en: "Firewall", fr: "Pare-feu" },
  "access.auto_block": { en: "Block", fr: "Blocage" },
  "access.quickconnect": { en: "QC", fr: "QC" },
  "access.smb1": { en: "SMB1", fr: "SMB1" },
  "access.cleartext": { en: "Clear", fr: "En clair" },
  "access.https": { en: "HTTPS", fr: "HTTPS" },
  "access.logins": { en: "Sign-ins", fr: "Connex." },
  "certificates.validity": { en: "Cert.", fr: "Certif." },
  "backup.tasks": { en: "Tasks", fr: "Tâches" },
  "backup.recent_success": { en: "Recent", fr: "Récente" },
  "backup.last_result": { en: "Errors", fr: "Erreurs" },
  "backup.integrity": { en: "Integrity", fr: "Intégrité" },
  "backup.offsite": { en: "Off-site", fr: "Ailleurs" },
  "backup.coverage": { en: "Folders", fr: "Dossiers" },
  "backup.encryption": { en: "Encrypt.", fr: "Chiffr." },
  "backup.vault_received": { en: "Received", fr: "Reçues" },
  "backup.abb_devices": { en: "Devices", fr: "Appareils" },
  "backup.cloud_accounts": { en: "M365", fr: "M365" },
  "backup.abb_offsite": { en: "ABB copy", fr: "Copie ABB" },
  "storage.volume_usage": { en: "Volumes", fr: "Volumes" },
  "storage.disks": { en: "Disks", fr: "Disques" },
  "storage.pools": { en: "Pools", fr: "Groupes" },
  "storage.disk_wear": { en: "Wear", fr: "Usure" },
  "storage.smart_tests": { en: "Tests", fr: "Tests" },
  "storage.scrubbing": { en: "Scrub", fr: "Nettoy." },
  "storage.redundancy": { en: "RAID", fr: "RAID" },
  "containers.state": { en: "Contain.", fr: "Conten." },
  "ups.configured": { en: "UPS", fr: "Onduleur" },
  "security_advisor.critical": { en: "Advisor", fr: "Advisor" },
  "shares.encrypted_mounted": { en: "Mounted", fr: "Montés" },
  "shares.recycle_bin": { en: "Bin", fr: "Corbeille" },
  "shares.snapshots": { en: "Snapsh.", fr: "Instant." },
  "shares.file_activity": { en: "Deletions", fr: "Suppr." },
};

const BY_LANG = new Map<Locale, Spec[]>();

/** Les contrôles dans une langue, dans l'ordre de l'agent. */
export function specs(lang: Locale): Spec[] {
  let list = BY_LANG.get(lang);
  if (!list) {
    list = (hubChecks as HubCheck[]).map((d) => ({
      id: d.id,
      title: d.title[lang],
      short: SHORT[d.id]?.[lang] ?? d.title[lang],
      severity: d.severity as Severity,
      expected: d.expected[lang],
      advice: d.advice[lang],
      why: d.why?.[lang] ?? null,
      caution: d.caution?.[lang] ?? null,
      sources: d.sources,
    }));
    BY_LANG.set(lang, list);
  }
  return list;
}

export type Verdicts = Record<string, [Status, string, string[]?]>;

/** Assemble les contrôles d'un NAS à partir de ses verdicts. */
export function buildChecks(verdicts: Verdicts, lang: Locale): Check[] {
  return specs(lang).map((spec) => {
    const verdict = verdicts[spec.id];
    if (!verdict) throw new Error(`Verdict manquant : ${spec.id}`);
    const [status, observed, items = []] = verdict;
    const shown = status === "failed" || status === "warning";
    return {
      ...spec,
      category: spec.id.split(".")[0] as CategoryId,
      status,
      observed,
      items,
      advice: status === "ok" ? null : spec.advice,
      why: shown ? spec.why : null,
      caution: shown ? spec.caution : null,
    };
  });
}
