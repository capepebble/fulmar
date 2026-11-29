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

## Checking an image

Every release image carries a software bill of materials and a build provenance attestation signed through GitHub. Check one before you trust it:

```sh
gh attestation verify oci://ghcr.io/capepebble/nas-agent:<version> --owner capepebble
gh attestation verify oci://ghcr.io/capepebble/nas-console:<version> --owner capepebble
```
