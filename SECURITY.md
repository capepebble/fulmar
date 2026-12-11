# Security policy

Fulmar runs a task as root on each NAS you link to it, so we take reports seriously. It holds no DSM account and no DSM password.

## Reporting a vulnerability

Report it privately through GitHub: **Security**, **Report a vulnerability**, on this repository. Please include the version, what an attacker needs (network position, credentials) and what they gain. We acknowledge within three working days and keep you informed until a fix is released.

Do not open a public issue for a vulnerability.

## What we do with it

We fix it in a new release and publish a GitHub security advisory naming the affected and fixed versions.

If a vulnerability is actively exploited, or an incident affects the security of Fulmar, Cape Pebble reports it as EU Regulation 2024/2847 (Cyber Resilience Act) requires. The report goes through ENISA's single reporting platform: an early warning within 24 hours, a notification within 72 hours, then a final report. Users are told what to do without undue delay.

## Supported versions

The latest release only.

## Threat model: what each theft gives

Fulmar is the hub and its console on one machine, and a task on each NAS that reads it and sends its readings to the hub. The table says, for each thing someone could steal, what they get and what they still do not get. It is written by the authors of the code; no outside person has reviewed it yet.

| If someone gets… | They get | They do not get |
|---|---|---|
| **A NAS's "Fulmar" task** (its text, its secret in `/root/.fulmar/`) | They are already root on that NAS. With the secret, they can send the hub false readings for that NAS. | Anything on the other NAS, or on the hub beyond that NAS's readings. |
| **The hub's disk, or a backup of its volumes** | The readings of every NAS kept on disk (states, checks, history of vitals: a map of each NAS's weak points), the secrets of the alert channels you set (SMTP password, ntfy token, webhook secret), and the console's files below. | Any way into a NAS: there is no DSM account, password or session anywhere. Accounts, connections and logs read for the attack checks stay in memory, never on disk. Token and NAS secrets are kept as hashes. |
| **The running hub** (an attacker inside the container) | All of the above, live, including accounts and connections; they can show false states in the console and silence an alert. | Any command on a NAS: each task runs only the closed list of reads written in its pasted text, nothing the hub answers, and never updates itself. |
| **The console, to hand you a text to paste** (the running console, or the person who controls it) | A text of their own, pasted by you into a task that runs as root: this is the one path from Fulmar to a NAS. | Nothing, if you check before pasting: the program fingerprint is the same on every NAS of a version, the console shows it, `nas-agent releveur check <file>` computes it again from the text, and `nas-agent releveur show` prints the commented program. Compare it with the fingerprint published for the version, on [fulmar.watch/en/verify](https://fulmar.watch/en/verify), which computes it in your browser. The fingerprint leaves out the deposit address the text carries: check that address too (the page shows it), or the right program would send your readings to someone else. |
| **The console's files** (`console-data` volume) | The session key, which signs sign-in cookies: a console session, so everything the console reads. The password's scrypt hash, to guess offline. The console and deposit certificates' private keys, to impersonate them on your network. | Engaging actions with a forged session alone: the console's lock asks for a passkey or the password first. |
| **A browser left open, or a sign-in cookie** | Everything the console reads. | With the lock on (the default), preparing a link text, removing a NAS, pairing or forgetting a phone, managing passkeys or turning the lock off: each asks for Touch ID, Face ID, a security key or the console's password. Adding a passkey asks even with the lock off. |
| **A tool's token** (MCP or API) | The reads it was given, on one NAS, through the console's port; personal data (accounts, connections) only with `personal:read`. Every call goes to that NAS's chained log. | Any write: no token can write to a NAS. It is revoked with `token revoke`. |
| **A position on your local network** | Nothing in clear: the console and the deposit address are HTTPS only, and each task pins the deposit certificate's fingerprint. The console's own certificate is checked once, by its fingerprint, at the first warning. | The readings or the console password, unless you accept a certificate warning other than the console's own. |
| **Cape Pebble, the publisher** | The next version, if you pull it: Fulmar never updates itself, and a new task program reaches a NAS only when you paste a new text. | A path to your NAS outside that: the engine opens no connection to us. Its code is public (AGPL-3.0) and its images are built in the open, with signed provenance. |

What is not covered yet, said plainly:

- **The task runs as root** on each NAS, like any boot-up task of DSM. Its program is short and uses only Python's standard library, but no outside person has reviewed it.
- **The hub gathers the readings of every NAS.** For whoever manages the NAS of several clients, it is the map of their weak points: install it on a machine few people can reach, with an encrypted disk, and treat its backups the same way.
- **On a NAS, Docker hides each device's address** behind the gateway of the project's network (its `docker-proxy` relay): the limit of attempts per device becomes one limit for all, and a token's `--cidr` cannot tell devices apart there. On another machine running Docker, the real addresses come through.
- **No penetration test** has been run.

## Supply chain

A library you trust can be hijacked: a stolen maintainer account publishes a poisoned version, and every product that updates the next day ships it. What Fulmar does about it:

- **Every dependency is locked with its hash** (`uv.lock`, `pnpm-lock.yaml`), and builds install exactly the lock (`uv sync --frozen`, `pnpm install --frozen-lockfile`): nothing is resolved at build time.
- **Nothing new enters before it is seven days old.** uv (`exclude-newer`) and pnpm (`minimumReleaseAge`) never pick a version published in the last seven days, and Dependabot waits as long before proposing new Actions or base images. Hijacked releases are usually spotted and pulled within hours or days.
- **No install scripts.** pnpm runs no dependency's install script unless it is listed, and the console lists none. pnpm also refuses a version that carries less provenance than the ones before it, the trace of a stolen publishing account.
- **Few dependencies where it matters.** The program that runs as root on each NAS has none: only Python's standard library. The agent has seven direct dependencies. The console's HTTPS front has none.
- **Pinned build inputs.** GitHub Actions are pinned to a commit, base images to a digest, the package manager to its hash; workflows get read-only tokens by default.
- **Built in the open.** Release images are built by this repository's CI, with a bill of materials and a signed provenance attestation (below). Fulmar never updates itself: a new version runs only when you pull it.
- **Contained at run time.** Both containers run as an unprivileged user, on a read-only root, with every Linux capability dropped and no privilege escalation; only the console container publishes ports (the console and the deposit address), the hub none.

Known vulnerabilities in the locked dependencies are checked before each release and by GitHub's alerts on this repository.

## Checking an image

Every release image carries a software bill of materials and a build provenance attestation signed through GitHub. Check one before you trust it:

```sh
gh attestation verify oci://ghcr.io/capepebble/nas-agent:<version> --owner capepebble
gh attestation verify oci://ghcr.io/capepebble/nas-console:<version> --owner capepebble
```
