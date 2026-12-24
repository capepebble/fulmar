# Install Fulmar, on a Synology NAS or elsewhere

Fulmar installs as a single project, in two parts: the hub, which receives the readings of your NAS and judges them, and its console, the page where you read them. It connects to no DSM and keeps no password: each NAS is linked by a text the console gives you, pasted into a boot-up task of its DSM. Nothing is exposed to the Internet: the console is read on your local network, or through the remote access you already have.

The hub runs on a NAS with DSM 7.2 or later and the Container Manager package, or on another machine of your network that runs Docker and Docker Compose (a mini PC, a server…), amd64 or arm64.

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
3. **Choose the console's password**, at least 12 characters: it is the hub's only password.

The fleet opens, empty.

## 3. Link a NAS

In the console, **Add a NAS**:

1. A name, a place if you like, and **the deposit address**: the hub's machine as the NAS reaches it, followed by port 3420. It is filled in from the address you open the console with; change it if the NAS reaches the machine by another name or address.
2. **Allow, on a signed order** (optional, with Personal or Pro, all off by default): update DSM, update packages, restart a container, close SSH and Telnet, open SSH for a limited time, change these rights later without pasting. Off, the NAS stays read only; see “Act on a signed order” below.
3. **Prepare the text**: the console shows the text to paste, its size (DSM accepts 8,192 characters) and its expiry. It holds a one-time joining token, valid for 24 hours, for this NAS only: do not share it. **Check it** on [fulmar.watch/en/verify](https://fulmar.watch/en/verify) before pasting (recommended: see below), then copy it.
4. In the NAS's DSM: **Control Panel › Task Scheduler › Create › Triggered Task › User-defined script**. General tab: name "Fulmar", user **root**, event **Boot-up**, task enabled. Task Settings tab: paste the text under "Run command", adding nothing, then **OK**.
5. Select the task, then **Run**: it starts at once, without restarting the NAS. From then on, it starts by itself at each boot.

The console waits for the first reading and shows the NAS as soon as it arrives, usually within seconds. If a firewall is active on the NAS, it must let it reach the hub's machine on port 3420 (an outgoing connection: nothing opens on the NAS).

If the NAS reaches the hub through Tailscale (a 100.x address), DSM's Tailscale package must first be allowed to connect out to the tailnet: by default it lets nothing out, and no reading arrives. Once per NAS, as Tailscale documents it: **Task Scheduler › Create › Triggered Task › User-defined script**, name "Tailscale outbound", user **root**, event **Boot-up**, with this command, then **OK** and **Run**:

```sh
/var/packages/Tailscale/target/bin/tailscale configure-host; /usr/syno/bin/synosystemctl restart pkgctl-Tailscale.service
```

The console reminds you when the deposit address is a 100.x one.

If the NAS reaches the hub's machine over Tailscale from another tailnet (a machine shared with you), Tailscale stops it from opening that connection and no reading arrives. Share the hub's machine with the account that owns the NAS too, then, in the access policy of the hub's tailnet, allow `autogroup:shared` to it on port 3420 only.

The NAS that runs the hub is linked the same way: there is no special NAS.

### Choose where your alerts go

Until you choose, nobody is told: the console says so at the top of the fleet. In **Settings › Alerts**:

- **On your phone, with ntfy**: the shortest. The console proposes a long random topic; subscribe to it in the free ntfy app on your phone, no account needed. Whoever knows the topic's name can read your alerts: keep it like a password, or give the address and token of your own ntfy server.
- **By email**: from a mailbox you already have. Give its address and an **app password** (the console shows where to create one at Gmail, iCloud, Yahoo and Fastmail), never your account's password. Outlook.com and Hotmail no longer let any program send this way: use another mailbox to send (you can still receive the alerts there), or ntfy.
- **To one of your tools, by webhook**: Home Assistant, n8n or any tool that takes JSON; signed if you give a secret.

A setting is saved only once a test message has left, and applies at once to every NAS. The secrets stay on the hub's machine, in a file only the hub reads, and never come back out through the console: the app password is kept there in clear, as in any software that sends email. If you remove Fulmar, revoke it at your provider. The **language of the alerts** is chosen in the same place.

### A NAS outside your network

It is always the NAS that reaches the hub, never the other way round: nothing opens on the NAS. For a NAS that is not on the hub's network (another site, a client), three ways:

- **Your VPN or Tailscale** (free): the NAS reaches the hub at its VPN address. With Tailscale, see the "Tailscale outbound" task above.
- **The Fulmar relay** (Personal or Pro): when adding the NAS, "How this NAS reaches the hub", "Through the Fulmar relay". Nothing to open, at your place or there: the NAS and the hub only connect out, and the readings cross the relay encrypted for your hub alone.
- **Publish the deposit port, and only it** (free): forward port **3420** to the hub's machine, never 3410. The deposit address is built to face anyone: there is no page and no password, each NAS presents its own 256-bit secret, born on the NAS, and a NAS only joins with the one-time token of its text. Not through a proxy that decrypts (Cloudflare in proxy mode, a tunnel): the NAS only accepts the deposit certificate pinned in its text. What stays exposed: traffic to absorb, which your firewall can limit.

**The console (3410) is not to be published on the Internet as it is.** If you must reach it from outside your network, use your VPN; otherwise put it behind a real name and a valid certificate, with a passkey required to sign in (next section).

### What the task does

It runs as root, like any boot-up task of DSM, and:

- reads a closed list of DSM calls, read-only, written in its program, through DSM's `synowebapi` tool, with no account nor session;
- sends its readings to the hub over HTTPS, with the certificate pinned in the text (the fingerprint of the deposit certificate): its vitals, taken every five seconds and sent every thirty, and a full reading every ten minutes;
- every minute, reads its own row in DSM's scheduler database, read-only, to stop if it is deleted or disabled (DSM's API would write to the disk at each read, and keep it from going to sleep);
- lets the disks sleep: when their hibernation is set in DSM (Control Panel › Hardware & Power), it makes its full reading only if something else used a disk since the previous one, within two minutes of that use while the disk still spins, and every six hours at the latest (a NAS without spinning disks, all SSD, keeps its reading every ten minutes: nothing there sleeps); DSM writes to the disk at each read, so a reading every ten minutes would keep it awake. The vitals go on, and the console says "Disks at rest". The NAS that runs the hub is the exception: the hub writes to its disk what it receives, every 30 seconds, so put the hub on another machine (or on SSDs) if that NAS's disks should sleep. Another tool that reads the disks' S.M.A.R.T. (Beszel, `smartctl`) can wake them even when it skips sleeping disks: to know, it queries the disk, and on some NAS that query alone wakes a disk in deep sleep;
- opens no port (except SSH, for the time you choose, if its text allows it and you sign the order) and never changes its program on its own: only for a version signed by Cape Pebble that you accepted in the console (one click, or Touch ID when its text has passkeys), never for an older version, without pasting the text again; with the free program, runs nothing at all; with the actions program (Personal or Pro), only orders signed by a passkey written in its text, for the actions it allows, and carrying Cape Pebble's token of the day;
- keeps in `/root/.fulmar/` a secret born on the NAS, the checked copy of its program and the memory of orders already used, and leaves nothing else but its running files in `/run/fulmar` (erased at each shutdown of the NAS).

The whole text can be read: its values in clear (deposit address `H`, certificate `P`, token `T`, NAS identifier `I`, allowed actions `A`, passkeys `K`), the program's fingerprint (`R`) and a loader of some twenty lines, which takes the kept copy of the program or asks the hub for it, and runs only bytes whose fingerprint is `R`, or that of an update accepted on this NAS and signed by a Cape Pebble publication key (`P1`, `P2` in reserve, written in the loader). Line `M` is the hub's key, which signs its consent to updates. `nas-agent releveur show` prints the served program, comments included. **The text fingerprint**, shown by the console, is the same on every NAS of a version; `nas-agent releveur check <file>` says whether a pasted text carries this version's program, and shows its address, actions and keys. **Check each text before pasting it** on the [Check a text](https://fulmar.watch/en/verify) page, which does the same computation in your browser, without the text leaving the device, and compares it with the published fingerprints: that is the sensitive moment, when a compromised hub could slip in another program or another key (see `SECURITY.md`).

### Act on a signed order (Personal or Pro)

Seeing is free, forever; acting comes with Personal or Pro. Without a plan, the console still tells you what is wrong and where to fix it in DSM.

To add your plan to this hub: **Settings › Actions**, step 1, **I have a plan**, your Fulmar account's email, the code you receive, and a name for this hub (five hubs at most per account). The hub then asks Cape Pebble every day for the **token of the day**, which names the NAS admitted to actions (as many as your plan counts: 10 with Personal), and serves those NAS the **actions program**, signed by Cape Pebble: a NAS linked by a text that allows an action runs this program, and checks the token before reading any order. Only the account's email, the hub's name and the NAS's random numbers go to Cape Pebble; never a NAS name, an address or a reading. Without news from Cape Pebble for fourteen days, actions stop; reading and alerts never do. The actions program is not in the hub's public repository: it is in clear on your NAS (readable, and on request for an audit), and the [Verify a text](https://fulmar.watch/en/verify) page recognises its fingerprints.

If its text allows it, a NAS accepts these actions, and no other: **update DSM** to the version Synology offers it, **update packages** to the exact version of the Package Center, **restart a container**, **close SSH or Telnet**, **open SSH for a limited time** (never Telnet, nor any other port), **change its own rights** from this list. The buttons are on the relevant checks in the console, and “Update everything” on the updates page.

**Opening SSH for the time of a job**: the NAS's **Security** tab, **SSH** card, 15 minutes, 1 hour or 4 hours. The NAS keeps the time: it closes SSH by itself, even if the hub or the Internet is down, and at startup if it was off at that time (DSM then opens SSH again for some twenty seconds, until the Fulmar task starts). Deleting or changing the Fulmar task closes it too; if DSM refused to close it, the program would keep running until it does. The console shows the closing time; you can extend it, or close at once. Closing SSH, on time or by hand, refuses new connections; a session already open goes on until it is ended. An SSH you opened yourself in DSM is never closed by the timer. Signing in still takes an administrator account of the NAS and its password or key; if your router forwards that port to the NAS, it is reachable from the Internet meanwhile, as when you open it in DSM.

**Restarting a container**: the NAS's **System** tab, **Containers**, the button on its row (**Start** for a stopped one). Only this container: the rest of its project keeps running, its image and settings do not change. The NAS checks that it is still the container you saw (one recreated since then is refused), waits for it to run again, and says so if it does not. The containers of Fulmar itself are refused, and nothing here stops or deletes a container.

Each order is signed with Touch ID, Face ID or a security key, by a console passkey (ES256 or Ed25519: a Mac, an iPhone, a security key; not a Windows Hello key). The hub checks it again, then the NAS checks it itself before acting: signature from a key in its text, action allowed by its text, order addressed to it, valid for ten minutes and only once. Each order leaves a line in **DSM's Log Center**, out of the hub's reach. A DSM warning (a backup running, for example) has the order refused until you sign again accepting it.

To allow an action on a NAS already linked, or to change keys: the NAS's **Settings**, **Rights and actions on this NAS**, **Allow**, then paste the new text in place of the old one in the same task. If the text allows **Change these rights from here**, the next changes need no paste: switches on the same card, one signature. The NAS applies a removed right at once; an added right only counts after **24 hours** with the NAS on, and is announced meanwhile by an alert from the hub and a line in DSM's Log Center, with the way to refuse it: disabling the Fulmar task for five minutes forgets the waiting right for good. A pending right can be cancelled from the card. Passkeys and the hub's address never change this way: they always take a new text. The remaining risk, said plainly: the Touch ID window does not show what it signs, so a hacked hub could have you sign an added right while showing you something else, and keep its own alert quiet; the wait and the line in DSM are there for that. If you do not want this risk, leave the switch off.

A passkey removed from the console is refused at once by the hub; for the NAS to refuse it too against a compromised hub, paste their text again.

The NAS's accounts, connections and logs are read for the attack checks (failed sign-ins, mass deletions): the hub keeps them in memory, never on its disk.

## Signing in to the console

- **With the password** chosen at first start (twelve characters at least).
- **With a passkey**: as soon as a passkey exists under the name you open the console by ("The console's lock", below), the sign-in page offers "Sign in with Touch ID or a passkey". A passkey cannot be guessed: it has no attempt counter, and you get in even when "Too many attempts" blocks the password.
- **Require a passkey**: **Settings › Sign-in & security**, row **Require a passkey to sign in**. The password alone no longer opens the console: from outside there is nothing left to guess, and nobody can lock you out by hammering it. Turn it on as soon as the console can be reached from outside your network. While it is required, the password confirms no action either, and the last passkey cannot be removed: keep a second passkey on another device. The setting is turned on and off with the passkey itself; if every passkey is lost, see "Console password forgotten" ("Day to day"): it takes access to the machine.

## The console's lock

Reading never asks for anything. Actions that change what is watched, or who can read, ask you to confirm it's you: preparing the text that links a NAS, removing a NAS, pairing or forgetting a phone, adding or removing a passkey, turning the lock off. It protects a tab left open and a stolen sign-in cookie; not a hub already broken into.

- **Touch ID, Face ID, Windows Hello or a security key**, through a passkey: **Settings › Sign-in & security**, **Add a passkey**, one per device. The private key never leaves the device; the console keeps only the public key.
- **Or the console's password**, always accepted: losing the device does not lock you out. It shares the sign-in counters ("Too many attempts").
- **A passkey needs a name and a valid certificate.** Browsers tie it to a name, never to an IP address, and Chrome refuses it on a page whose certificate warning was accepted. Opened by its IP address with its own certificate, the console only knows the password; with DSM's reverse proxy (HTTPS section), the passkey comes. A passkey works for the name it was created under.
- **Turning the lock off**: **Settings › Sign-in & security**, with a gesture; turning it back on asks for nothing. With the lock off, adding a passkey still asks for a gesture: an intruder cannot keep one for later. A forgotten password ("Day to day") also erases the passkeys and turns the lock back on.

## Your AI and your tools

Each NAS has its REST API, described in OpenAPI, and its MCP server, read-only. The console relays them on its port, under `/api/`, to whoever presents a token: `https://<machine address>:3410/api/nas/<id>/mcp` for MCP, `…/api/nas/<id>/v1/…` for the API (the NAS's identifier is in the address of its page in the console; its **Settings › Access and journal** give both).

1. **A token for your tool**, specific to this NAS: in the console, the NAS's page, **Settings › Access and journal**, **Your AI and your tools** card: name the token, **Create a read token**, then the console's gesture (passkey). The token reads vitals, storage, backups, security and checks, never accounts, sign-ins or files; it manages nothing and lasts a year. It is shown only once, with the command ready for Claude Code: keep it like a password. The same card lists the NAS's tokens and revokes one in a click.

   From the command line, for other rights: in the `agent` container (Container Manager, Container, `nas-agent-agent-1`, Terminal; or `docker compose exec agent sh`), `nas-agent --data-dir /data/nas/<id> token create --label my-ai --scopes system:read,storage:read,backup:read,security:read,audit:checks`, plus `personal:read` for accounts and connections. When the hub runs on a machine other than a NAS, `--cidr 192.168.1.0/24` (your computer's network) limits the token to that network; on a NAS, the console sees every device under the address of the project's gateway (see "Too many attempts"): `--cidr` would tell nothing apart there. `token list` lists them, `token revoke <id>` removes one.
2. **The console's certificate**: your tool must trust it, and find in it the address it reaches. Give the project the names and addresses the machine is reached by (`CONSOLE_NAMES`, for example `nas.local,192.168.1.10`, Settings section) and restart the console: it makes its certificate again with them (the browser warning comes back once, the log gives the new fingerprint and the names). Copy it (`docker compose exec console cat /data/tls/console-cert.pem > fulmar-console.pem`) and give it to the tool; for Claude Code, start it with `NODE_EXTRA_CA_CERTS=fulmar-console.pem`. Behind DSM's reverse proxy (HTTPS section), DSM's certificate is enough.
3. **Plug the tool in**: for Claude Code, `claude mcp add --transport http fulmar-office https://<machine address>:3410/api/nas/<id>/mcp --header "Authorization: Bearer <token>"`.

Every call is written to this NAS's chained log, with the token's name; a request without an `Authorization` header never reaches the hub.

## HTTPS

The console and the deposit address are served over HTTPS only.

- **The console**: its certificate is created at first start, kept in its volume (`console-data`, `tls` folder) and renewed by itself before it expires (about two years), or made again when `CONSOLE_NAMES` changes; its fingerprint is written to the log at each start. A renewed certificate brings the warning back once. For a padlock without a warning, with DSM's certificate (Let's Encrypt, for example), when the hub runs on a NAS: Control Panel, Login Portal, Advanced, **Reverse Proxy**, a rule from `HTTPS, <NAS name>, 3411` to `HTTPS, localhost, 3410`. Then open `https://<NAS name>:3411`.
- **The deposit address**: its certificate is its own, valid for ten years, never renewed by itself: each pasted text pins its fingerprint, and a changed certificate would silence every NAS. It is kept in the console's volume (`deposit` folder); do not regenerate it.

## Day to day

- **Console password forgotten**: `docker compose exec console rm /data/auth/account.json`, then restart the console; a new installation code is written to its log.
- **A NAS goes silent**: with nothing from it for five minutes, or no full reading for twenty-five (six hours twenty-five when its disks are at rest), the hub says it is unreachable and alerts you. Its **Settings** show its last reading, the hub's last refusal if there is one, and what to check.
- **Updating Fulmar**, in two steps, without touching the NAS. With Personal or Pro, the **Updates** page says when a new version is published (the relay gives it with the token of the day); without a subscription, the hub never contacts Cape Pebble: the same page shows its version and links to what's new.
  1. **The hub**: in the project's folder, `docker compose pull` then `docker compose up -d`. Volumes, linked NAS, settings and certificates are kept.
  2. **The NAS**: console, **Updates** page, card "Fulmar on your NAS", **Update** (plus Touch ID for the NAS whose text has passkeys). Each NAS takes the new version at its next reading, within a minute, without pasting anything in DSM: it accepts only a version signed by Cape Pebble and approved by you, never an older one. A NAS that refuses says so on that card, with the reason, and keeps running as before.
- **"To replace"** in a NAS's **Settings** (the program row): its task comes from an earlier version of Fulmar (before 0.4.0). Once only, **Replace the text**, then paste the new one in place of the old one in the same task; after that, updates go through the **Updates** page.
- **Signing out** signs out every device.
- **"Too many attempts"**: five failures per device, or twenty across all devices, within a quarter of an hour. On a NAS, Docker shows every device under a single address, that of the project's gateway (its `docker-proxy` relay receives each connection): five failures, wherever they come from, block everyone there. If another device of the network blocks you this way, restarting the console clears the counters; its log notes the address of each failure.
- **Stop**: `docker compose down` keeps the volumes. `docker compose down -v` erases everything, the deposit certificate included: you would then have to paste a new text on each NAS.

Both containers start again by themselves after a restart of the machine or a DSM update (`restart: always`): a `docker stop` therefore only lasts until Docker's next start.

## Back up and restore the hub

The hub keeps two volumes you do not want to lose: `agent-data` (linked NAS, history, settings) and `console-data` (password, passkeys, and the deposit certificate every NAS pins). Without them, each NAS needs a new text pasted. The two other volumes are made again by themselves.

**The copy holds the hub's secrets** (its keys, those of your alerts): keep it in a folder only you can read, encrypted if possible. It holds no DSM password, the hub has none.

**Back up.** On a NAS: **Control Panel › Task Scheduler › Create › Scheduled Task › User-defined script**, user **root**, once a day, with this script (adapt `DEST`). On another machine: the same script, run as root by `cron`. It pauses the hub and the console while it copies, then lets them go on; the NAS send again by themselves what did not arrive. Then put this folder in your Hyper Backup task: a copy on the same NAS does not protect you from losing it.

```sh
PROJECT=nas-agent
DEST=/volume1/backup/fulmar   # a folder only you can read
KEEP=14                       # copies kept
PATH=$PATH:/usr/local/bin
umask 077
mkdir -p "$DEST" || exit 1
hub=$PROJECT-agent-1
console=$PROJECT-console-1
image=$(docker inspect -f '{{.Config.Image}}' "$hub") || exit 1
out=$DEST/fulmar-hub-$(date +%Y%m%d-%H%M%S).tar.gz
trap 'docker unpause "$hub" "$console" >/dev/null 2>&1' EXIT
docker pause "$hub" "$console" >/dev/null || exit 1
docker run --rm --network none --user 0 --entrypoint tar \
  -v "${PROJECT}_agent-data:/hub/agent-data:ro" \
  -v "${PROJECT}_console-data:/hub/console-data:ro" \
  "$image" -C /hub -czf - agent-data console-data > "$out.part" || exit 1
mv "$out.part" "$out"
ls -1t "$DEST"/fulmar-hub-*.tar.gz | tail -n +$((KEEP + 1)) | while read -r old; do rm -f "$old"; done
```

**Restore**, on the same machine or another one:

1. Create the project as in section 1, with the same ports and the same version as the old one, and let it start once. Do not choose a password: the one in the copy comes back.
2. Run this script as root (on a NAS: a scheduled task, run once, then deleted). It replaces everything the hub holds with the copy.

```sh
PROJECT=nas-agent
FILE=/volume1/backup/fulmar/fulmar-hub-20260101-030000.tar.gz
PATH=$PATH:/usr/local/bin
hub=$PROJECT-agent-1
console=$PROJECT-console-1
image=$(docker inspect -f '{{.Config.Image}}' "$hub") || exit 1
test -s "$FILE" || exit 1
docker stop "$hub" "$console" >/dev/null || exit 1
docker run --rm -i --network none --user 0 --entrypoint sh \
  -v "${PROJECT}_agent-data:/hub/agent-data" \
  -v "${PROJECT}_console-data:/hub/console-data" \
  "$image" -c 'tar -tzf - >/dev/null' < "$FILE" || exit 1
docker run --rm -i --network none --user 0 --entrypoint sh \
  -v "${PROJECT}_agent-data:/hub/agent-data" \
  -v "${PROJECT}_console-data:/hub/console-data" \
  "$image" -c 'find /hub/agent-data /hub/console-data -mindepth 1 -delete && tar -C /hub -xzpf -' < "$FILE" || exit 1
docker start "$hub" "$console" >/dev/null
```

3. Open the console: same password, same NAS. They go on sending by themselves if the hub is at **the same address** as before, the one their text carries. At another address, prepare a new text for each (the NAS's **Settings**, **Replace the text**): giving the old address to the new machine is shorter.

## Settings

Project variables, all optional (in Container Manager: the project's environment; on the command line: a `.env` file next to `compose.yaml`):

| Variable | Default | Role |
|---|---|---|
| `CONSOLE_PORT` | `3410` | Port of the console. |
| `DEPOSIT_PORT` | `3420` | Port of the deposit address, the same inside and outside: the console offers it in the text. |
| `NAS_SUBNET` | `172.29.54.0/24` | Subnet of the project; change it if it overlaps a network of your site, together with `CONSOLE_ADDRESS`. |
| `CONSOLE_ADDRESS` | `172.29.54.10` | Address of the console in that subnet, the only one the hub believes. |
| `CONSOLE_NAMES` | (empty) | Names and IPv4 addresses the console is reached by, comma-separated: its certificate carries them, so a tool can check it ("Your AI and your tools"). Empty: `localhost` only. Changing the list makes the certificate again. |
| `CONSOLE_DEPOSIT_HOST` | (empty) | The hub address the console fills in for the NAS ("Deposit address, as the NAS reaches it"), when the page's address does not fit. Through Tailscale: the hub's 100.x address; DSM's Tailscale package does not resolve `.ts.net` names. Empty: the page's address, except a `.ts.net` name. |
| `TZ` | `Europe/Paris` | Time zone of displayed times. |
| `NAS_LANGUAGE` | `en` | Language of the alerts (`en` or `fr`) until it is chosen in **Settings › Alerts**. The console follows the browser's language, or the one chosen at the bottom of its sidebar. |
| `NAS_VERSION` | `latest` | Version of the images. |
| `NAS_FLEET_MAX` | `50` | NAS this hub may follow; a protection of its memory, not a limit of the product. `0` closes adding. |

## Remove Fulmar from a NAS

From the NAS's DSM, without the console:

- **See it**: Control Panel › Task Scheduler shows the "Fulmar" task, its user root and its Boot-up event.
- **Pause it**: disable the task. It stops within a few minutes and keeps its secret; enabled and run again, it resumes.
- **Remove it**: delete the task. It stops within a few minutes and erases its secret; nothing else was installed on the NAS.

From the console: **Remove from the fleet**, in the NAS's **Settings**. The hub refuses its readings from then on and erases what it kept of it (history, paired phones). Also delete the task in DSM: otherwise it stays in place, silent, refused by the hub.

To remove the hub itself: stop then delete the `nas-agent` project (Container Manager, or `docker compose -f deploy/compose.yaml down -v`), then the "Fulmar" task of each NAS.

## Upgrading from the hub with a DSM account

The hub before 2026-12-08 read each NAS through a `fulmar` account and kept its password. At the first start of this version, the hub removes the DSM connection settings from its configuration ("Old DSM connection settings removed"), erases those passwords from its disk and notes it in its log ("DSM password erased"); the NAS added by password are no longer served. On each NAS: delete the `fulmar` account (Control Panel › User & Group), then link it with the text (section 3). Do not skip this step: the hub erases its files, not the copies kept by snapshots and backups of the `docker` folder; a deleted account makes those copies useless. Keep the same project (`nas-agent`): the hub then takes over its volumes and erases the passwords there; a new project would leave them in the old project's volumes, to delete by hand (`docker volume ls`). If you had changed `NAS_SUBNET`, also give `CONSOLE_ADDRESS` an address in that subnet: without it, the console does not start (Docker refuses an address outside the subnet).
