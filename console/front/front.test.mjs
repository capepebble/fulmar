import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { selfSignedCertificate, VALIDITY_DAYS } from "./cert.mjs";
import { createFront, loadCertificate } from "./front.mjs";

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

  it("says the console is starting when Next.js does not answer yet", async () => {
    const closed = await listen(net.createServer());
    servers.pop().close();
    const { port } = await front(closed);
    const res = await request(https, { port });
    expect(res.status).toBe(502);
  });
});
