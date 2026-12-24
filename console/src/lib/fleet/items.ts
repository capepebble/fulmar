// Les éléments en cause, tels que le hub les donne, dits en mots : DSM écrit un résultat ou une
// règle par son code (« failed_checking », « ruleDB.Terminal.SSH.sshPortCheck »). Traduits à
// l'affichage seulement : le hub garde ses codes, dont dépendent les pauses en cours.

import { type Locale, type Texts, tr } from "@/i18n";

// Derniers résultats de Hyper Backup, tels que DSM les code.
export const LAST_RESULT: Record<string, Texts> = {
  failed: { en: "backup failed", fr: "échec de la sauvegarde" },
  failed_checking: {
    en: "check before backup failed (destination missing, full or write-protected)",
    fr: "échec de la vérification avant sauvegarde (destination absente, pleine ou protégée en écriture)",
  },
  partial: { en: "partial backup", fr: "sauvegarde partielle" },
  cancel: { en: "backup canceled", fr: "sauvegarde annulée" },
  suspend: { en: "backup paused", fr: "sauvegarde en pause" },
  version_delete_failed: {
    en: "old versions could not be deleted",
    fr: "échec de la suppression d’anciennes versions",
  },
  discard_failed: {
    en: "cleanup after the backup failed",
    fr: "échec du nettoyage après la sauvegarde",
  },
  canceled: { en: "backup canceled", fr: "sauvegarde annulée" },
  cancelled: { en: "backup canceled", fr: "sauvegarde annulée" },
  suspended: { en: "backup suspended", fr: "sauvegarde suspendue" },
};

/** Règles du Conseiller de sécurité, reconnues à leur identifiant ; la première qui convient. Liste
 * relevée sur DSM 7.4 le 2026-12-24 (`/usr/syno/share/securityscan/ruleDB`). */
const ADVISOR_RULE: [string, Texts][] = [
  [
    "domainAdminPermCheck",
    {
      en: "Domain administrators’ rights",
      fr: "Droits des administrateurs du domaine",
    },
  ],
  [
    "domainSigningCheck",
    {
      en: "Unsigned domain connection",
      fr: "Connexion au domaine sans signature",
    },
  ],
  [
    "anonymousBindCheck",
    {
      en: "LDAP server open without an account",
      fr: "Serveur LDAP ouvert sans compte",
    },
  ],
  [
    "LDAP.disable_admin",
    {
      en: "LDAP “admin” account active",
      fr: "Compte « admin » de l’annuaire LDAP actif",
    },
  ],
  [
    "encryptionCheck",
    {
      en: "Unencrypted LDAP connection",
      fr: "Connexion LDAP sans chiffrement",
    },
  ],
  [
    "ftpAnonymousCheck",
    { en: "FTP open without an account", fr: "FTP ouvert sans compte" },
  ],
  [
    "ftpEnableCheck",
    { en: "Unencrypted FTP on", fr: "FTP sans chiffrement actif" },
  ],
  [
    "ftpUnixPermCheck",
    {
      en: "FTP: default UNIX permissions on",
      fr: "FTP : autorisations UNIX par défaut actives",
    },
  ],
  ["tftpEnableCheck", { en: "TFTP on", fr: "TFTP actif" }],
  [
    "logFileCheck",
    {
      en: "Permissions of the log files",
      fr: "Autorisations des fichiers journaux",
    },
  ],
  ["smbV3Check", { en: "SMB3 not allowed", fr: "SMB3 non autorisé" }],
  [
    "smbWideLinkCheck",
    {
      en: "SMB: links out of shared folders allowed",
      fr: "SMB : liens hors des dossiers partagés autorisés",
    },
  ],
  ["webdavHttpCheck", { en: "WebDAV without HTTPS", fr: "WebDAV sans HTTPS" }],
  [
    "binaryCheck",
    { en: "System files altered", fr: "Fichiers du système modifiés" },
  ],
  [
    "lock3dCheck",
    { en: "Traces of malware", fr: "Traces d’un logiciel malveillant" },
  ],
  [
    "Binary.optware",
    { en: "Traces of malware", fr: "Traces d’un logiciel malveillant" },
  ],
  [
    "ownerCheck",
    {
      en: "Owner of the system files",
      fr: "Propriétaire des fichiers du système",
    },
  ],
  [
    "xmrig",
    { en: "Cryptocurrency miner found", fr: "Mineur de cryptomonnaie trouvé" },
  ],
  [
    "crontabCheck",
    { en: "Suspicious scheduled task", fr: "Tâche planifiée suspecte" },
  ],
  [
    "profileCheck",
    { en: "Suspicious startup file", fr: "Fichier de démarrage suspect" },
  ],
  [
    "rcFileCheck",
    { en: "Suspicious startup file", fr: "Fichier de démarrage suspect" },
  ],
  [
    "HTTPCompression",
    { en: "HTTP compression on", fr: "Compression HTTP active" },
  ],
  [
    "httpsEnableCheck",
    { en: "HTTP not redirected to HTTPS", fr: "HTTP non redirigé vers HTTPS" },
  ],
  [
    "usePort5000Check",
    { en: "Default DSM port (5000)", fr: "Port de DSM par défaut (5000)" },
  ],
  [
    "usePort5001Check",
    { en: "Default DSM port (5001)", fr: "Port de DSM par défaut (5001)" },
  ],
  [
    "SecureChannel",
    { en: "Mail server without encryption", fr: "Messagerie sans chiffrement" },
  ],
  [
    "lanServicesExpose",
    {
      en: "Local network services open to the Internet",
      fr: "Services du réseau local ouverts sur Internet",
    },
  ],
  ["autoBlockEnableCheck", { en: "Auto block", fr: "Blocage automatique" }],
  [
    "CSRFCheck",
    {
      en: "Protection against cross-site attacks off",
      fr: "Protection contre les attaques intersites coupée",
    },
  ],
  [
    "FrameOptionCheck",
    {
      en: "DSM can be embedded in another site",
      fr: "DSM peut s’afficher dans un autre site",
    },
  ],
  [
    "skipIPCheck",
    {
      en: "Sign-in kept when the IP address changes",
      fr: "Session gardée quand l’adresse IP change",
    },
  ],
  ["firewall", { en: "Firewall", fr: "Pare-feu" }],
  [
    "wildcardIpAllowCheck",
    { en: "NFS open to every address", fr: "NFS ouvert à toutes les adresses" },
  ],
  [
    "snmpCommunityCheck",
    {
      en: "SNMP with a weak community name",
      fr: "SNMP avec un nom de communauté faible",
    },
  ],
  [
    "sshPortCheck",
    { en: "Default SSH port (22)", fr: "Port SSH par défaut (22)" },
  ],
  ["telnet", { en: "Telnet open", fr: "Telnet ouvert" }],
  ["check_latest_dsm", { en: "DSM not up to date", fr: "DSM pas à jour" }],
  [
    "check_update_regularly",
    {
      en: "DSM does not check for updates",
      fr: "DSM ne cherche pas ses mises à jour",
    },
  ],
  [
    "enable_notification",
    {
      en: "DSM update notifications",
      fr: "Notifications de mise à jour de DSM",
    },
  ],
  [
    "check_latest_pkg",
    { en: "Packages not up to date", fr: "Paquets pas à jour" },
  ],
  [
    "package_check_disabled",
    {
      en: "Packages do not check for updates",
      fr: "Les paquets ne cherchent pas leurs mises à jour",
    },
  ],
  [
    "check_dsm_username",
    { en: "Easily guessed account name", fr: "Nom de compte facile à deviner" },
  ],
  ["disable_guest", { en: "Guest account active", fr: "Compte invité actif" }],
  ["user_account_disabled", { en: "Unusual account", fr: "Compte inhabituel" }],
  [
    "check_home_acl",
    {
      en: "Permissions of the home folders",
      fr: "Autorisations des dossiers personnels",
    },
  ],
  [
    "check_password_strength",
    {
      en: "Password rules too weak",
      fr: "Règles des mots de passe trop faibles",
    },
  ],
  [
    "ldapPassCheck",
    { en: "Weak LDAP password", fr: "Mot de passe LDAP faible" },
  ],
  [
    "top50000StrengthCheck",
    { en: "Weak user password", fr: "Mot de passe d’utilisateur faible" },
  ],
  [
    "check_shadow_integrity",
    { en: "Password file altered", fr: "Fichier des mots de passe modifié" },
  ],
  ["admin", { en: "Administrator account", fr: "Compte administrateur" }],
];

export function ruleTitle(id: string, lang: Locale): string {
  const low = id.toLowerCase();
  for (const [part, label] of ADVISOR_RULE)
    if (low.includes(part.toLowerCase())) return label[lang];
  return id.split(".").pop() ?? id;
}

/** « Essai en échec : échec de la vérification avant sauvegarde… », « Port SSH par défaut (22) »,
 * ou l'élément tel quel quand il n'y a pas de code à traduire. */
export function readableItem(item: string, lang: Locale): string {
  if (/^ruleDB\./.test(item))
    return ruleTitle(item.replace(/\s*\([^)]*\)$/, ""), lang);
  const code = item.match(/^(.*?)\s?: ([a-z_]+)$/);
  const words = code ? LAST_RESULT[code[2]] : undefined;
  return code && words
    ? tr(lang, {
        en: `${code[1]}: ${words.en}`,
        fr: `${code[1]} : ${words.fr}`,
      })
    : item;
}
