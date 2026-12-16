"use client";

import {
  Fingerprint,
  KeyRound,
  Lock,
  LockOpen,
  ShieldCheck,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, useTransition } from "react";
import {
  beginPasskey,
  finishPasskey,
  removePasskey,
  setLock,
  setPasskeyRequired,
} from "@/app/lock-actions";
import { useGesture } from "@/components/auth/gesture";
import { Card, CardHeader } from "@/components/ui/card";
import { tr } from "@/i18n";
import { useLocale } from "@/i18n/client";
import { createPasskey, passkeysPossible } from "@/lib/auth/webauthn-browser";

// La page « Votre accès » : le verrou de la console et ses clés d'accès (conception du
// 2026-12-08). Chaque changement qui ouvre quelque chose passe par un geste.

type Key = {
  id: string;
  name: string;
  rpId: string;
  created: string;
  lastUsed: string | null;
  /** Créée sous le nom par lequel la console est ouverte en ce moment. */
  here: boolean;
  /** Peut signer des ordres (ES256, Ed25519) : les seize premiers caractères de sa clé brute,
   * ceux que la page « Vérifier un texte » montre pour chaque clé de la ligne K. Sinon null. */
  signs: string | null;
};

export function AccountSettings({
  locked,
  strict,
  rpId,
  keys,
}: {
  locked: boolean;
  /** Une clé d'accès est exigée pour se connecter. */
  strict: boolean;
  /** Le nom de la page, qui porte les clés d'accès ; null par une adresse IP. */
  rpId: string | null;
  keys: Key[];
}) {
  return (
    <>
      <LockCard locked={locked} />
      <PasskeysCard rpId={rpId} keys={keys} />
      <SignInCard strict={strict} keyHere={keys.some((k) => k.here)} />
    </>
  );
}

function LockCard({ locked }: { locked: boolean }) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const router = useRouter();
  const confirm = useGesture();
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const Icon = locked ? Lock : LockOpen;

  async function change(enabled: boolean) {
    setError(null);
    const proof = enabled
      ? { kind: "none" as const }
      : await confirm(
          "lock.off",
          t(
            "Turn the lock off: these actions will no longer ask for anything.",
            "Couper le verrou : ces actions ne demanderont plus rien.",
          ),
        );
    if (!proof) return;
    start(async () => {
      const result = await setLock(enabled, proof, lang);
      if (!result.ok) return setError(result.reason);
      router.refresh();
    });
  }

  return (
    <Card labelledBy="verrou">
      <CardHeader
        id="verrou"
        title={
          <span className="flex items-center gap-2">
            <Icon className="icon size-4" aria-hidden="true" />
            {t("The lock", "Le verrou")}
          </span>
        }
        meta={locked ? t("on", "actif") : t("off", "coupé")}
      />
      <div className="flex flex-col gap-3 px-[18px] pb-4">
        <p className="m-0 text-[14px] text-fg-2 leading-[1.5]">
          {locked
            ? t(
                "Preparing a NAS's link text, removing a NAS, pairing or forgetting a phone, adding or removing a passkey and turning this lock off ask for Touch ID, Face ID, a security key, or the console's password. It protects a tab left open and a stolen sign-in cookie; not an engine already broken into.",
                "Préparer le texte qui relie un NAS, retirer un NAS, appairer ou oublier un téléphone, ajouter ou retirer une clé d'accès et couper ce verrou demandent Touch ID, Face ID, une clé de sécurité, ou le mot de passe de la console. Il protège d'un onglet resté ouvert et d'un témoin de connexion volé ; pas d'un moteur déjà piraté.",
              )
            : t(
                "These actions go through without asking: a tab left open or a stolen sign-in cookie is enough to remove a NAS from watch or to pair a phone that reads everything. Adding a passkey still asks.",
                "Ces actions passent sans rien demander : un onglet resté ouvert ou un témoin de connexion volé suffisent pour retirer un NAS de la surveillance ou appairer un téléphone qui lit tout. Ajouter une clé d'accès demande toujours un geste.",
              )}
        </p>
        <div>
          <button
            type="button"
            className={locked ? "btn" : "btn btn-primary"}
            disabled={busy}
            onClick={() => change(!locked)}
          >
            {locked
              ? t("Turn the lock off…", "Couper le verrou…")
              : t("Turn the lock back on", "Rallumer le verrou")}
          </button>
        </div>
        {error ? (
          <p role="alert" className="m-0 text-[14px] text-crit-text">
            {error}
          </p>
        ) : null}
      </div>
    </Card>
  );
}

/** Comment on entre : le mot de passe, ou une clé d'accès exigée. Pour une console qu'on joint
 * d'ailleurs que de chez soi (proxy inversé, nom public), le mot de passe seul ne suffit pas. */
function SignInCard({
  strict,
  keyHere,
}: {
  strict: boolean;
  keyHere: boolean;
}) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const router = useRouter();
  const confirm = useGesture();
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  async function change(required: boolean) {
    setError(null);
    const proof = await confirm(
      "signin.strict",
      required
        ? t(
            "Require a passkey to sign in: confirm with the passkey itself. Every session is then closed, and you sign in again with it.",
            "Exiger une clé d'accès pour se connecter : confirmez avec la clé elle-même. Toutes les sessions sont ensuite fermées, et vous vous reconnectez avec elle.",
          )
        : t(
            "Let the password alone sign in again: confirm with the passkey itself.",
            "Laisser de nouveau le mot de passe seul ouvrir la console : confirmez avec la clé elle-même.",
          ),
    );
    if (!proof) return;
    start(async () => {
      const result = await setPasskeyRequired(required, proof, lang);
      if (!result.ok) return setError(result.reason);
      router.refresh();
    });
  }

  return (
    <Card labelledBy="connexion">
      <CardHeader
        id="connexion"
        title={
          <span className="flex items-center gap-2">
            <ShieldCheck className="icon size-4" aria-hidden="true" />
            {t("Signing in", "La connexion")}
          </span>
        }
        meta={
          strict
            ? t("passkey required", "clé d'accès exigée")
            : t("password or passkey", "mot de passe ou clé d'accès")
        }
      />
      <div className="flex flex-col gap-3 px-[18px] pb-4">
        <p className="m-0 text-[14px] text-fg-2 leading-[1.5]">
          {strict
            ? t(
                "Only a passkey opens this console: Touch ID, Face ID or a security key, under the name it was created for. The password alone opens nothing and confirms nothing, so there is nothing to guess from outside; keep a second passkey on another device. All passkeys lost: see “Forgotten password” in the guide (it takes access to the machine).",
                "Seule une clé d'accès ouvre cette console : Touch ID, Face ID ou une clé de sécurité, sous le nom où elle a été créée. Le mot de passe seul n'ouvre rien et ne confirme rien : de l'extérieur, il n'y a rien à deviner ; gardez une seconde clé sur un autre appareil. Toutes les clés perdues : voir « Mot de passe oublié » dans le guide (il faut la main sur la machine).",
              )
            : t(
                "The password opens this console, and so does a passkey. If the console can be reached from outside your network (a reverse proxy, a public name), require a passkey: a password can be guessed, phished or reused, a passkey cannot, and someone hammering the password can no longer lock you out.",
                "Le mot de passe ouvre cette console, une clé d'accès aussi. Si la console se joint d'ailleurs que de votre réseau (proxy inversé, nom public), exigez une clé d'accès : un mot de passe se devine, se vole ou se réutilise, pas une clé d'accès, et quelqu'un qui s'acharne sur le mot de passe ne peut plus vous fermer la porte.",
              )}
        </p>
        <div>
          <button
            type="button"
            className={strict ? "btn" : "btn btn-primary"}
            disabled={busy || (!strict && !keyHere)}
            onClick={() => change(!strict)}
          >
            {strict
              ? t(
                  "Allow the password again…",
                  "Admettre de nouveau le mot de passe…",
                )
              : t("Require a passkey…", "Exiger une clé d'accès…")}
          </button>
        </div>
        {!strict && !keyHere ? (
          <p className="meta m-0">
            {t(
              "Add a passkey under this name first (above).",
              "Ajoutez d'abord une clé d'accès sous ce nom (ci-dessus).",
            )}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="m-0 text-[14px] text-crit-text">
            {error}
          </p>
        ) : null}
      </div>
    </Card>
  );
}

function when(iso: string | null, lang: "en" | "fr"): string {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString(lang === "fr" ? "fr-FR" : "en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

function PasskeysCard({ rpId, keys }: { rpId: string | null; keys: Key[] }) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const router = useRouter();
  const confirm = useGesture();
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [possible, setPossible] = useState(false);
  const nameId = useId();
  useEffect(() => setPossible(passkeysPossible()), []);

  async function add() {
    setError(null);
    const proof = await confirm(
      "passkey.add",
      t(
        "Add a passkey to this console.",
        "Ajouter une clé d'accès à cette console.",
      ),
    );
    if (!proof) return;
    start(async () => {
      const options = await beginPasskey(proof, lang);
      if (!options.ok)
        return setError("reason" in options ? String(options.reason) : null);
      const made = await createPasskey(options);
      if (!made.ok) {
        if (made.error === "cancelled") return;
        return setError(
          made.error === "exists"
            ? t(
                "This device already has a passkey for this console.",
                "Cet appareil a déjà une clé d'accès pour cette console.",
              )
            : t(
                "The browser refused to create the passkey. Opened with a certificate warning accepted, browsers refuse it: see the installation guide, HTTPS section.",
                "Le navigateur a refusé de créer la clé d'accès. Ouverte avec un avertissement de certificat accepté, les navigateurs la refusent : voir le mode d'emploi, section HTTPS.",
              ),
        );
      }
      const done = await finishPasskey(
        options.challengeId,
        made.input,
        name || t("Passkey", "Clé d'accès"),
        lang,
      );
      if (!done.ok) return setError(done.reason);
      setName("");
      router.refresh();
    });
  }

  async function remove(key: Key) {
    setError(null);
    const proof = await confirm(
      `passkey.remove:${key.id}`,
      t(
        `Remove the passkey “${key.name}”.`,
        `Retirer la clé d'accès « ${key.name} ».`,
      ),
    );
    if (!proof) return;
    start(async () => {
      const result = await removePasskey(key.id, proof, lang);
      if (!result.ok) return setError(result.reason);
      router.refresh();
    });
  }

  return (
    <Card labelledBy="cles">
      <CardHeader
        id="cles"
        title={
          <span className="flex items-center gap-2">
            <Fingerprint className="icon size-4" aria-hidden="true" />
            {t("Passkeys", "Clés d'accès")}
          </span>
        }
        meta={t(
          "Touch ID, Face ID, Windows Hello, security key",
          "Touch ID, Face ID, Windows Hello, clé de sécurité",
        )}
      />
      {keys.length ? (
        <ul className="m-0 list-none p-0">
          {keys.map((key) => (
            <li
              key={key.id}
              className="row items-center justify-between gap-3 py-2.5"
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <KeyRound
                  className="icon size-4 shrink-0 text-fg-3"
                  aria-hidden="true"
                />
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-[14px]">{key.name}</span>
                  <span className="meta truncate">
                    {key.lastUsed
                      ? t(
                          `${key.rpId}, used ${when(key.lastUsed, lang)}`,
                          `${key.rpId}, servie le ${when(key.lastUsed, lang)}`,
                        )
                      : t(
                          `${key.rpId}, created ${when(key.created, lang)}`,
                          `${key.rpId}, créée le ${when(key.created, lang)}`,
                        )}
                    {key.here
                      ? ""
                      : t(" (another address)", " (autre adresse)")}
                  </span>
                  <span className="meta truncate">
                    {key.signs
                      ? t(
                          `Can sign orders, key ${key.signs}…`,
                          `Peut signer des ordres, clé ${key.signs}…`,
                        )
                      : t(
                          "Cannot sign orders (Windows Hello)",
                          "Ne peut pas signer d'ordres (Windows Hello)",
                        )}
                  </span>
                </span>
              </span>
              <button
                type="button"
                className="btn shrink-0"
                disabled={busy}
                onClick={() => remove(key)}
              >
                {t("Remove…", "Retirer…")}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-col gap-3 px-[18px] pt-1 pb-4">
        {rpId && possible ? (
          <>
            <p className="m-0 text-[14px] text-fg-2 leading-[1.5]">
              {keys.some((k) => k.here)
                ? t(
                    `Add one per device that opens the console as ${rpId}. The private key never leaves the device; the console keeps only the public key.`,
                    `Ajoutez-en une par appareil qui ouvre la console sous ${rpId}. La clé privée ne quitte jamais l'appareil ; la console ne garde que la clé publique.`,
                  )
                : t(
                    `Confirm with Touch ID or Face ID rather than typing the password. The key is made for ${rpId}; the private key never leaves the device, the console keeps only the public key.`,
                    `Confirmez par Touch ID ou Face ID plutôt qu'en tapant le mot de passe. La clé est faite pour ${rpId} ; la clé privée ne quitte jamais l'appareil, la console ne garde que la clé publique.`,
                  )}
            </p>
            <div className="flex flex-wrap items-end gap-2">
              <label
                htmlFor={nameId}
                className="flex min-w-[200px] flex-1 flex-col gap-1.5"
              >
                <span className="text-[13px] text-fg-2">
                  {t("Name of this device", "Nom de cet appareil")}
                </span>
                <input
                  id={nameId}
                  className="field"
                  maxLength={64}
                  placeholder={t("MacBook of the office", "MacBook du bureau")}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={add}
              >
                <Fingerprint className="icon size-4" aria-hidden="true" />
                {busy
                  ? t("Waiting for your device…", "En attente de l'appareil…")
                  : t("Add a passkey", "Ajouter une clé d'accès")}
              </button>
            </div>
          </>
        ) : (
          <p className="m-0 text-[14px] text-fg-2 leading-[1.5]">
            {rpId
              ? t(
                  "This browser cannot make a passkey here. The console's password confirms each action.",
                  "Ce navigateur ne sait pas faire de clé d'accès ici. Le mot de passe de la console confirme chaque action.",
                )
              : t(
                  "Opened by an IP address, the console cannot have a passkey: browsers tie a passkey to a name. Open it by its name, with a certificate your device trusts (DSM's reverse proxy gives both, installation guide, HTTPS section). Until then, the console's password confirms each action.",
                  "Ouverte par une adresse IP, la console ne peut pas avoir de clé d'accès : les navigateurs lient une clé d'accès à un nom. Ouvrez-la par son nom, avec un certificat que l'appareil approuve (le proxy inversé de DSM donne les deux, mode d'emploi, section HTTPS). D'ici là, le mot de passe de la console confirme chaque action.",
                )}
          </p>
        )}
        {error ? (
          <p role="alert" className="m-0 text-[14px] text-crit-text">
            {error}
          </p>
        ) : null}
      </div>
    </Card>
  );
}
