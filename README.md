# Fulmar

Monitoring for all your Synology NAS. **Free, with no limit on NAS, open source (AGPL-3.0).** It runs at your place, on one of your NAS or any machine with Docker: no account, no cloud, and no DSM password, anywhere.

Fulmar reads your NAS around the clock and tells you plainly what is fine, what is not, and what to do about it. One NAS or a whole fleet, yours or your clients'.

<picture>
  <source srcset=".github/images/console-dark.webp" media="(prefers-color-scheme: dark)">
  <img src=".github/images/console-light.webp" width="1440" height="586" alt="The Fulmar console: four fictitious NAS, drawn, most urgent first; for each, its problem in plain words, its free space, its processor and temperature.">
</picture>

## What it checks

51 checks, each with a clear verdict and what to do next:

- **Backups**: Hyper Backup and Active Backup for Business tasks, failures, staleness, the 3-2-1 rule; on the receiving side, the copies Hyper Backup Vault receives.
- **Disks and storage**: failing or worn disks, pool health and redundancy, scrubbing, snapshots, encrypted folders left unmounted, when each volume will be full.
- **Security**: Synology security advisories that affect your DSM and packages, the end of life of your model, SSH and Telnet left open, firewall, HTTPS, two-factor for administrators, certificates, failed logins and unusual file activity.
- **Vitals**: CPU, memory, temperatures, with their history kept by the engine, at your place.
- **Fulmar itself**: whether the task on each NAS still runs this engine version's program.

## What it does

- **A console for the whole fleet**: one page for every NAS, then each NAS in detail. The engine, installed on one of your NAS or on another machine that runs Docker, follows all your NAS.
- **A NAS joins with a pasted text**: the console gives a text you paste into a boot-up task of the NAS's DSM. It reads the NAS and sends its readings to the engine. No account, no password, no package, no port opened on the NAS.
- **What takes up space**: open a shared folder and see its folders, heaviest first, down to the ones that matter. The NAS reads names and sizes at low priority, opens no file and deletes nothing. Off by default: each NAS allows it, or not.
- **Groups**: sort your NAS by client, site or anything else.
- **Updates waiting**: DSM and packages behind Synology's catalog, NAS by NAS, and where to install them in DSM; or, with Personal or Pro and where the NAS's text allows it, update them by a signed order, one gesture for several NAS.
- **Actions on a signed order** (Personal or Pro, per NAS): update DSM, update packages, restart a container, close SSH and Telnet, open SSH for a limited time (the NAS closes it by itself), each signed with your passkey and checked by the NAS itself. Seeing is free, forever; acting comes with a plan. The actions program is a separate module, not in this repository (see `SECURITY.md`).
- **A monthly report** per NAS, group or fleet, printable to PDF.
- **Alerts** by email, ntfy or webhook, including when a NAS goes silent.
- **Sign in with a passkey**, and require one if the console can be reached from outside: no password to guess, nobody can lock you out.
- **A lock on engaging actions**: removing a NAS, pairing or forgetting a phone and the like ask for Touch ID, Face ID, a security key or the console's password; reading never asks for anything.
- **Cards on the table**: the settings of each NAS show how Fulmar reads it, what it reads, who uses it and where it connects, and how to cut it from DSM.
- **An API**: REST with OpenAPI, and an MCP server for AI assistants, per NAS, relayed by the console under `/api/` to tools holding a token (scoped, revocable), with a hash-chained call log.

## What it never does

- **It writes nothing in DSM you did not sign.** By default the task on each NAS only reads, through a closed list of calls in its program. When you prepare a NAS's text, you may allow these actions, and no other: update DSM, update packages, restart a container, close SSH and Telnet, open SSH for four hours at most, and change its rights later without pasting (a right added that way waits 24 hours on the NAS). Each order is signed with your passkey (Touch ID, Face ID, a security key) and checked by the NAS itself, and leaves a line in DSM's Log Center. No account, no file, no free command.
- **It keeps no DSM password.** There is no DSM account for Fulmar at all.
- **Nothing is exposed to the Internet unless you choose to.** The console and the deposit address are published on your local network only. A NAS elsewhere joins through your VPN, through the Fulmar relay (Personal or Pro, nothing to open on either side), or through the deposit port alone, built to face anyone; the console can require a passkey to sign in.
- **Nothing leaves your network** except what you choose: the alerts you configure, Synology's public security advisories, read from synology.com (this can be turned off), and, with Personal or Pro, a daily request for the token of the day, carrying only the licence number and the NAS's random numbers.

## Install

You need, for the engine, DSM 7.2 or later and the Container Manager package, or any machine with Docker Compose (amd64 or arm64).

1. **A project**: in Container Manager, Project, Create, paste [`deploy/compose.yaml`](deploy/compose.yaml). Or, from a clone: `docker compose -f deploy/compose.yaml up -d`. It publishes the console (3410) and the deposit address (3420), HTTPS only.
2. **Open `https://<machine address>:3410`**: the console is served over HTTPS only, with its own certificate (your browser warns once; the fingerprint is in the console's log). Enter the installation code printed in the same log, then choose a password.
3. **Add a NAS**: give it a name, copy the text, and paste it in the NAS's DSM, Control Panel › Task Scheduler, a triggered task at boot-up, run as root. Run it once: the NAS appears in the console with its first reading.

The step-by-step guide, with what the task does, HTTPS, settings and day-to-day tasks, is in [`deploy/INSTALL.md`](deploy/INSTALL.md).

## On your phone

The Fulmar app for iPhone and Android is coming soon: alerts from anywhere without a VPN, the state of each NAS, and an alert when a NAS goes silent, end-to-end encrypted. Follow [fulmar.watch](https://fulmar.watch/?source=readme) to know when it lands.

## Remove Fulmar

On each NAS, delete the "Fulmar" task in DSM's Task Scheduler: it stops within a few minutes and erases its secret. Then stop and delete the `nas-agent` project. Nothing else stays on the NAS.

## Develop

The agent is written in Python and managed with [uv](https://docs.astral.sh/uv/); the console is a Next.js app managed with pnpm.

```bash
cd agent && uv run pytest                          # offline tests, on recorded DSM responses
cd console && pnpm install && pnpm dev --port 3410 # a demo fleet, no NAS needed
```

## License

Copyright © 2026 Cape Pebble, publisher and exclusive licensee of Fulmar's author. Fulmar is free software under the GNU Affero General Public License, version 3 only, in [`LICENSE`](LICENSE): you may use, study, change and share it under its terms, and whoever lets others use a changed version over a network must offer them its source. Contributions are welcome under a contributor license agreement, in [`CLA.md`](CLA.md). The actions program, which comes with Personal and Pro, is not part of this repository; its licence is, in [`ACTIONS-LICENSE.md`](ACTIONS-LICENSE.md): whoever holds it may read and audit it, running it takes a plan, and it becomes free software under the AGPL-3.0 if Cape Pebble stops issuing tokens.

Fulmar is published by Cape Pebble. It is an independent project, compatible with Synology NAS and not affiliated with Synology.
