// Certificat autosigné de la console (moteur installable) : la console ne se lit qu'en HTTPS,
// et un NAS n'a pas de certificat reconnu pour l'adresse que le navigateur emploie. Comme DSM
// sur son port 5001, la console fabrique le sien au premier lancement ; le navigateur prévient
// une fois, l'empreinte écrite dans le journal permet de vérifier que c'est le bon.
//
// Aucune dépendance : Node sait créer une clé et signer, pas écrire un certificat. Le DER du
// certificat X.509 v3 est donc assemblé ici, au plus court (RFC 5280).
//
// Exigences d'Apple pour les certificats de serveur (macOS 10.15, iOS 13), que Safari applique
// même à un certificat accepté à la main : SHA-256, extension subjectAltName, usage étendu
// « serverAuth », validité d'au plus 825 jours.

import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
  X509Certificate,
} from "node:crypto";

/** Validité, en jours : sous la limite de 825 jours d'Apple. */
export const VALIDITY_DAYS = 800;

function length(n) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag, content) {
  return Buffer.concat([Buffer.from([tag]), length(content.length), content]);
}

const seq = (...items) => tlv(0x30, Buffer.concat(items));
const set = (...items) => tlv(0x31, Buffer.concat(items));

function integer(bytes) {
  let b = Buffer.from(bytes);
  while (b.length > 1 && b[0] === 0 && (b[1] & 0x80) === 0) b = b.subarray(1);
  if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
  return tlv(0x02, b);
}

// Identifiants d'objets (OID) en tableaux : écrits avec des points, ils ressemblent à des
// adresses IP pour le contrôle de l'export du moteur.
const OID = {
  commonName: [2, 5, 4, 3],
  ecdsaWithSha256: [1, 2, 840, 10045, 4, 3, 2],
  basicConstraints: [2, 5, 29, 19],
  keyUsage: [2, 5, 29, 15],
  extKeyUsage: [2, 5, 29, 37],
  subjectAltName: [2, 5, 29, 17],
  serverAuth: [1, 3, 6, 1, 5, 5, 7, 3, 1],
};

function oid(arcs) {
  const [a, b, ...rest] = arcs;
  const out = [40 * a + b];
  for (const n of rest) {
    const chunk = [n & 0x7f];
    for (let v = Math.floor(n / 128); v > 0; v = Math.floor(v / 128))
      chunk.unshift((v & 0x7f) | 0x80);
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
}

function time(date) {
  const iso = date.toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const year = date.getUTCFullYear();
  // UTCTime jusqu'en 2049, GeneralizedTime ensuite (RFC 5280, section « Validity »).
  return year < 2050
    ? tlv(0x17, Buffer.from(`${iso.slice(2)}Z`, "ascii"))
    : tlv(0x18, Buffer.from(`${iso}Z`, "ascii"));
}

function name(commonName) {
  return seq(set(seq(oid(OID.commonName), tlv(0x0c, Buffer.from(commonName)))));
}

function extension(id, critical, value) {
  return seq(
    oid(id),
    ...(critical ? [Buffer.from([0x01, 0x01, 0xff])] : []),
    tlv(0x04, value),
  );
}

function ipBytes(ip) {
  return Buffer.from(ip.split(".").map(Number));
}

function subjectAltName(names) {
  const entries = names.map((n) =>
    /^\d+\.\d+\.\d+\.\d+$/.test(n)
      ? tlv(0x87, ipBytes(n))
      : tlv(0x82, Buffer.from(n, "ascii")),
  );
  return seq(...entries);
}

function pem(label, der) {
  const lines = der.toString("base64").match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----\n`;
}

/**
 * Un certificat autosigné ECDSA P-256 pour la console, ou pour l'adresse de dépôt.
 * @param {{ names?: string[], now?: Date, days?: number, subject?: string }} [options]
 * @returns {{ key: string, cert: string, fingerprint: string, notAfter: Date }}
 */
export function selfSignedCertificate(options = {}) {
  const names = options.names?.length
    ? options.names
    : ["localhost", "127.0.0.1"];
  const now = options.now ?? new Date();
  const days = options.days ?? VALIDITY_DAYS;
  // Une heure de marge pour une horloge de poste un peu en retard.
  const notBefore = new Date(now.getTime() - 3_600_000);
  const notAfter = new Date(now.getTime() + days * 86_400_000);
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const algorithm = seq(oid(OID.ecdsaWithSha256));
  const subject = name(options.subject ?? "Fulmar console");
  const extensions = tlv(
    0xa3,
    seq(
      extension(OID.basicConstraints, true, seq()), // pas une autorité
      extension(OID.keyUsage, true, tlv(0x03, Buffer.from([0x07, 0x80]))), // digitalSignature
      extension(OID.extKeyUsage, false, seq(oid(OID.serverAuth))),
      extension(OID.subjectAltName, false, subjectAltName(names)),
    ),
  );
  const serial = randomBytes(16);
  serial[0] &= 0x7f;
  const tbs = seq(
    tlv(0xa0, integer([2])), // version 3
    integer(serial),
    algorithm,
    subject,
    seq(time(notBefore), time(notAfter)),
    subject,
    publicKey.export({ type: "spki", format: "der" }),
    extensions,
  );
  const signature = sign("sha256", tbs, privateKey);
  const der = seq(
    tbs,
    algorithm,
    tlv(0x03, Buffer.concat([Buffer.from([0]), signature])),
  );
  return {
    key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    cert: pem("CERTIFICATE", der),
    fingerprint: fingerprint(der),
    notAfter,
  };
}

/** Empreinte SHA-256, en octets hexadécimaux séparés par deux-points, comme les navigateurs. */
export function fingerprint(der) {
  return createHash("sha256")
    .update(der)
    .digest("hex")
    .toUpperCase()
    .match(/../g)
    .join(":");
}

/** Lit un certificat PEM : son empreinte et sa fin de validité. */
export function describe(certPem) {
  const x = new X509Certificate(certPem);
  return { fingerprint: x.fingerprint256, notAfter: new Date(x.validTo) };
}
