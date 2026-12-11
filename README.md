# Fulmar

Monitoring for all your Synology NAS. **Free, with no limit on NAS, open source (AGPL-3.0).** It runs at your place, on one of your NAS or any machine with Docker: no account, no cloud, and no DSM password, anywhere.

Fulmar reads your NAS around the clock and tells you plainly what is fine, what is not, and what to do about it. One NAS or a whole fleet, yours or your clients'.

## What it checks

48 checks, each with a clear verdict and what to do next:

- **Backups**: Hyper Backup and Active Backup for Business tasks, failures, staleness, the 3-2-1 rule.
- **Disks and storage**: failing or worn disks, pool health and redundancy, scrubbing, snapshots, when each volume will be full.
- **Security**: Synology security advisories that affect your DSM and packages, the end of life of your model, SSH and Telnet left open, firewall, HTTPS, two-factor for administrators, certificates, failed logins and unusual file activity.
- **Vitals**: CPU, memory, temperatures, with their history kept by the engine, at your place.
- **Fulmar itself**: whether the task on each NAS still runs this engine version's program.

## What it does

- **A console for the whole fleet**: one page for every NAS, then each NAS in detail. The engine, installed on one of your NAS or on another machine that runs Docker, follows all your NAS.
- **A NAS joins with a pasted text**: the console gives a text you paste into a boot-up task of the NAS's DSM. It reads the NAS and sends its readings to the engine. No account, no password, no package, no port opened on the NAS.
- **Groups**: sort your NAS by client, site or anything else.
- **Updates waiting**: DSM and packages behind Synology's catalog, NAS by NAS, and where to install them in DSM.
- **A monthly report** per NAS, group or fleet, printable to PDF.
- **Alerts** by email, ntfy or webhook, including when a NAS goes silent.
- **A lock on engaging actions**: removing a NAS, pairing or forgetting a phone and the like ask for Touch ID, Face ID, a security key or the console's password; reading never asks for anything.
- **Cards on the table**: the Access tab of each NAS shows how Fulmar reads it, what it reads, who uses it and where it connects, and how to cut it from DSM.
- **An API**: REST with OpenAPI, and an MCP server for AI assistants, per NAS, relayed by the console under `/api/` to tools holding a token (scoped, revocable), with a hash-chained call log.

## What it never does

- **It changes nothing in DSM.** The task on each NAS only reads, through a closed list of calls written in the pasted text, and runs nothing the engine answers. Fulmar tells you what it sees and where to act; you act.
- **It keeps no DSM password.** There is no DSM account for Fulmar at all.
- **Nothing is exposed to the Internet.** The console and the deposit address are published on your local network only.
- **Nothing leaves your network** except what you choose: the alerts you configure, and Synology's public security advisories, read from synology.com (this can be turned off).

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

Fulmar is free software under the GNU Affero General Public License v3.0, in [`LICENSE`](LICENSE). Contributions are welcome under a contributor license agreement.

Fulmar is published by Cape Pebble. It is an independent project, compatible with Synology NAS and not affiliated with Synology.
