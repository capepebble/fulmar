# Install Fulmar, on a Synology NAS or elsewhere

The engine is the hub (it receives the readings of your NAS and judges them) and the console (it shows what the hub sees), in a single project. It connects to no DSM and keeps no password: each NAS is linked by a text the console gives you, pasted into a boot-up task of its DSM. Nothing is exposed to the Internet: the console is read on your local network, or through the remote access you already have.

The engine runs on a NAS with DSM 7.2 or later and the Container Manager package, or on another machine of your network that runs Docker and Docker Compose (a mini PC, a server…), amd64 or arm64.

## 1. The project

**On a NAS**, in Container Manager: **Project**, **Create**, name `nas-agent`, path `/volume1/docker/nas-agent`, source "Create docker-compose.yml", and paste [`compose.yaml`](compose.yaml).

**On another machine**, from a clone of the repository:

```
docker compose -f deploy/compose.yaml up -d
```

The project pulls its images from `ghcr.io/capepebble` and creates two containers (`agent`, the hub; `console`), a private network and four volumes. It publishes two ports, HTTPS only: **3410** for the console, **3420** for the deposit address, where each NAS sends its readings. If a firewall is active on the machine (DSM's, for example), open both ports to the local network.

To build the images from the repository instead of pulling them: `docker compose -f deploy/compose.yaml -f deploy/compose.build.yaml up -d --build`.

## 2. First start

Open `https://<machine address>:3410` (an `http://` address redirects there).

1. **Get past the browser warning.** The console created its own certificate at first start, like DSM on its port 5001: the browser does not know it and warns ("Your connection is not private"). Compare the SHA-256 fingerprint it shows with the one in the console's log ("Console certificate SHA-256"), then proceed. Firefox and Safari remember your choice; Chrome may ask again after a few days. To stop seeing it: HTTPS section.
2. **Enter the installation code**, written in the console's log (Container Manager, Project, `nas-agent`, Log; or `docker compose logs console`). It proves you administer the machine: without it, any device on the network could take the console before you.
3. **Choose the console's password**, at least 12 characters: it is the engine's only password.

The fleet opens, empty.

## 3. Link a NAS

In the console, **Add a NAS**:

1. A name, a place if you like, and **the deposit address**: the engine's machine as the NAS reaches it, followed by port 3420. It is filled in from the address you open the console with; change it if the NAS reaches the machine by another name or address.
2. **Prepare the text**: the console shows the text to paste, its size (DSM accepts 8,192 characters) and its expiry. It holds a one-time joining token, valid for 24 hours, for this NAS only: do not share it. Copy it.
3. In the NAS's DSM: **Control Panel › Task Scheduler › Create › Triggered Task › User-defined script**. General tab: name "Fulmar", user **root**, event **Boot-up**, task enabled. Task Settings tab: paste the text under "Run command", adding nothing, then **OK**.
4. Select the task, then **Run**: it starts at once, without restarting the NAS. From then on, it starts by itself at each boot.

The console waits for the first reading and shows the NAS as soon as it arrives, usually within seconds. If a firewall is active on the NAS, it must let it reach the engine's machine on port 3420 (an outgoing connection: nothing opens on the NAS).

The NAS that runs the engine is linked the same way: there is no special NAS.

### What the task does

It runs as root, like any boot-up task of DSM, and:

- reads a closed list of DSM calls, read-only, written in the text itself, through DSM's `synowebapi` tool, with no account nor session;
- sends its readings to the engine over HTTPS, with the certificate pinned in the text (the fingerprint of the deposit certificate): its vitals, taken every five seconds and sent every thirty, and a full reading every ten minutes;
- every minute, reads its own row in DSM's scheduler database, read-only, to stop if it is deleted or disabled (DSM's API would write to the disk at each read, and keep it from going to sleep);
- lets the disks sleep: when their hibernation is set in DSM (Control Panel › Hardware & Power), it makes its full reading only if something else used a disk since the previous one, within two minutes of that use while the disk still spins, and every six hours at the latest (a NAS without spinning disks, all SSD, keeps its reading every ten minutes: nothing there sleeps); DSM writes to the disk at each read, so a reading every ten minutes would keep it awake. The vitals go on, and the console says "Disks at rest". The NAS that runs the engine is the exception: the engine writes to its disk what it receives, every 30 seconds, so put the engine on another machine (or on SSDs) if that NAS's disks should sleep. Another tool that reads the disks' S.M.A.R.T. (Beszel, `smartctl`) can wake them even when it skips sleeping disks: to know, it queries the disk, and on some NAS that query alone wakes a disk in deep sleep;
- opens no port, runs nothing the engine answers, and never updates itself;
- keeps a secret, born on the NAS, in `/root/.fulmar/`, and leaves nothing else but its running files in `/run/fulmar` (erased at each shutdown of the NAS).

The text can be read: its program is compressed in the `Z` line, and `nas-agent releveur show` prints the commented version. **The program fingerprint**, shown by the console, is the same on every NAS of a version; `nas-agent releveur check <file>` computes it again from a pasted text and says whether its program is this version's. The [Check a text](https://fulmar.watch/en/verify) page does the same computation in your browser, without the text leaving your device, and compares it with the fingerprints published for each version.

The NAS's accounts, connections and logs are read for the attack checks (failed sign-ins, mass deletions): the engine keeps them in memory, never on its disk.

## The console's lock

Reading never asks for anything. Actions that change what is watched, or who can read, ask you to confirm it's you: preparing the text that links a NAS, removing a NAS, pairing or forgetting a phone, adding or removing a passkey, turning the lock off. It protects a tab left open and a stolen sign-in cookie; not an engine already broken into.

- **Touch ID, Face ID, Windows Hello or a security key**, through a passkey: **Your access** page, **Add a passkey**, one per device. The private key never leaves the device; the console keeps only the public key.
- **Or the console's password**, always accepted: losing the device does not lock you out. It shares the sign-in counters ("Too many attempts").
- **A passkey needs a name and a valid certificate.** Browsers tie it to a name, never to an IP address, and Chrome refuses it on a page whose certificate warning was accepted. Opened by its IP address with its own certificate, the console only knows the password; with DSM's reverse proxy (HTTPS section), the passkey comes. A passkey works for the name it was created under.
- **Turning the lock off**: **Your access** page, with a gesture; turning it back on asks for nothing. With the lock off, adding a passkey still asks for a gesture: an intruder cannot keep one for later. A forgotten password ("Day to day") also erases the passkeys and turns the lock back on.

## Your AI and your tools

Each NAS has its REST API, described in OpenAPI, and its MCP server, read-only. The console relays them on its port, under `/api/`, to whoever presents a token: `https://<machine address>:3410/api/nas/<id>/mcp` for MCP, `…/api/nas/<id>/v1/…` for the API (the NAS's identifier is in the address of its page in the console; its **Access** tab gives both).

1. **A token for your tool**, specific to this NAS and limited to the reads it needs. In the `agent` container (Container Manager, Container, `nas-agent-agent-1`, Terminal; or `docker compose exec agent sh`):

   ```
   nas-agent --data-dir /data/nas/<id> token create --label my-ai --scopes system:read,storage:read,backup:read,security:read,audit:checks
   ```

   The token is shown only once: keep it like a password. Add `personal:read` for accounts and connections. When the engine runs on a machine other than a NAS, add `--cidr 192.168.1.0/24` (your computer's network): the console sees each device's address there, and the token only works from that network. On a NAS, it sees every device under the address of the project's gateway (see "Too many attempts"): `--cidr` would tell nothing apart there, and a token limited to your computer's network would always be refused. `nas-agent --data-dir /data/nas/<id> token list` lists them, `token revoke <id>` removes one.
2. **The console's certificate**: your tool must trust it, and find in it the address it reaches. Give the project the names and addresses the machine is reached by (`CONSOLE_NAMES`, for example `nas.local,192.168.1.10`, Settings section) and restart the console: it makes its certificate again with them (the browser warning comes back once, the log gives the new fingerprint and the names). Copy it (`docker compose exec console cat /data/tls/console-cert.pem > fulmar-console.pem`) and give it to the tool; for Claude Code, start it with `NODE_EXTRA_CA_CERTS=fulmar-console.pem`. Behind DSM's reverse proxy (HTTPS section), DSM's certificate is enough.
3. **Plug the tool in**: for Claude Code, `claude mcp add --transport http fulmar-office https://<machine address>:3410/api/nas/<id>/mcp --header "Authorization: Bearer <token>"`.

Every call is written to this NAS's chained log, with the token's name; a request without an `Authorization` header never reaches the hub.

## HTTPS

The console and the deposit address are served over HTTPS only.

- **The console**: its certificate is created at first start, kept in its volume (`console-data`, `tls` folder) and renewed by itself before it expires (about two years), or made again when `CONSOLE_NAMES` changes; its fingerprint is written to the log at each start. A renewed certificate brings the warning back once. For a padlock without a warning, with DSM's certificate (Let's Encrypt, for example), when the engine runs on a NAS: Control Panel, Login Portal, Advanced, **Reverse Proxy**, a rule from `HTTPS, <NAS name>, 3411` to `HTTPS, localhost, 3410`. Then open `https://<NAS name>:3411`.
- **The deposit address**: its certificate is its own, valid for ten years, never renewed by itself: each pasted text pins its fingerprint, and a changed certificate would silence every NAS. It is kept in the console's volume (`deposit` folder); do not regenerate it.

## Day to day

- **Console password forgotten**: `docker compose exec console rm /data/auth/account.json`, then restart the console; a new installation code is written to its log.
- **A NAS goes silent**: with nothing from it for five minutes, or no full reading for twenty-five (six hours twenty-five when its disks are at rest), the engine says it is unreachable and alerts you. Its **Access** tab shows its last reading and the engine's last refusal, if there is one.
- **A new version of the engine** sometimes changes the task's program: the NAS's **Access** tab says so ("another version"). Remove the NAS from the fleet, add it again, and paste the new text in place of the old one, in the same task.
- **Signing out** signs out every device.
- **"Too many attempts"**: five failures per device, or twenty across all devices, within a quarter of an hour. On a NAS, Docker shows every device under a single address, that of the project's gateway (its `docker-proxy` relay receives each connection): five failures, wherever they come from, block everyone there. If another device of the network blocks you this way, restarting the console clears the counters; its log notes the address of each failure.
- **Stop**: `docker compose down` keeps the volumes. `docker compose down -v` erases everything, the deposit certificate included: you would then have to paste a new text on each NAS.

Both containers start again by themselves after a restart of the machine or a DSM update (`restart: always`): a `docker stop` therefore only lasts until Docker's next start.

## Settings

Project variables, all optional (in Container Manager: the project's environment; on the command line: a `.env` file next to `compose.yaml`):

| Variable | Default | Role |
|---|---|---|
| `CONSOLE_PORT` | `3410` | Port of the console. |
| `DEPOSIT_PORT` | `3420` | Port of the deposit address, the same inside and outside: the console offers it in the text. |
| `NAS_SUBNET` | `172.29.54.0/24` | Subnet of the project; change it if it overlaps a network of your site, together with `CONSOLE_ADDRESS`. |
| `CONSOLE_ADDRESS` | `172.29.54.10` | Address of the console in that subnet, the only one the hub believes. |
| `CONSOLE_NAMES` | (empty) | Names and IPv4 addresses the console is reached by, comma-separated: its certificate carries them, so a tool can check it ("Your AI and your tools"). Empty: `localhost` only. Changing the list makes the certificate again. |
| `TZ` | `Europe/Paris` | Time zone of displayed times. |
| `NAS_LANGUAGE` | `en` | Language of the alerts (`en` or `fr`). The console follows the browser's language, or the one chosen at the bottom of its sidebar. |
| `NAS_VERSION` | `latest` | Version of the images. |
| `NAS_FLEET_MAX` | `50` | NAS this hub may follow; a protection of its memory, not a limit of the product. `0` closes adding. |

## Remove Fulmar from a NAS

From the NAS's DSM, without the console:

- **See it**: Control Panel › Task Scheduler shows the "Fulmar" task, its user root and its Boot-up event.
- **Pause it**: disable the task. It stops within a few minutes and keeps its secret; enabled and run again, it resumes.
- **Remove it**: delete the task. It stops within a few minutes and erases its secret; nothing else was installed on the NAS.

From the console: **Remove from the fleet**, at the bottom of the NAS's **Access** tab. The engine refuses its readings from then on and erases what it kept of it (history, paired phones). Also delete the task in DSM: otherwise it stays in place, silent, refused by the engine.

To remove the engine itself: stop then delete the `nas-agent` project (Container Manager, or `docker compose -f deploy/compose.yaml down -v`), then the "Fulmar" task of each NAS.

## Upgrading from the engine with a DSM account

The engine before 2026-12-08 read each NAS through a `fulmar` account and kept its password. At the first start of this version, the engine removes the DSM connection settings from its configuration ("Old DSM connection settings removed"), erases those passwords from its disk and notes it in its log ("DSM password erased"); the NAS added by password are no longer served. On each NAS: delete the `fulmar` account (Control Panel › User & Group), then link it with the text (section 3). Do not skip this step: the engine erases its files, not the copies kept by snapshots and backups of the `docker` folder; a deleted account makes those copies useless. Keep the same project (`nas-agent`): the engine then takes over its volumes and erases the passwords there; a new project would leave them in the old project's volumes, to delete by hand (`docker volume ls`). If you had changed `NAS_SUBNET`, also give `CONSOLE_ADDRESS` an address in that subnet: without it, the console does not start (Docker refuses an address outside the subnet).
