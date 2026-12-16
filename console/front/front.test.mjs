import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { selfSignedCertificate, VALIDITY_DAYS } from "./cert.mjs";
import {
  createDepositFront,
  createFront,
  loadCertificate,
  loadDepositCertificate,
} from "./front.mjs";

describe("selfSignedCertificate", () => {
  it("makes a certificate Node can parse, signed by its own key", () => {
    const made = selfSignedCertificate({
      now: new Date("2026-11-29T10:00:00Z"),
    });
    const x = new X509Certificate(made.cert);
    expect(x.subject).toBe("CN=Fulmar console");
    expect(x.issuer).toBe("CN=Fulmar console");
    expect(x.verify(x.publicKey)).toBe(true);
    expect(x.fingerprint256).toBe(made.fingerprint);
    expect(x.subjectAltName).toBe("DNS:localhost, IP Address:127.0.0.1");
    // serverAuth (OID en tableau : voir cert.mjs).
    expect(x.keyUsage).toEqual([[1, 3, 6, 1, 5, 5, 7, 3, 1].join(".")]);
    expect(x.ca).toBe(false);
    expect(new Date(x.validTo).getTime()).toBe(
      Math.floor(made.notAfter.getTime() / 1000) * 1000,
    );
  });

  it("stays within Apple's 825-day limit", () => {
    const now = new Date("2026-11-29T10:00:00Z");
    const x = new X509Certificate(selfSignedCertificate({ now }).cert);
    const days =
      (new Date(x.validTo).getTime() - new Date(x.validFrom).getTime()) /
      86_400_000;
    expect(VALIDITY_DAYS).toBeLessThanOrEqual(825);
    expect(days).toBeLessThanOrEqual(825);
  });

  it("names the addresses it is given", () => {
    const x = new X509Certificate(
      selfSignedCertificate({ names: ["nas.local", "192.168.1.20"] }).cert,
    );
    expect(x.subjectAltName).toBe("DNS:nas.local, IP Address:192.168.1.20");
  });

  it("uses GeneralizedTime past 2049", () => {
    const x = new X509Certificate(
      selfSignedCertificate({ now: new Date("2049-06-01T00:00:00Z") }).cert,
    );
    expect(new Date(x.validTo).getUTCFullYear()).toBe(2051);
  });
});

describe("loadCertificate", () => {
  const dir = () => mkdtempSync(join(tmpdir(), "front-"));

  it("creates the certificate once, key readable by the owner only", () => {
    const d = dir();
    const first = loadCertificate(d, { now: new Date("2026-11-29") });
    expect(first.created).toBe(true);
    expect(statSync(join(d, "console-key.pem")).mode & 0o777).toBe(0o600);
    const again = loadCertificate(d, { now: new Date("2027-06-01") });
    expect(again.created).toBe(false);
    expect(again.fingerprint).toBe(first.fingerprint);
  });

  it("renews a certificate that expires within 30 days", () => {
    const d = dir();
    const first = loadCertificate(d, { now: new Date("2026-11-29") });
    const late = new Date(first.notAfter.getTime() - 10 * 86_400_000);
    const renewed = loadCertificate(d, { now: late });
    expect(renewed.created).toBe(true);
    expect(renewed.fingerprint).not.toBe(first.fingerprint);
  });

  it("is made for the names it is given, plus localhost, so a tool can check it", () => {
    const d = dir();
    const made = loadCertificate(d, { names: ["nas.local", "192.168.1.10"] });
    const x = new X509Certificate(made.cert);
    expect(x.checkHost("nas.local")).toBe("nas.local");
    expect(x.checkIP("192.168.1.10")).toBe("192.168.1.10");
    expect(x.checkHost("localhost")).toBe("localhost");
    expect(x.checkHost("evil.example")).toBeUndefined();
  });

  it("is made again when the names change, and kept when they do not", () => {
    const d = dir();
    const first = loadCertificate(d);
    const named = loadCertificate(d, { names: ["nas.local", "192.168.1.10"] });
    expect(named.created).toBe(true);
    expect(named.fingerprint).not.toBe(first.fingerprint);
    const same = loadCertificate(d, { names: ["192.168.1.10", "NAS.local"] });
    expect(same.created).toBe(false);
    // Sans noms demandés, le certificat en place reste, ses noms avec lui.
    expect(loadCertificate(d).created).toBe(false);
  });

  it("ignores a name that is neither a host name nor an IPv4 address", () => {
    const d = dir();
    const made = loadCertificate(d, {
      names: ["nas.local", "bad name", "fd00::1"],
    });
    const san = new X509Certificate(made.cert).subjectAltName ?? "";
    expect(san).toContain("DNS:nas.local");
    expect(san).not.toContain("bad");
    expect(san).not.toContain("fd00");
  });

  it("replaces an unreadable certificate", () => {
    const d = dir();
    loadCertificate(d);
    writeFileSync(join(d, "console-cert.pem"), "garbage");
    const next = loadCertificate(d);
    expect(next.created).toBe(true);
    expect(readFileSync(join(d, "console-cert.pem"), "utf8")).toContain(
      "BEGIN CERTIFICATE",
    );
  });
});

describe("createFront", () => {
  const servers = [];
  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map((s) => new Promise((r) => s.close(() => r()))),
    );
  });

  async function listen(server) {
    servers.push(server);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    return server.address().port;
  }

  /** Un faux Next.js : renvoie ce qu'il a reçu. */
  async function upstream() {
    return listen(
      http.createServer((req, res) => {
        let body = "";
        req.on("data", (c) => {
          body += c;
        });
        req.on("end", () => {
          res.setHeader("set-cookie", ["a=1", "b=2"]);
          res.setHeader("content-type", "application/json");
          res.end(
            JSON.stringify({
              method: req.method,
              url: req.url,
              host: req.headers.host,
              proto: req.headers["x-forwarded-proto"],
              forwardedFor: req.headers["x-forwarded-for"],
              length: body.length,
            }),
          );
        });
      }),
    );
  }

  async function front(upstreamPort) {
    const tls = selfSignedCertificate();
    trusted = tls.cert;
    const port = await listen(
      createFront({ key: tls.key, cert: tls.cert, upstreamPort }),
    );
    return { port, tls };
  }

  // Le certificat de la console sert d'autorité de confiance : la vérification du client
  // reste entière (signature, nom 127.0.0.1 dans subjectAltName).
  let trusted = "";

  function request(lib, options, body) {
    return new Promise((resolve, reject) => {
      const req = lib.request(
        { host: "127.0.0.1", ca: trusted, ...options },
        (res) => {
          const peer = res.socket.getPeerCertificate?.()?.fingerprint256;
          let text = "";
          res.on("data", (c) => {
            text += c;
          });
          res.on("end", () =>
            resolve({
              status: res.statusCode,
              headers: res.headers,
              text,
              peer,
            }),
          );
        },
      );
      req.on("error", reject);
      req.end(body);
    });
  }

  it("serves HTTPS with its certificate and tells Next.js the request was encrypted", async () => {
    const { port, tls } = await front(await upstream());
    const res = await request(https, {
      port,
      path: "/fleet?x=1",
      servername: "localhost",
      headers: { host: "nas.local:3410", "x-forwarded-proto": "http" },
    });
    expect(res.status).toBe(200);
    expect(res.peer).toBe(tls.fingerprint);
    const seen = JSON.parse(res.text);
    expect(seen).toMatchObject({
      method: "GET",
      url: "/fleet?x=1",
      host: "nas.local:3410",
      proto: "https",
      forwardedFor: "127.0.0.1",
    });
    expect(res.headers["set-cookie"]).toEqual(["a=1", "b=2"]);
  });

  it("appends the real peer after a forged X-Forwarded-For", async () => {
    const { port } = await front(await upstream());
    const res = await request(https, {
      port,
      headers: { "x-forwarded-for": "203.0.113.9" },
    });
    expect(JSON.parse(res.text).forwardedFor).toBe("203.0.113.9, 127.0.0.1");
  });

  it("passes a request body through", async () => {
    const { port } = await front(await upstream());
    const body = "x".repeat(200_000);
    const res = await request(
      https,
      { port, method: "POST", headers: { "content-length": body.length } },
      body,
    );
    expect(JSON.parse(res.text)).toMatchObject({
      method: "POST",
      length: 200_000,
    });
  });

  it("answers plain HTTP with a redirect to HTTPS, never the page", async () => {
    const { port } = await front(await upstream());
    const res = await request(http, {
      port,
      path: "/sign-in?next=/",
      headers: { host: "192.168.1.20:3410" },
    });
    expect(res.status).toBe(308);
    expect(res.headers.location).toBe(
      "https://192.168.1.20:3410/sign-in?next=/",
    );
    expect(res.headers["set-cookie"]).toBeUndefined();
    expect(res.text).not.toContain("method");
  });

  it("refuses to redirect to a forged host", async () => {
    const { port } = await front(await upstream());
    const res = await request(http, {
      port,
      headers: { host: "evil.example/@x" },
    });
    expect(res.status).toBe(400);
    expect(res.headers.location).toBeUndefined();
  });

  // L'API et le MCP du hub, joints depuis un poste (bloc 1 du 2026-12-08) : le frontal relaie
  // `/api/…` à l'agent, jeton exigé, adresse réelle de l'appelant ajoutée.
  async function frontWithApi(nextPort, apiPort) {
    const tls = selfSignedCertificate();
    trusted = tls.cert;
    const port = await listen(
      createFront({
        key: tls.key,
        cert: tls.cert,
        upstreamPort: nextPort,
        api: { host: "127.0.0.1", port: apiPort, name: "agent" },
      }),
    );
    return { port };
  }

  /** Un faux agent : dit ce qu'il a reçu, et qu'il l'a reçu. */
  async function fakeAgent(seen) {
    return listen(
      http.createServer((req, res) => {
        seen.push(req.url);
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            agent: true,
            url: req.url,
            host: req.headers.host,
            auth: req.headers.authorization,
            forwardedFor: req.headers["x-forwarded-for"],
            cookie: req.headers.cookie ?? null,
          }),
        );
      }),
    );
  }

  it("relays /api/ to the agent, path stripped, host fixed, real peer added", async () => {
    const seen = [];
    const { port } = await frontWithApi(
      await upstream(),
      await fakeAgent(seen),
    );
    const res = await request(https, {
      port,
      path: "/api/nas/3f9a2c10/v1/system/info?x=1",
      servername: "localhost",
      headers: {
        host: "nas.local:3410",
        authorization: "Bearer nag_abcd1234_secret",
        "x-forwarded-for": "203.0.113.9",
        // Le témoin de session de la console ne part jamais au hub.
        cookie: "nas_console_session=secret",
      },
    });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.text)).toEqual({
      agent: true,
      url: "/nas/3f9a2c10/v1/system/info?x=1",
      host: "agent",
      auth: "Bearer nag_abcd1234_secret",
      forwardedFor: "203.0.113.9, 127.0.0.1",
      cookie: null,
    });
  });

  it("refuses /api/ without a token, and never reaches the agent", async () => {
    const seen = [];
    const { port } = await frontWithApi(
      await upstream(),
      await fakeAgent(seen),
    );
    for (const headers of [{}, { authorization: "Basic eDp5" }]) {
      const res = await request(https, {
        port,
        path: "/api/v1/fleet",
        headers,
      });
      expect(res.status).toBe(401);
      expect(res.headers["www-authenticate"]).toBe("Bearer");
    }
    expect(seen).toEqual([]);
  });

  it("leaves every other path to Next.js", async () => {
    const seen = [];
    const { port } = await frontWithApi(
      await upstream(),
      await fakeAgent(seen),
    );
    for (const path of ["/apix/v1/fleet", "/fleet", "/api"]) {
      const res = await request(https, {
        port,
        path,
        headers: { authorization: "Bearer nag_x" },
      });
      expect(JSON.parse(res.text).agent).toBeUndefined();
    }
    expect(seen).toEqual([]);
  });

  it("without an agent, /api/ is Next.js's like any other path", async () => {
    const { port } = await front(await upstream());
    const res = await request(https, {
      port,
      path: "/api/v1/fleet",
      headers: { authorization: "Bearer nag_x" },
    });
    expect(JSON.parse(res.text).url).toBe("/api/v1/fleet");
  });

  it("says the console is starting when Next.js does not answer yet", async () => {
    const closed = await listen(net.createServer());
    servers.pop().close();
    const { port } = await front(closed);
    const res = await request(https, { port });
    expect(res.status).toBe(502);
  });
});

// Plan 2026-12-08-bloc-1, tâche 5 : la porte TLS de l'adresse de dépôt des releveurs.
describe("loadDepositCertificate", () => {
  const dir = () => mkdtempSync(join(tmpdir(), "depot-"));

  it("makes a ten-year certificate once, and publishes its public half only", () => {
    const d = dir();
    const publish = join(dir(), "deposit-cert.pem");
    const now = new Date("2026-12-08T10:00:00Z");
    const first = loadDepositCertificate(join(d, "deposit"), { now, publish });
    const x = new X509Certificate(first.cert);
    expect(x.subject).toBe("CN=Fulmar deposit");
    const days =
      (new Date(x.validTo).getTime() - new Date(x.validFrom).getTime()) /
      86_400_000;
    expect(days).toBeGreaterThan(3650);
    expect(statSync(join(d, "deposit", "deposit-key.pem")).mode & 0o777).toBe(
      0o600,
    );
    expect(readFileSync(publish, "utf8")).toBe(first.cert);
    expect(readFileSync(publish, "utf8")).not.toContain("PRIVATE KEY");
    // Gardé : l'empreinte épinglée dans chaque texte collé ne change pas d'un démarrage à l'autre.
    const later = new Date("2031-06-01T00:00:00Z");
    const again = loadDepositCertificate(join(d, "deposit"), {
      now: later,
      publish,
    });
    expect(again.fingerprint).toBe(first.fingerprint);
    expect(again.created).toBe(false);
  });
});

describe("createDepositFront", () => {
  const servers = [];
  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map((s) => new Promise((r) => s.close(() => r()))),
    );
  });

  async function start(answer = () => ({ status: 204, body: "" })) {
    const seen = [];
    const upstream = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        seen.push({
          method: req.method,
          url: req.url,
          headers: req.headers,
          body: Buffer.concat(chunks),
        });
        const { status, body, type } = answer(req);
        res.writeHead(status, type ? { "content-type": type } : {});
        res.end(body);
      });
    });
    await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
    servers.push(upstream);
    const tls = selfSignedCertificate({ days: 3650 });
    const front = createDepositFront({
      key: tls.key,
      cert: tls.cert,
      upstreamPort: upstream.address().port,
    });
    await new Promise((r) => front.listen(0, "127.0.0.1", r));
    servers.push(front);
    return { seen, port: front.address().port };
  }

  function post(port, path, body, headers = {}, method = "POST") {
    return new Promise((resolve, reject) => {
      const req = https.request(
        {
          host: "127.0.0.1",
          port,
          path,
          method,
          rejectUnauthorized: false,
          headers: { "content-length": body.length, ...headers },
        },
        (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode));
        },
      );
      req.on("error", reject);
      req.end(body);
    });
  }

  it("relays the two deposits, with their headers, and nothing else", async () => {
    const { seen, port } = await start();
    const headers = {
      authorization: `Fulmar ${"5e".repeat(32)}`,
      "fulmar-enroll": "t".repeat(43),
      "content-encoding": "gzip",
      "content-type": "application/json",
      cookie: "nas_console_session=volé",
    };
    expect(await post(port, "/v1/survey", Buffer.from("abc"), headers)).toBe(
      204,
    );
    expect(await post(port, "/v1/vitals", Buffer.from("de"), headers)).toBe(
      204,
    );
    expect(seen.map((s) => [s.method, s.url, s.body.toString()])).toEqual([
      ["POST", "/v1/survey", "abc"],
      ["POST", "/v1/vitals", "de"],
    ]);
    expect(seen[0].headers.authorization).toBe(headers.authorization);
    expect(seen[0].headers["fulmar-enroll"]).toBe(headers["fulmar-enroll"]);
    expect(seen[0].headers["content-encoding"]).toBe("gzip");
    // Rien de ce qui sert la console ne passe par cette porte.
    expect(seen[0].headers.cookie).toBeUndefined();
    for (const [path, method] of [
      ["/", "GET"],
      ["/v1/survey", "GET"],
      ["/v1/fleet", "POST"],
      ["/nas/0badc0de/v1/system/info", "GET"],
      ["/v1/survey/../fleet", "POST"],
      ["/v1/survey?x=1", "POST"],
    ])
      expect(await post(port, path, Buffer.from(""), {}, method)).toBe(404);
    expect(seen).toHaveLength(2);
  });

  function get(port, path) {
    return new Promise((resolve, reject) => {
      const req = https.request(
        {
          host: "127.0.0.1",
          port,
          path,
          method: "GET",
          rejectUnauthorized: false,
        },
        (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () =>
            resolve({
              status: res.statusCode,
              body: Buffer.concat(chunks),
              type: res.headers["content-type"],
            }),
          );
          res.on("error", () =>
            resolve({ status: "cut", body: Buffer.concat(chunks) }),
          );
        },
      );
      req.on("error", (e) =>
        e.code === "ECONNRESET" ? resolve({ status: "cut" }) : reject(e),
      );
      req.end();
    });
  }

  // Le texte 0.4.0 (plan 2026-12-12-ecritures-ordre-signe) : le chargeur prend le programme par
  // son empreinte, et la réponse d'un dépôt porte les ordres signés en attente.

  it("relays the program by its fingerprint, and nothing else", async () => {
    const sha = "ab".repeat(32);
    const { seen, port } = await start((req) =>
      req.url === `/v1/program/${sha}`
        ? { status: 200, body: "# Fulmar", type: "text/x-python" }
        : { status: 404, body: "" },
    );
    const got = await get(port, `/v1/program/${sha}`);
    expect([got.status, got.body.toString(), got.type]).toEqual([
      200,
      "# Fulmar",
      "text/x-python",
    ]);
    for (const path of [
      `/v1/program/${"AB".repeat(32)}`,
      "/v1/program/abc",
      `/v1/program/${sha}/x`,
    ])
      expect((await get(port, path)).status).toBe(404);
    expect(await post(port, `/v1/program/${sha}`, Buffer.from(""))).toBe(404);
    expect(seen.map((s) => [s.method, s.url])).toEqual([
      ["GET", `/v1/program/${sha}`],
    ]);
  });

  it("passes the hub's answer to a deposit back: the signed orders waiting", async () => {
    const orders = JSON.stringify({ o: [{ order: "{}", asr: {} }] });
    const { port } = await start(() => ({
      status: 200,
      body: orders,
      type: "application/json",
    }));
    const body = await new Promise((resolve, reject) => {
      const req = https.request(
        {
          host: "127.0.0.1",
          port,
          path: "/v1/vitals",
          method: "POST",
          rejectUnauthorized: false,
          headers: { "content-length": 2 },
        },
        (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () =>
            resolve([res.statusCode, Buffer.concat(chunks).toString()]),
          );
        },
      );
      req.on("error", reject);
      req.end("de");
    });
    expect(body).toEqual([200, orders]);
  });

  it("cuts an answer over its limit", async () => {
    const sha = "cd".repeat(32);
    const { port } = await start(() => ({
      status: 200,
      body: Buffer.alloc(2 * 1024 * 1024 + 10),
    }));
    const got = await get(port, `/v1/program/${sha}`);
    expect(
      got.status === "cut" || (got.body?.length ?? 0) <= 2 * 1024 * 1024 + 1,
    ).toBe(true);
  });

  it("refuses a body over a megabyte before relaying anything", async () => {
    const { seen, port } = await start();
    const big = Buffer.alloc(1024 * 1024 + 1);
    expect(await post(port, "/v1/survey", big)).toBe(413);
    expect(seen).toHaveLength(0);
  });

  it("wants the length up front: a body without it is refused unread", async () => {
    const { seen, port } = await start();
    const code = await new Promise((resolve, reject) => {
      const req = https.request(
        {
          host: "127.0.0.1",
          port,
          path: "/v1/survey",
          method: "POST",
          rejectUnauthorized: false,
        },
        (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode));
        },
      );
      req.on("error", reject);
      req.write("abc");
      req.end();
    });
    expect(code).toBe(411);
    expect(seen).toHaveLength(0);
  });

  it("speaks TLS only", async () => {
    const { seen, port } = await start();
    const code = await new Promise((resolve) => {
      const req = http.request(
        { host: "127.0.0.1", port, path: "/v1/survey", method: "POST" },
        (res) => resolve(res.statusCode),
      );
      req.on("error", () => resolve("closed"));
      req.end("x");
    });
    expect(code === "closed" || code >= 400).toBe(true);
    expect(seen).toHaveLength(0);
  });
});
