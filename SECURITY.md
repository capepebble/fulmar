# Security policy

Fulmar holds an administrator account on your NAS, so we take reports seriously.

## Reporting a vulnerability

Report it privately through GitHub: **Security**, **Report a vulnerability**, on this repository. Please include the version, what an attacker needs (network position, credentials) and what they gain. We acknowledge within three working days and keep you informed until a fix is released.

Do not open a public issue for a vulnerability.

## What we do with it

We fix it in a new release and publish a GitHub security advisory naming the affected and fixed versions.

If a vulnerability is actively exploited, or an incident affects the security of Fulmar, Cape Pebble reports it as EU Regulation 2024/2847 (Cyber Resilience Act) requires. The report goes through ENISA's single reporting platform: an early warning within 24 hours, a notification within 72 hours, then a final report. Users are told what to do without undue delay.

## Supported versions

The latest release only.

## Supply chain

A library you trust can be hijacked: a stolen maintainer account publishes a poisoned version, and every product that updates the next day ships it. What Fulmar does about it:

- **Every dependency is locked with its hash** (`uv.lock`, `pnpm-lock.yaml`), and builds install exactly the lock (`uv sync --frozen`, `pnpm install --frozen-lockfile`): nothing is resolved at build time.
- **Nothing new enters before it is seven days old.** uv (`exclude-newer`) and pnpm (`minimumReleaseAge`) never pick a version published in the last seven days, and Dependabot waits as long before proposing new Actions or base images. Hijacked releases are usually spotted and pulled within hours or days.
- **No install scripts.** pnpm runs no dependency's install script unless it is listed, and the console lists none. pnpm also refuses a version that carries less provenance than the ones before it, the trace of a stolen publishing account.
- **Few dependencies where it matters.** The agent, which holds the DSM account, has eight direct dependencies. The console's HTTPS front has none.
- **Pinned build inputs.** GitHub Actions are pinned to a commit, base images to a digest, the package manager to its hash; workflows get read-only tokens by default.
- **Built in the open.** Release images are built by this repository's CI, with a bill of materials and a signed provenance attestation (below). Fulmar never updates itself: a new version runs only when you pull it.
- **Contained at run time.** Both containers run as an unprivileged user, on a read-only root, with every Linux capability dropped and no privilege escalation; only the console is published.

Known vulnerabilities in the locked dependencies are checked before each release and by GitHub's alerts on this repository.

## Checking an image

Every release image carries a software bill of materials and a build provenance attestation signed through GitHub. Check one before you trust it:

```sh
gh attestation verify oci://ghcr.io/capepebble/nas-agent:<version> --owner capepebble
gh attestation verify oci://ghcr.io/capepebble/nas-console:<version> --owner capepebble
```
