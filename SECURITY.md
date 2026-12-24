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
| **The hub's disk, or a backup of its volumes** | The readings of every NAS kept on disk (states, checks, history of vitals: a map of each NAS's weak points; and the names and sizes of the folders you asked to have weighed, until you erase them), the secrets of the alert channels you set (SMTP password, ntfy token, webhook secret), the hub's own keys (the one that approves a program update on a NAS whose text has no passkey, the one that opens what your NAS send through the relay, and your plan's key), and the console's files below. | Any way into a NAS: there is no DSM account, password or session anywhere. The key that approves updates only opens the way to a newer program that Cape Pebble signed. Accounts, connections and logs read for the attack checks stay in memory, never on disk. Token and NAS secrets are kept as hashes. |
| **The running hub** (an attacker inside the container) | All of the above, live, including accounts and connections; they can show false states in the console and silence an alert. On a NAS whose text allows folder sizes to be read, they can ask for the names and sizes of the folders of any shared folder, and the names of its 50 largest files. | Any command on a NAS: each task runs only the closed list of reads written in its pasted text, nothing the hub answers, and changes its program only for a newer one signed by Cape Pebble, plus your passkey when its text has one. The content of any file: weighing folders opens none. |
| **The console, to hand you a text to paste** (the running console, or the person who controls it) | A text of their own, pasted by you into a task that runs as root: this is the one path from Fulmar to a NAS. | Nothing, if you check before pasting: the program fingerprint is the same on every NAS of a version, the console shows it, `nas-agent releveur check <file>` computes it again from the text, and `nas-agent releveur show` prints the commented program. Compare it with the fingerprint published for the version, on [fulmar.watch/en/verify](https://fulmar.watch/en/verify), which computes it in your browser. The fingerprint leaves out the values specific to each NAS: check them too (the page shows them), the deposit address, or the right program would send your readings to someone else, and the allowed actions and passkeys, or a key of theirs could sign orders on that NAS. |
| **The console's files** (`console-data` volume) | The session key, which signs sign-in cookies: a console session, so everything the console reads. The password's scrypt hash, to guess offline. The console and deposit certificates' private keys, to impersonate them on your network. | Engaging actions with a forged session alone: the console's lock asks for a passkey or the password first. |
| **A browser left open, or a sign-in cookie** | Everything the console reads. | With the lock on (the default), preparing a link text, removing a NAS, pairing or forgetting a phone, managing passkeys or turning the lock off: each asks for Touch ID, Face ID, a security key or the console's password. Adding a passkey asks even with the lock off. |
| **A tool's token** (MCP or API) | The reads it was given, on one NAS, through the console's port; personal data (accounts, connections) only with `personal:read`. Every call goes to that NAS's chained log. | Any order: a token has no passkey, and only the console's own token may even submit a signed order. It is revoked with `token revoke`. |
| **The engine (hub and console), its files or its backups, at any time after a text is pasted** | Everything the engine reads. | Any write to a NAS: a NAS runs only orders signed by a passkey written in its own text, for the actions that text allows, checked by the NAS itself (signature, action, NAS, ten-minute window, used once even if the NAS clock is moved back). Each order also leaves a line in DSM's Log Center, which the engine cannot erase. |
| **The console, and your signature obtained by tricking you** (the page shows one order and has you sign another) | One of the actions the NAS's text allows, on a NAS that allows it: update DSM or packages to the version Synology offers, restart a container, close SSH or Telnet, or open SSH for four hours at most: coming in still takes an administrator account of the NAS, and whoever came in stays in until their session ends, as with SSH opened in DSM. If the text allows changing rights from the console, one more right from this list, which only counts after 24 hours on the NAS and then takes another signature to be used; the hub can keep its own alert quiet, not the line in DSM's Log Center. | Files, accounts, any free command. The order still shows in DSM's Log Center. The Fulmar app, which will show the order itself before you sign, closes this gap. |
| **The engine, at the very moment you prepare a NAS's text** | It writes the text: another program (anything, as root, on that NAS), or a key of its own with every action, even if you allowed none. | Nothing, if you check the text before pasting it: the program fingerprint against the published one, and the allowed actions and passkeys, shown in clear on the verify page (the console shows the first sixteen characters of each of your passkeys). A key slipped in also shows at its first use, in DSM's Log Center. |
| **Your Apple account** | If your passkey is synced through iCloud Keychain: the passkey, so orders, if they also hold the console. | With a security key, which is not synced, nothing. |
| **A position on your local network** | Nothing in clear: the console and the deposit address are HTTPS only, and each task pins the deposit certificate's fingerprint. The console's own certificate is checked once, by its fingerprint, at the first warning. | The readings or the console password, unless you accept a certificate warning other than the console's own. |
| **Someone on the Internet, if you published the deposit port (3420)** | Requests the hub refuses; the task programs, by their fingerprint; load on the machine. | Any reading, any order, any place in the fleet: there is no page and no password to guess, each NAS presents a 256-bit secret born on the NAS, and a NAS only joins with the one-time token of its text. |
| **Someone on the Internet, if you published the console (3410)** | Password attempts, five per device and twenty in all per quarter of an hour; and, by failing them, closing the password sign-in for a quarter of an hour. | With a passkey required to sign in (Settings › Sign-in & security), anything: the password alone opens nothing and confirms nothing, and a passkey has no attempt counter, so its owner always gets in. Do not publish the console without it. |
| **Cape Pebble's relay, for a NAS linked through it** (an attacker inside it) | See that a box is in use, when and how much; hold back or drop readings and answers, so that a NAS looks silent or an order waits. | Read, change or forge a reading, an order or an update: each deposit is sealed for your hub's key (signed by the hub key written in the NAS's text), each answer is signed by that key and sealed for the NAS, and serves once. Replay an old reading: each NAS numbers the runs of its program inside the sealed deposit, and the hub refuses anything from an earlier run or an earlier count. |
| **Cape Pebble, the publisher** | The next version, if you pull it: Fulmar never updates itself. A new task program runs on a NAS only if it is signed by our publication key and you accepted it in your console (one click; Touch ID when the NAS's text has passkeys), and never an older one. Our key alone cannot reach a NAS: it also needs your engine, and your passkey where the text has one. With Personal or Pro, the actions program too: it comes from us, signed by our publication key, kept offline. | A path to your NAS outside that. Without a plan, the engine opens no connection to us; with one, it asks our relay once a day for the token of the day, sending only the licence number and the NAS's random numbers; the answer also gives the latest published version, so the console can tell you about it. The engine's code is public (AGPL-3.0) and its images are built in the open, with signed provenance; the actions program is not public, but it is in clear on your NAS, readable on request for an audit, and its fingerprint is published. |
| **Cape Pebble's licence relay** (an attacker inside it) | Tokens for anyone (actions without paying), or no more tokens (actions stop after fourteen days). The licence numbers, the engines' names, the NAS's random numbers, and the accounts' emails. | Any program on your NAS: an engine serves only an actions program signed by the publication key, which never sits on a server. Any reading of your NAS, any order: an order still needs one of your passkeys, written in the NAS's text. |

What is not covered yet, said plainly:

- **The task runs as root** on each NAS, like any boot-up task of DSM. The free program uses only Python's standard library; the actions program (Personal or Pro) also uses, to verify signed orders and the token of the day, the cryptography library DSM already ships. No outside person has reviewed either yet.
- **The actions program is not in this repository.** Who has it can read it on their NAS; anyone can ask us for it for an audit; its fingerprint is published on the verify page.
- **A lost passkey** is refused at once by the engine, and its waiting orders are cancelled; for the NAS to refuse it even against a compromised engine, paste their text again.
- **A DSM update that fails** (a power cut during it) is the same risk as an update started in DSM.
- **The hub gathers the readings of every NAS.** For whoever manages the NAS of several clients, it is the map of their weak points: install it on a machine few people can reach, with an encrypted disk, and treat its backups the same way.
- **On a NAS, Docker hides each device's address** behind the gateway of the project's network (its `docker-proxy` relay): the limit of attempts per device becomes one limit for all, and a token's `--cidr` cannot tell devices apart there. On another machine running Docker, the real addresses come through.
- **No penetration test** has been run.

## Supply chain

A library you trust can be hijacked: a stolen maintainer account publishes a poisoned version, and every product that updates the next day ships it. What Fulmar does about it:

- **Every dependency is locked with its hash** (`uv.lock`, `pnpm-lock.yaml`), and builds install exactly the lock (`uv sync --frozen`, `pnpm install --frozen-lockfile`): nothing is resolved at build time.
- **Nothing new enters before it is seven days old.** uv (`exclude-newer`) and pnpm (`minimumReleaseAge`) never pick a version published in the last seven days, and Dependabot waits as long before proposing new Actions or base images. Hijacked releases are usually spotted and pulled within hours or days.
- **No install scripts.** pnpm runs no dependency's install script unless it is listed, and the console lists none. pnpm also refuses a version that carries less provenance than the ones before it, the trace of a stolen publishing account.
- **Few dependencies where it matters.** The program that runs as root on each NAS installs none: Python's standard library, and, to verify signed orders, the cryptography library already in DSM. The agent has eight direct dependencies (the eighth, `cryptography`, verifies the same signatures). The console's HTTPS front has none.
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
