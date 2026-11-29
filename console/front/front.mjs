// Entrée de l'image de la console. Avec NAS_CONSOLE_TLS=1 (projet du moteur), la console ne se
// lit qu'en HTTPS : ce frontal tient le port publié, chiffre avec le certificat de la console
// (cert.mjs, gardé dans son dossier de données) et passe chaque requête au serveur Next.js,
// qui n'écoute que sur la boucle locale du conteneur. Une requête en clair sur le même port
// reçoit une redirection vers https:// et rien d'autre : ni page, ni cookie, ni mot de passe.
//
// Sans NAS_CONSOLE_TLS (console derrière `tailscale serve`, qui chiffre déjà), le serveur
// Next.js démarre seul, comme avant.

import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { join } from "node:path";
import { describe, selfSignedCertificate } from "./cert.mjs";

/** Renouveler le certificat quand il expire dans moins de 30 jours. */
const RENEW_BEFORE_MS = 30 * 86_400_000;

/**
 * Le certificat de la console, créé au premier lancement et gardé dans `dir` (mode 600).
 * @param {string} dir
 * @param {{ now?: Date, names?: string[] }} [options]
 */
export function loadCertificate(dir, options = {}) {
  const now = options.now ?? new Date();
  const keyFile = join(dir, "console-key.pem");
  const certFile = join(dir, "console-cert.pem");
  try {
    const key = readFileSync(keyFile, "utf8");
    const cert = readFileSync(certFile, "utf8");
    const { fingerprint, notAfter } = describe(cert);
    if (notAfter.getTime() - now.getTime() > RENEW_BEFORE_MS)
      return { key, cert, fingerprint, notAfter, created: false };
  } catch {
    // Absent ou illisible : on en fait un neuf.
  }
  const made = selfSignedCertificate({ now, names: options.names });
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(keyFile, made.key, { mode: 0o600 });
  chmodSync(keyFile, 0o600);
  writeFileSync(certFile, made.cert, { mode: 0o644 });
  return { ...made, created: true };
}

// Un nom d'hôte, une adresse IPv4 ou IPv6 entre crochets, et un port : rien d'autre ne part
// dans une redirection.
const HOST =
  /^(?:[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?|\[[0-9a-f:.]+\])(?::\d{1,5})?$/i;

// En-têtes de saut (RFC 9110, 7.6.1) : propres à une connexion, jamais retransmis.
const HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "upgrade",
]);

function forwardHeaders(req) {
  const headers = {};
  for (const [k, v] of Object.entries(req.headers))
    if (!HOP.has(k) && v !== undefined) headers[k] = v;
  const peer = req.socket.remoteAddress ?? "";
  // L'adresse du pair direct s'ajoute toujours en dernier : la console limite les essais de
  // connexion par cette dernière adresse, qu'un client ne peut donc plus forger.
  const prior = req.headers["x-forwarded-for"];
  headers["x-forwarded-for"] = prior ? `${prior}, ${peer}` : peer;
  headers["x-forwarded-proto"] = "https";
  return headers;
}

function redirectToHttps(req, res) {
  const host = req.headers.host ?? "";
  if (!HOST.test(host)) {
    res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
    res.end("HTTPS only.\n");
    return;
  }
  const path = (req.url ?? "/").startsWith("/") ? req.url : "/";
  res.writeHead(308, {
    location: `https://${host}${path}`,
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end("This console is read over HTTPS only.\n");
}

/**
 * Le frontal : un seul port, HTTPS vers Next.js, HTTP vers une redirection.
 * @param {{ key: string, cert: string, upstreamPort: number, upstreamHost?: string }} options
 * @returns {net.Server}
 */
export function createFront({
  key,
  cert,
  upstreamPort,
  upstreamHost = "127.0.0.1",
}) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });
  const secure = https.createServer(
    { key, cert, minVersion: "TLSv1.2" },
    (req, res) => {
      const upstream = http.request(
        {
          host: upstreamHost,
          port: upstreamPort,
          method: req.method,
          path: req.url,
          headers: forwardHeaders(req),
          agent,
        },
        (up) => {
          const headers = {};
          for (const [k, v] of Object.entries(up.headers))
            if (!HOP.has(k) && v !== undefined) headers[k] = v;
          res.writeHead(up.statusCode ?? 502, up.statusMessage, headers);
          up.pipe(res);
        },
      );
      upstream.on("error", () => {
        if (!res.headersSent) {
          res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
          res.end("The console is starting. Reload in a moment.\n");
        } else res.destroy();
      });
      req.pipe(upstream);
    },
  );
  const plain = http.createServer(redirectToHttps);
  const front = net.createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.once("data", (chunk) => {
      socket.pause();
      socket.unshift(chunk);
      // 0x16 : en-tête d'un enregistrement TLS « handshake » (ClientHello).
      (chunk[0] === 0x16 ? secure : plain).emit("connection", socket);
      process.nextTick(() => socket.resume());
    });
  });
  front.on("close", () => {
    agent.destroy();
    secure.close();
    plain.close();
  });
  return front;
}

async function main() {
  if (process.env.NAS_CONSOLE_TLS !== "1") {
    await import("../server.js");
    return;
  }
  const publicPort = Number(process.env.PORT ?? 3000);
  const publicHost = process.env.HOSTNAME ?? "0.0.0.0";
  const innerPort = Number(process.env.NAS_CONSOLE_INNER_PORT ?? 3001);
  const dir = process.env.NAS_CONSOLE_DATA_DIR ?? "/data";
  const names = (process.env.NAS_CONSOLE_TLS_NAMES ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const tls = loadCertificate(join(dir, "tls"), { names });
  console.log(
    `Console certificate SHA-256: ${tls.fingerprint} (${tls.created ? "new" : "kept"}, valid until ${tls.notAfter.toISOString().slice(0, 10)}). Your browser warns once: compare this fingerprint with the one it shows.`,
  );
  // Next.js lit ces deux variables au démarrage : il n'écoute plus que la boucle locale.
  process.env.PORT = String(innerPort);
  process.env.HOSTNAME = "127.0.0.1";
  await import("../server.js");
  createFront({ key: tls.key, cert: tls.cert, upstreamPort: innerPort }).listen(
    publicPort,
    publicHost,
    () =>
      console.log(`Console: https://${publicHost}:${publicPort} (HTTPS only).`),
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
