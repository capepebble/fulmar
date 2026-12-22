"""« Pourquoi » et « Attention » de chaque contrôle (retour d'essai du 2026-12-21 : les « que
faire » disaient quoi et où, jamais pourquoi ni ce qui peut casser).

`WHY` : pourquoi le contrôle compte, en une phrase ; un par contrôle (un essai le tient).
`CAUTION` : ce qui peut casser en suivant le conseil, seulement quand c'est vrai.
Le conseil lui-même (« que faire ») reste dans la fiche du contrôle. Rendus seulement quand le
contrôle n'est pas au vert.
"""

from __future__ import annotations

from nas_agent.i18n import Text

WHY: dict[str, Text] = {
    "system.reachable": Text(
        fr="Un NAS muet n'est plus surveillé : une panne ou un disque qui lâche passent inaperçus.",
        en="A silent NAS is no longer watched: an outage or a failing disk goes unnoticed.",
    ),
    "system.releveur": Text(
        fr="Une tâche d'une version précédente fonctionne, mais ne reçoit pas les nouveautés de "
        "Fulmar, ni ses corrections.",
        en="A task from an earlier version works, but misses Fulmar's new features and fixes.",
    ),
    "system.cpu": Text(
        fr="Un processeur saturé ralentit tout : partages, sauvegardes, applications.",
        en="A saturated processor slows everything down: shares, backups, apps.",
    ),
    "system.memory": Text(
        fr="Sans mémoire libre, le NAS écrit sur ses disques pour compenser : tout ralentit et les "
        "disques s'usent.",
        en="Short of memory, the NAS swaps to its disks: everything slows down and the disks wear.",
    ),
    "system.temperature": Text(
        fr="La chaleur use les disques bien plus vite et peut forcer un arrêt d'urgence.",
        en="Heat wears disks out much faster and can force an emergency shutdown.",
    ),
    "system.ntp": Text(
        fr="Une horloge fausse brouille les journaux, les planifications et les certificats.",
        en="A wrong clock garbles logs, schedules and certificates.",
    ),
    "updates.dsm": Text(
        fr="Les mises à jour de DSM ferment des failles connues, que les attaquants exploitent.",
        en="DSM updates close known flaws, which attackers exploit.",
    ),
    "updates.packages": Text(
        fr="Un paquet en retard garde ses failles et ses bogues corrigés depuis.",
        en="An outdated package keeps flaws and bugs that have since been fixed.",
    ),
    "updates.reboot": Text(
        fr="Une mise à jour installée ne protège qu'après le redémarrage.",
        en="An installed update only protects once the NAS has restarted.",
    ),
    "updates.advisories": Text(
        fr="Synology a publié ces failles : elles sont connues de tous, attaquants compris.",
        en="Synology has published these flaws: everyone knows them, attackers included.",
    ),
    "updates.lifecycle": Text(
        fr="Un modèle que Synology ne suit plus ne reçoit plus de correctifs de sécurité.",
        en="A model Synology no longer supports gets no more security fixes.",
    ),
    "accounts.admin_two_factor": Text(
        fr="Un mot de passe d'administrateur volé suffit à tout effacer ; la double "
        "authentification l'en empêche.",
        en="A stolen administrator password is enough to wipe everything; two-factor "
        "authentication stops that.",
    ),
    "accounts.builtin_admin": Text(
        fr="« admin » est le premier nom que les robots essaient : le désactiver leur retire une "
        "porte.",
        en="“admin” is the first name robots try: disabling it closes one door.",
    ),
    "accounts.guest": Text(
        fr="Le compte « guest » ouvre des dossiers sans mot de passe.",
        en="The “guest” account opens folders without a password.",
    ),
    "accounts.password_policy": Text(
        fr="Des mots de passe courts ou courants se devinent en quelques heures.",
        en="Short or common passwords are guessed within hours.",
    ),
    "accounts.protection": Text(
        fr="La protection des comptes bloque un compte assailli de mauvais mots de passe.",
        en="Account protection locks an account under a flood of wrong passwords.",
    ),
    "access.ssh": Text(
        fr="SSH donne la main sur le système : ouvert sans besoin, c'est une porte de plus.",
        en="SSH gives control of the system: open without need, it is one more door.",
    ),
    "access.telnet": Text(
        fr="Telnet transmet les mots de passe en clair, lisibles par quiconque écoute le réseau.",
        en="Telnet sends passwords in clear text, readable by anyone listening on the network.",
    ),
    "access.firewall": Text(
        fr="Sans pare-feu, chaque service ouvert répond à qui le demande.",
        en="Without a firewall, every open service answers whoever asks.",
    ),
    "access.auto_block": Text(
        fr="Le blocage automatique arrête les robots qui essaient des mots de passe à la chaîne.",
        en="Auto block stops robots that try passwords one after another.",
    ),
    "access.quickconnect": Text(
        fr="QuickConnect rend DSM joignable depuis Internet par les relais de Synology.",
        en="QuickConnect makes DSM reachable from the Internet through Synology's relays.",
    ),
    "access.smb1": Text(
        fr="SMB1 est le protocole par lequel les rançongiciels WannaCry et NotPetya se sont "
        "propagés.",
        en="SMB1 is the protocol through which the WannaCry and NotPetya ransomware spread.",
    ),
    "access.cleartext": Text(
        fr="Ces services transmettent mots de passe et données en clair sur le réseau.",
        en="These services send passwords and data in clear text over the network.",
    ),
    "access.https": Text(
        fr="Sans HTTPS, le mot de passe de DSM traverse le réseau en clair.",
        en="Without HTTPS, the DSM password crosses the network in clear text.",
    ),
    "access.logins": Text(
        fr="Des échecs en série, c'est souvent quelqu'un qui cherche un mot de passe.",
        en="A series of failures is often someone guessing a password.",
    ),
    "certificates.validity": Text(
        fr="Un certificat expiré fait afficher des alertes aux navigateurs et peut couper les "
        "applications et la messagerie.",
        en="An expired certificate makes browsers show warnings and can break apps and mail.",
    ),
    "backup.tasks": Text(
        fr="Le RAID n'est pas une sauvegarde : un vol, une erreur ou un rançongiciel "
        "emportent tout.",
        en="RAID is not a backup: a theft, a mistake or ransomware takes everything.",
    ),
    "backup.recent_success": Text(
        fr="Une sauvegarde qui ne réussit plus laisse les données sans copie récente.",
        en="A backup that no longer succeeds leaves the data without a recent copy.",
    ),
    "backup.last_result": Text(
        fr="Une tâche en erreur ne sauvegarde pas, souvent en silence.",
        en="A task in error does not back up, often silently.",
    ),
    "backup.integrity": Text(
        fr="Seule la vérification d'intégrité dit qu'une sauvegarde se restaurera vraiment.",
        en="Only an integrity check tells that a backup will really restore.",
    ),
    "backup.offsite": Text(
        fr="Un vol, un incendie ou un rançongiciel emportent le NAS et les copies qui sont dessus.",
        en="A theft, a fire or ransomware take the NAS and the copies on it.",
    ),
    "backup.coverage": Text(
        fr="Un dossier hors de toute tâche n'a aucune copie : perdu avec le NAS.",
        en="A folder outside every task has no copy: it is lost with the NAS.",
    ),
    "backup.vault_received": Text(
        fr="Une copie qui ne reçoit plus rien veut souvent dire que le NAS qui l'envoie s'est "
        "tu : ce NAS-là ne peut plus vous le dire.",
        en="A copy that receives nothing any more often means the NAS sending it went silent: "
        "that NAS can no longer tell you.",
    ),
    "backup.encryption": Text(
        fr="Une copie hors du NAS non chiffrée est lisible par qui détient le stockage.",
        en="An unencrypted copy off the NAS can be read by whoever holds the storage.",
    ),
    "backup.abb_devices": Text(
        fr="Un poste qui ne se sauvegarde plus perd tout à sa première panne.",
        en="A computer that no longer backs up loses everything at its first failure.",
    ),
    "backup.cloud_accounts": Text(
        fr="Microsoft et Google ne gardent pas tout : une suppression ou un rançongiciel y passent "
        "aussi.",
        en="Microsoft and Google do not keep everything: a deletion or ransomware reaches them "
        "too.",
    ),
    "backup.abb_offsite": Text(
        fr="Les sauvegardes des postes ne sont que sur le NAS : une panne du NAS les emporte.",
        en="The computers' backups live only on the NAS: a NAS failure takes them away.",
    ),
    "storage.volume_usage": Text(
        fr="Un volume plein bloque les écritures, les sauvegardes et parfois DSM lui-même.",
        en="A full volume blocks writes, backups and sometimes DSM itself.",
    ),
    "storage.disks": Text(
        fr="Un disque en panne laisse le groupe sans protection : une seconde panne perd les "
        "données.",
        en="A failed disk leaves the pool unprotected: a second failure loses the data.",
    ),
    "storage.pools": Text(
        fr="Un groupe dégradé n'a plus de marge : une panne de plus et les données sont perdues.",
        en="A degraded pool has no margin left: one more failure and the data is lost.",
    ),
    "storage.disk_wear": Text(
        fr="Ces signes annoncent souvent la panne : le remplacer avant évite une reconstruction "
        "dans l'urgence.",
        en="These signs often come before a failure: replacing it first avoids a rebuild in a "
        "hurry.",
    ),
    "storage.smart_tests": Text(
        fr="Les tests S.M.A.R.T. voient l'usure d'un disque avant qu'il ne lâche.",
        en="S.M.A.R.T. tests see a disk's wear before it fails.",
    ),
    "storage.scrubbing": Text(
        fr="Le nettoyage des données trouve et répare les données abîmées sans bruit.",
        en="Data scrubbing finds and repairs data that decays silently.",
    ),
    "storage.redundancy": Text(
        fr="Sans redondance, la panne d'un seul disque perd tout le volume.",
        en="Without redundancy, one failing disk loses the whole volume.",
    ),
    "containers.state": Text(
        fr="Un conteneur arrêté ou qui redémarre en boucle ne rend plus son service.",
        en="A stopped or restarting container no longer provides its service.",
    ),
    "ups.configured": Text(
        fr="Une coupure de courant sans onduleur peut abîmer les données en cours d'écriture.",
        en="A power cut without a UPS can damage data being written.",
    ),
    "security_advisor.critical": Text(
        fr="Synology juge ces points critiques pour la sécurité du NAS.",
        en="Synology rates these items as critical for the NAS's security.",
    ),
    "shares.encrypted_mounted": Text(
        fr="Un dossier chiffré non monté est fermé : ni les utilisateurs, ni les applis, ni "
        "les sauvegardes qui le comprennent n'y ont accès. Après un redémarrage, DSM le laisse "
        "fermé s'il ne se monte pas seul.",
        en="An encrypted folder that is not mounted is closed: users, apps and the backups that "
        "include it cannot reach it. After a restart, DSM leaves it closed unless it mounts "
        "itself.",
    ),
    "shares.recycle_bin": Text(
        fr="La corbeille rattrape une suppression par erreur, sans restauration.",
        en="The recycle bin catches a deletion by mistake, without a restore.",
    ),
    "shares.snapshots": Text(
        fr="Un instantané se restaure en minutes après un rançongiciel ou une suppression.",
        en="A snapshot restores in minutes after ransomware or a deletion.",
    ),
    "shares.file_activity": Text(
        fr="Des suppressions en masse sont souvent le signe d'un rançongiciel en action.",
        en="Mass deletions are often the sign of ransomware at work.",
    ),
}

CAUTION: dict[str, Text] = {
    "updates.dsm": Text(
        fr="Le NAS redémarre : une dizaine de minutes sans partages ni services. Sauvegarde "
        "d'abord, à une heure calme.",
        en="The NAS restarts: about ten minutes without shares or services. Back up first, at a "
        "quiet time.",
    ),
    "updates.packages": Text(
        fr="Chaque paquet mis à jour redémarre : une brève coupure de son service.",
        en="Each updated package restarts: a short break in its service.",
    ),
    "updates.reboot": Text(
        fr="Pendant le redémarrage, plus de partages ni de services pendant quelques minutes.",
        en="During the restart, no shares or services for a few minutes.",
    ),
    "updates.advisories": Text(
        fr="Une mise à jour de DSM redémarre le NAS : une dizaine de minutes sans service.",
        en="A DSM update restarts the NAS: about ten minutes without service.",
    ),
    "accounts.admin_two_factor": Text(
        fr="Avant d'imposer la double authentification, chaque administrateur doit l'avoir "
        "configurée sur son téléphone, sinon il ne pourra plus ouvrir DSM.",
        en="Before enforcing it, each administrator must have set it up on their phone, or they "
        "can no longer sign in to DSM.",
    ),
    "accounts.builtin_admin": Text(
        fr="Vérifier d'abord qu'un autre compte administrateur fonctionne, en vous y connectant.",
        en="First check that another administrator account works, by signing in with it.",
    ),
    "accounts.password_policy": Text(
        fr="La règle vaut au prochain changement de mot de passe : les mots de passe actuels "
        "restent valables.",
        en="The rule applies at the next password change: current passwords keep working.",
    ),
    "access.ssh": Text(
        fr="Ce qui passe par SSH s'arrête : sauvegardes rsync, scripts, votre propre accès en "
        "ligne de commande.",
        en="Whatever goes through SSH stops: rsync backups, scripts, your own command-line access.",
    ),
    "access.firewall": Text(
        fr="Un profil mal fait vous enferme dehors : autorisez d'abord votre réseau et les ports "
        "de DSM, et testez depuis un autre appareil avant de fermer votre session.",
        en="A wrong profile locks you out: allow your own network and DSM's ports first, and test "
        "from another device before closing your session.",
    ),
    "access.auto_block": Text(
        fr="Un utilisateur qui se trompe de mot de passe peut être bloqué : ajoutez vos réseaux de "
        "confiance à la liste d'autorisation.",
        en="A user who mistypes a password can be blocked: add your trusted networks to the allow "
        "list.",
    ),
    "access.quickconnect": Text(
        fr="Les applis de Synology qui passent par QuickConnect (téléphone, accès à distance) ne "
        "se connecteront plus.",
        en="Synology apps that go through QuickConnect (phone, remote access) will no longer "
        "connect.",
    ),
    "access.smb1": Text(
        fr="Les appareils très anciens (scanners, imprimantes, lecteurs multimédias, Windows XP) "
        "ne pourront plus écrire sur le NAS.",
        en="Very old devices (scanners, printers, media players, Windows XP) can no longer write "
        "to the NAS.",
    ),
    "access.cleartext": Text(
        fr="Les appareils et scripts qui utilisent ces services sont à régler sur leur version "
        "chiffrée.",
        en="Devices and scripts that use these services must be set to their encrypted version.",
    ),
    "access.https": Text(
        fr="Les favoris en http:// sont redirigés ; une appli réglée sur le port 5000 est à passer "
        "sur 5001.",
        en="http:// bookmarks are redirected; an app set to port 5000 must move to 5001.",
    ),
    "certificates.validity": Text(
        fr="Après le remplacement, vérifiez que chaque service (DSM, messagerie, VPN) utilise le "
        "nouveau certificat.",
        en="After replacing it, check that each service (DSM, mail, VPN) uses the new certificate.",
    ),
    "backup.encryption": Text(
        fr="Gardez la clé de chiffrement hors du NAS : sans elle, la sauvegarde ne se restaure "
        "plus.",
        en="Keep the encryption key off the NAS: without it, the backup can no longer be restored.",
    ),
    "storage.disks": Text(
        fr="Retirez le bon disque : vérifiez son numéro de baie dans le Gestionnaire de stockage. "
        "La réparation dure des heures, le NAS est plus lent pendant ce temps.",
        en="Pull the right disk: check its bay number in Storage Manager. The repair takes hours, "
        "and the NAS is slower meanwhile.",
    ),
    "storage.pools": Text(
        fr="La réparation dure des heures et ralentit le NAS ; ne retirez aucun autre disque "
        "pendant ce temps.",
        en="The repair takes hours and slows the NAS down; pull no other disk meanwhile.",
    ),
    "storage.disk_wear": Text(
        fr="Remplacer un disque lance une reconstruction de plusieurs heures : faites-le à une "
        "heure calme, sauvegarde à jour.",
        en="Replacing a disk starts a rebuild of several hours: do it at a quiet time, with an "
        "up-to-date backup.",
    ),
    "storage.smart_tests": Text(
        fr="Un test étendu ralentit les disques pendant des heures : planifiez-le la nuit.",
        en="An extended test slows the disks down for hours: schedule it at night.",
    ),
    "storage.scrubbing": Text(
        fr="Le nettoyage ralentit le NAS pendant qu'il tourne : planifiez-le la nuit ou le "
        "week-end.",
        en="Scrubbing slows the NAS down while it runs: schedule it at night or at the weekend.",
    ),
    "storage.redundancy": Text(
        fr="La conversion peut durer longtemps ; gardez une sauvegarde hors du NAS d'ici là.",
        en="The conversion can take a long time; keep a backup off the NAS until then.",
    ),
    "shares.encrypted_mounted": Text(
        fr="Le montage automatique garde la clé sur le NAS ou sur une clé USB branchée : un NAS "
        "volé s'ouvre alors tout seul. Contre le vol, gardez la clé hors du NAS et montez à la "
        "main ; un dossier laissé fermé exprès se range dans Ignorer.",
        en="Mounting at startup keeps the key on the NAS or on a plugged-in USB stick: a stolen "
        "NAS then opens by itself. Against theft, keep the key off the NAS and mount by hand; "
        "a folder kept closed on purpose goes to Ignore.",
    ),
    "shares.file_activity": Text(
        fr="Couper l'accès arrête aussi le travail légitime sur ce compte : prévenez son "
        "utilisateur.",
        en="Cutting access also stops legitimate work on that account: tell its user.",
    ),
}
