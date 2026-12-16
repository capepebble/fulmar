import { randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { hashPassword, verifyPassword } from "./password";
import type { Passkey } from "./webauthn";

// Le compte, la clé de session et le code d'installation de la console du projet, en fichiers
// privés (mode 600) dans son dossier de données. Le contrôle d'accès les lit sans base.

function writePrivate(path: string, text: string): void {
  const tmp = `${path}.tmp`;
  rmSync(tmp, { force: true });
  writeFileSync(tmp, text, { mode: 0o600, flag: "wx" });
  renameSync(tmp, path);
}

/** « 12345 67890 » : le code se lit plus sûrement en deux groupes. */
export function formatInstallCode(code: string): string {
  return `${code.slice(0, 5)} ${code.slice(5)}`;
}

export class AuthStore {
  constructor(private readonly dir: string) {}

  private path(name: string): string {
    return join(this.dir, name);
  }

  private ensureDir(): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
  }

  hasAccount(): boolean {
    return existsSync(this.path("account.json"));
  }

  private storedHash(): string | null {
    try {
      const raw = JSON.parse(readFileSync(this.path("account.json"), "utf8"));
      return typeof raw?.hash === "string" ? raw.hash : null;
    } catch {
      return null;
    }
  }

  async createAccount(password: string): Promise<void> {
    if (this.hasAccount()) throw new Error("Le compte existe déjà.");
    this.ensureDir();
    const hash = await hashPassword(password);
    writeFileSync(
      this.path("account.json"),
      JSON.stringify({ v: 1, hash, created: new Date().toISOString() }),
      { mode: 0o600, flag: "wx" },
    );
    rmSync(this.path("install-code"), { force: true });
    // Un nouveau compte (premier ou mot de passe oublié) repart sans clé d'accès, verrou actif.
    rmSync(this.path("passkeys.json"), { force: true });
    rmSync(this.path("lock.json"), { force: true });
    // Et sans clé d'accès exigée : le mot de passe qu'on vient de choisir ouvre la console.
    rmSync(this.path("signin.json"), { force: true });
  }

  async checkPassword(password: string): Promise<boolean> {
    const hash = this.storedHash();
    return hash ? verifyPassword(password, hash) : false;
  }

  async changePassword(password: string): Promise<void> {
    const hash = await hashPassword(password);
    writePrivate(
      this.path("account.json"),
      JSON.stringify({ v: 1, hash, changed: new Date().toISOString() }),
    );
    this.rotateSessionKey();
  }

  sessionKey(): Buffer {
    const file = this.path("session.key");
    if (existsSync(file)) {
      const key = Buffer.from(readFileSync(file, "utf8").trim(), "hex");
      if (key.length === 32) return key;
    }
    this.ensureDir();
    const key = randomBytes(32);
    writePrivate(file, key.toString("hex"));
    return key;
  }

  rotateSessionKey(): void {
    this.ensureDir();
    writePrivate(this.path("session.key"), randomBytes(32).toString("hex"));
  }

  /** Le verrou de la console (conception du 2026-12-08) : actif tant qu'on ne l'a pas coupé. */
  lockEnabled(): boolean {
    try {
      const raw = JSON.parse(readFileSync(this.path("lock.json"), "utf8"));
      return raw?.enabled !== false;
    } catch {
      return true;
    }
  }

  setLock(enabled: boolean): void {
    this.ensureDir();
    writePrivate(
      this.path("lock.json"),
      JSON.stringify({ v: 1, enabled, changed: new Date().toISOString() }),
    );
  }

  /** « Exiger une clé d'accès pour se connecter » (revue du 2026-12-16) : coupé par défaut.
   * Allumé, le mot de passe seul n'ouvre plus la console, tant qu'il reste une clé d'accès. */
  passkeyRequired(): boolean {
    try {
      const raw = JSON.parse(readFileSync(this.path("signin.json"), "utf8"));
      return raw?.passkeyRequired === true;
    } catch {
      return false;
    }
  }

  setPasskeyRequired(required: boolean): void {
    this.ensureDir();
    writePrivate(
      this.path("signin.json"),
      JSON.stringify({
        v: 1,
        passkeyRequired: required,
        changed: new Date().toISOString(),
      }),
    );
  }

  /** Les clés d'accès de la console ; une entrée mal formée est ignorée. */
  passkeys(): Passkey[] {
    try {
      const raw = JSON.parse(readFileSync(this.path("passkeys.json"), "utf8"));
      const keys: unknown[] = Array.isArray(raw?.keys) ? raw.keys : [];
      return keys.filter(isPasskey);
    } catch {
      return [];
    }
  }

  private savePasskeys(keys: Passkey[]): void {
    this.ensureDir();
    writePrivate(this.path("passkeys.json"), JSON.stringify({ v: 1, keys }));
  }

  addPasskey(key: Passkey): void {
    const keys = this.passkeys();
    if (keys.some((k) => k.id === key.id)) return;
    this.savePasskeys([...keys, key]);
  }

  /** Retire une clé d'accès, sauf la dernière tant qu'une clé est exigée pour se connecter. La
   * lecture, la décision et l'écriture d'un seul tenant : deux retraits partis ensemble ne
   * peuvent pas vider la liste. */
  removePasskeyUnlessLast(id: string): "removed" | "missing" | "last" {
    const keys = this.passkeys();
    if (!keys.some((k) => k.id === id)) return "missing";
    if (this.passkeyRequired() && keys.length === 1) return "last";
    return this.removePasskey(id) ? "removed" : "missing";
  }

  removePasskey(id: string): boolean {
    const keys = this.passkeys();
    const kept = keys.filter((k) => k.id !== id);
    if (kept.length === keys.length) return false;
    this.savePasskeys(kept);
    return true;
  }

  /** Une clé vient de servir : son compteur et l'heure. */
  usedPasskey(id: string, counter: number, at: string): void {
    this.savePasskeys(
      this.passkeys().map((k) =>
        k.id === id ? { ...k, counter, lastUsed: at } : k,
      ),
    );
  }

  /** Le code d'installation, tiré une fois ; null quand le compte existe. */
  installCode(): string | null {
    if (this.hasAccount()) return null;
    const file = this.path("install-code");
    if (existsSync(file)) {
      const code = readFileSync(file, "utf8").trim();
      if (/^\d{10}$/.test(code)) return code;
    }
    this.ensureDir();
    const code = Array.from({ length: 10 }, () => randomInt(10)).join("");
    writePrivate(file, code);
    return code;
  }

  /** Vrai si le code est le bon ; il ne sert alors plus. */
  consumeInstallCode(given: string): boolean {
    const file = this.path("install-code");
    if (!existsSync(file)) return false;
    const code = readFileSync(file, "utf8").trim();
    const typed = Buffer.from(given.replace(/\D/g, ""));
    const expected = Buffer.from(code);
    const ok =
      typed.length === expected.length && timingSafeEqual(typed, expected);
    if (ok) rmSync(file, { force: true });
    return ok;
  }
}

function isPasskey(v: unknown): v is Passkey {
  const k = v as Partial<Passkey> | null;
  return (
    !!k &&
    typeof k === "object" &&
    typeof k.id === "string" &&
    typeof k.publicKey === "string" &&
    typeof k.alg === "number" &&
    typeof k.counter === "number" &&
    typeof k.rpId === "string" &&
    typeof k.origin === "string" &&
    typeof k.name === "string" &&
    typeof k.created === "string"
  );
}
