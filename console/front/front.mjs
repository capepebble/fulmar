// Entrée de l'image de la console. Avec NAS_CONSOLE_TLS=1 (projet du moteur), la console ne se
// lit qu'en HTTPS : ce frontal tient le port publié, chiffre avec le certificat de la console
// (cert.mjs, gardé dans son dossier de données) et passe chaque requête au serveur Next.js,
// qui n'écoute que sur la boucle locale du conteneur. Une requête en clair sur le même port
// reçoit une redirection vers https:// et rien d'autre : ni page, ni cookie, ni mot de passe.
//
// Sans NAS_CONSOLE_TLS (console derrière `tailscale serve`, qui chiffre déjà), le serveur
// Next.js démarre seul, comme avant.

import { X509Certificate } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { dirname, join } from "node:path";
import { describe, selfSignedCertificate } from "./cert.mjs";

/** Renouveler le certificat quand il expire dans moins de 30 jours. */
const RENEW_BEFORE_MS = 30 * 86_400_000;

const LOCAL_NAMES = ["localhost", "127.0.0.1"];
const HOST_NAME = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/;
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;

/** Les noms demandés (CONSOLE_NAMES) : noms d'hôte et adresses IPv4 seulement, plus ceux de la
 * boucle locale. Vide : aucun choix, le certificat en place garde les siens. */
export function consoleNames(names) {
  const clean = (names ?? [])
    .map((n) => n.trim().toLowerCase())
    .filter((n) => IPV4.test(n) || HOST_NAME.test(n));
  return clean.length ? [...new Set([...clean, ...LOCAL_NAMES])].sort() : [];
}

function namesOf(certPem) {
  const san = new X509Certificate(certPem).subjectAltName ?? "";
  return san
    .split(", ")
    .map((s) => s.replace(/^(?:DNS:|IP Address:)/, "").toLowerCase())
    .sort();
}

/**
 * Le certificat de la console, créé au premier lancement et gardé dans `dir` (mode 600). Refait
 * quand il expire bientôt, ou quand les noms demandés changent : un outil (votre IA, un script)
 * vérifie que l'adresse qu'il joint est dans le certificat.
 * @param {string} dir
 * @param {{ now?: Date, names?: string[] }} [options]
 */
export function loadCertificate(dir, options = {}) {
  const now = options.now ?? new Date();
  const wanted = consoleNames(options.names);
  const keyFile = join(dir, "console-key.pem");
  const certFile = join(dir, "console-cert.pem");
  try {
    const key = readFileSync(keyFile, "utf8");
    const cert = readFileSync(certFile, "utf8");
    const { fingerprint, notAfter } = describe(cert);
    const sameNames =
      !wanted.length || namesOf(cert).join(",") === wanted.join(",");
    if (notAfter.getTime() - now.getTime() > RENEW_BEFORE_MS && sameNames)
      return { key, cert, fingerprint, notAfter, created: false };
  } catch {
    // Absent ou illisible : on en fait un neuf.
  }
  const made = selfSignedCertificate({
    now,
    names: wanted.length ? wanted : undefined,
  });
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(keyFile, made.key, { mode: 0o600 });
  chmodSync(keyFile, 0o600);
  writeFileSync(certFile, made.cert, { mode: 0o644 });
  return { ...made, created: true };
}

// L'adresse de dépôt des releveurs (plan 2026-12-08-bloc-1, décision 2) : son propre
// certificat, épinglé par son empreinte dans le texte collé sur chaque NAS. Il ne se renouvelle
// donc jamais seul : un nouveau certificat ferait taire tous les releveurs.
export const DEPOSIT_VALIDITY_DAYS = 3660;
const DEPOSIT_PATHS = new Set(["/v1/survey", "/v1/vitals"]);
// Le programme du releveur, par son empreinte (texte 0.4.0 : le chargeur le prend ici).
const PROGRAM_PATH = /^\/v1\/program\/[0-9a-f]{64}$/;
// Ce qui revient au releveur, au plus : les ordres en attente (il en lit 64 Ko), le programme
// (son chargeur en lit 2 Mo).
const ANSWER_MAX = { deposit: 64 * 1024, program: 2 * 1024 * 1024 + 1 };
// Le plus gros dépôt que le hub accepte, compressé (agent : deposit/model.py, MAX_COMPRESSED).
const DEPOSIT_MAX_BYTES = 1024 * 1024;
// Ce que le hub lit d'un dépôt ; rien d'autre ne passe, ni cookie, ni adresse d'origine.
const DEPOSIT_HEADERS = [
  "authorization",
  "fulmar-enroll",
  "content-encoding",
  "content-type",
  "content-length",
];

/**
 * Le certificat de l'adresse de dépôt, créé une fois et gardé dans `dir` (clé en mode 600) ;
 * sa moitié publique est recopiée dans `publish`, où l'agent la lit pour l'empreinte.
 * @param {string} dir
 * @param {{ now?: Date, publish?: string }} [options]
 */
export function loadDepositCertificate(dir, options = {}) {
  const now = options.now ?? new Date();
  const keyFile = join(dir, "deposit-key.pem");
  const certFile = join(dir, "deposit-cert.pem");
  let tls;
  try {
    const key = readFileSync(keyFile, "utf8");
    const cert = readFileSync(certFile, "utf8");
    const { fingerprint, notAfter } = describe(cert);
    if (notAfter.getTime() <= now.getTime())
      console.error(
        "Deposit certificate expired: a new one is made, and every NAS needs a new text.",
      );
    else tls = { key, cert, fingerprint, notAfter, created: false };
  } catch {
    // Absent ou illisible : on en fait un neuf.
  }
  if (!tls) {
    const made = selfSignedCertificate({
      now,
      days: DEPOSIT_VALIDITY_DAYS,
      subject: "Fulmar deposit",
      names: ["fulmar-deposit"],
    });
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(keyFile, made.key, { mode: 0o600 });
    chmodSync(keyFile, 0o600);
    writeFileSync(certFile, made.cert, { mode: 0o644 });
    tls = { ...made, created: true };
  }
  if (options.publish) {
    mkdirSync(dirname(options.publish), { recursive: true });
    writeFileSync(options.publish, tls.cert, { mode: 0o644 });
  }
  return tls;
}

/**
 * La porte TLS de l'adresse de dépôt : `POST /v1/survey` et `/v1/vitals`, et `GET /v1/program/`
 * suivi d'une empreinte, relayés au hub en clair sur le réseau du projet, leur réponse bornée
 * rendue au releveur (les ordres signés en attente, le programme) ; tout le reste reçoit 404 sans
 * rien relayer.
 * @param {{ key: string, cert: string, upstreamPort: number, upstreamHost?: string }} options
 * @returns {https.Server}
 */
export function createDepositFront({
  key,
  cert,
  upstreamPort,
  upstreamHost = "127.0.0.1",
}) {
  const refuse = (res, status) => {
    res.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
    res.end();
  };
  return https.createServer(
    { key, cert, minVersion: "TLSv1.2" },
    (req, res) => {
      // La réponse du hub, rendue telle quelle, sans dépasser sa borne.
      const answer = (limit) => (up) => {
        const type = up.headers["content-type"];
        res.writeHead(
          up.statusCode ?? 502,
          type ? { "content-type": type } : {},
        );
        let sent = 0;
        up.on("data", (chunk) => {
          sent += chunk.length;
          if (sent > limit) {
            up.destroy();
            res.destroy();
            return;
          }
          res.write(chunk);
        });
        up.on("end", () => res.end());
      };
      if (req.method === "GET" && PROGRAM_PATH.test(req.url ?? "")) {
        req.resume();
        const upstream = http.request(
          {
            host: upstreamHost,
            port: upstreamPort,
            method: "GET",
            path: req.url,
          },
          answer(ANSWER_MAX.program),
        );
        upstream.on("error", () => {
          if (!res.headersSent) refuse(res, 503);
          else res.destroy();
        });
        upstream.end();
        return;
      }
      if (req.method !== "POST" || !DEPOSIT_PATHS.has(req.url ?? "")) {
        req.resume();
        refuse(res, 404);
        return;
      }
      const declared = Number(req.headers["content-length"] ?? NaN);
      if (!Number.isFinite(declared) || declared > DEPOSIT_MAX_BYTES) {
        req.resume();
        refuse(res, Number.isFinite(declared) ? 413 : 411);
        return;
      }
      const headers = {};
      for (const name of DEPOSIT_HEADERS)
        if (req.headers[name] !== undefined) headers[name] = req.headers[name];
      const upstream = http.request(
        {
          host: upstreamHost,
          port: upstreamPort,
          method: "POST",
          path: req.url,
          headers,
        },
        // Le code, et les ordres signés en attente quand il y en a (texte 0.4.0).
        answer(ANSWER_MAX.deposit),
      );
      upstream.on("error", () => {
        if (!res.headersSent) refuse(res, 503);
        else res.destroy();
      });
      let seen = 0;
      req.on("data", (chunk) => {
        seen += chunk.length;
        if (seen > DEPOSIT_MAX_BYTES) {
          upstream.destroy();
          if (!res.headersSent) refuse(res, 413);
          req.destroy();
        }
      });
      req.pipe(upstream);
    },
  );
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

/** Le préfixe sous lequel le frontal relaie l'API et le MCP de l'agent (bloc 1 du 2026-12-08). */
const API_PREFIX = "/api/";

/**
 * Le frontal : un seul port, HTTPS vers Next.js, HTTP vers une redirection. Avec `api`, les
 * chemins `/api/…` vont à l'agent du projet (son API et son MCP, pour votre IA et vos outils),
 * jeton exigé : sans `Authorization: Bearer`, refus sans rien transmettre.
 * @param {{ key: string, cert: string, upstreamPort: number, upstreamHost?: string,
 *   api?: { host: string, port: number, name: string } }} options
 * @returns {net.Server}
 */
export function createFront({
  key,
  cert,
  upstreamPort,
  upstreamHost = "127.0.0.1",
  api,
}) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });
  const secure = https.createServer(
    { key, cert, minVersion: "TLSv1.2" },
    (req, res) => {
      const url = req.url ?? "/";
      const toApi = api && url.startsWith(API_PREFIX);
      if (toApi && !/^Bearer \S+$/.test(req.headers.authorization ?? "")) {
        res.writeHead(401, {
          "content-type": "application/json",
          "www-authenticate": "Bearer",
          "cache-control": "no-store",
        });
        res.end(
          '{"code":"unauthorized","detail":"A Bearer token is required."}\n',
        );
        return;
      }
      const headers = forwardHeaders(req);
      // L'agent n'admet que ses propres noms d'hôte ; le témoin de session de la console
      // ne le regarde pas.
      if (toApi) {
        headers.host = api.name;
        delete headers.cookie;
      }
      const upstream = http.request(
        {
          host: toApi ? api.host : upstreamHost,
          port: toApi ? api.port : upstreamPort,
          method: req.method,
          path: toApi ? url.slice(API_PREFIX.length - 1) : url,
          headers,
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
    `Console certificate SHA-256: ${tls.fingerprint} (${tls.created ? "new" : "kept"}, valid until ${tls.notAfter.toISOString().slice(0, 10)}, for ${namesOf(tls.cert).join(", ")}). Your browser warns once: compare this fingerprint with the one it shows.`,
  );
  // Next.js lit ces deux variables au démarrage : il n'écoute plus que la boucle locale.
  process.env.PORT = String(innerPort);
  process.env.HOSTNAME = "127.0.0.1";
  await import("../server.js");
  // L'API et le MCP de l'agent du projet, relayés sous /api/ (bloc 1 du 2026-12-08).
  const agentUrl = process.env.NAS_CONSOLE_AGENT_URL;
  const api = agentUrl
    ? (() => {
        const u = new URL(agentUrl);
        return {
          host: u.hostname,
          port: Number(u.port || 80),
          name: u.hostname,
        };
      })()
    : undefined;
  createFront({
    key: tls.key,
    cert: tls.cert,
    upstreamPort: innerPort,
    api,
  }).listen(publicPort, publicHost, () =>
    console.log(`Console: https://${publicHost}:${publicPort} (HTTPS only).`),
  );
  // L'adresse de dépôt des releveurs (hub sans mot de passe) : son port, son certificat.
  const depositPort = Number(process.env.NAS_CONSOLE_DEPOSIT_PORT ?? 0);
  const depositUpstream = process.env.NAS_CONSOLE_DEPOSIT_UPSTREAM;
  if (depositPort && depositUpstream) {
    const target = new URL(depositUpstream);
    const deposit = loadDepositCertificate(join(dir, "deposit"), {
      publish: process.env.NAS_CONSOLE_DEPOSIT_CERT_OUT,
    });
    console.log(
      `Deposit certificate SHA-256: ${deposit.fingerprint} (${deposit.created ? "new" : "kept"}), pinned in the text pasted on each NAS.`,
    );
    createDepositFront({
      key: deposit.key,
      cert: deposit.cert,
      upstreamHost: target.hostname,
      upstreamPort: Number(target.port || 80),
    }).listen(depositPort, publicHost, () =>
      console.log(`Deposit address: https://${publicHost}:${depositPort}.`),
    );
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
