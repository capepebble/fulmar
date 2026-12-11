import {
  createHash,
  generateKeyPairSync,
  type KeyObject,
  randomBytes,
  sign,
} from "node:crypto";
import {
  type AssertionInput,
  b64url,
  type RegistrationInput,
} from "./webauthn";

// Un authentificateur logiciel : il fabrique ce que rend `navigator.credentials` (create, get),
// signé par une vraie clé, pour éprouver la vérification de la console sans navigateur.

export const ORIGIN = "https://nas.example.com:3411";
export const RP_ID = "nas.example.com";
export const UP = 0x01;
export const UV = 0x04;
const AT = 0x40;

export type Alg = -7 | -257 | -8;

function keys(alg: Alg): { privateKey: KeyObject; publicKey: KeyObject } {
  if (alg === -7) return generateKeyPairSync("ec", { namedCurve: "P-256" });
  if (alg === -257) return generateKeyPairSync("rsa", { modulusLength: 2048 });
  return generateKeyPairSync("ed25519");
}

export function authenticator(alg: Alg = -7) {
  const pair = keys(alg);
  const credId = randomBytes(16);
  let counter = 0;
  const id = b64url(credId);

  function authData(rpId: string, flags: number, attested: boolean): Buffer {
    const head = Buffer.alloc(37);
    createHash("sha256").update(rpId).digest().copy(head, 0);
    head[32] = flags | (attested ? AT : 0);
    head.writeUInt32BE(counter, 33);
    if (!attested) return head;
    const len = Buffer.alloc(2);
    len.writeUInt16BE(credId.length);
    // Une clé COSE quelconque : la console prend la clé publique que donne le navigateur.
    return Buffer.concat([
      head,
      Buffer.alloc(16),
      len,
      credId,
      Buffer.from([0xa0]),
    ]);
  }

  function clientData(type: string, challenge: string, origin: string): Buffer {
    return Buffer.from(
      JSON.stringify({ type, challenge, origin, crossOrigin: false }),
    );
  }

  return {
    id,
    create(
      challenge: string,
      o: { origin?: string; rpId?: string; flags?: number; type?: string } = {},
    ): RegistrationInput {
      return {
        id,
        clientDataJSON: b64url(
          clientData(
            o.type ?? "webauthn.create",
            challenge,
            o.origin ?? ORIGIN,
          ),
        ),
        authenticatorData: b64url(
          authData(o.rpId ?? RP_ID, o.flags ?? UP | UV, true),
        ),
        publicKey: b64url(
          pair.publicKey.export({ type: "spki", format: "der" }),
        ),
        alg,
      };
    },
    get(
      challenge: string,
      o: {
        origin?: string;
        rpId?: string;
        flags?: number;
        type?: string;
        counter?: number;
        tamper?: boolean;
      } = {},
    ): AssertionInput {
      if (o.counter !== undefined) counter = o.counter;
      const data = authData(o.rpId ?? RP_ID, o.flags ?? UP | UV, false);
      const client = clientData(
        o.type ?? "webauthn.get",
        challenge,
        o.origin ?? ORIGIN,
      );
      const signed = Buffer.concat([
        data,
        createHash("sha256").update(client).digest(),
      ]);
      const signature = sign(
        alg === -8 ? null : "sha256",
        signed,
        pair.privateKey,
      );
      if (o.tamper) signature[signature.length - 1] ^= 0xff;
      return {
        id,
        clientDataJSON: b64url(client),
        authenticatorData: b64url(data),
        signature: b64url(signature),
      };
    },
  };
}
