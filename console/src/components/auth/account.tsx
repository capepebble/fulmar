"use client";

import {
  Fingerprint,
  KeyRound,
  Lock,
  LockOpen,
  LogOut,
  ShieldCheck,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, useTransition } from "react";
import { signOut } from "@/app/[lang]/(acces)/actions";
import {
  beginPasskey,
  finishPasskey,
  removePasskey,
  setLock,
  setPasskeyRequired,
} from "@/app/lock-actions";
import { useGesture } from "@/components/auth/gesture";
import { Glyph, Group, More } from "@/components/ui/settings";
import { tr } from "@/i18n";
import { useLocale } from "@/i18n/client";
import { createPasskey, passkeysPossible } from "@/lib/auth/webauthn-browser";

// Réglages › Connexion et sécurité : les clés d'accès, la façon d'entrer, le verrou des gestes
// sensibles (conception du 2026-12-08), la déconnexion. Chaque changement qui ouvre quelque
// chose passe par un geste. Une ligne par réglage, son état à côté, l'explication longue
// repliée (refonte du 2026-12-16).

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
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  return (
    <>
      <PasskeysCard rpId={rpId} keys={keys} />
      <Group
        id="connexion"
        label={t("Signing in", "Connexion")}
        note={
          <More
            label={t(
              "What these two settings protect",
              "Ce que protègent ces deux réglages",
            )}
          >
            <span>
              {t(
                "Require a passkey: if the console can be reached from outside your network (a reverse proxy, a public name), a password can be guessed, phished or reused, a passkey cannot, and someone hammering the password can no longer lock you out. Keep a second passkey on another device. All passkeys lost: see “Forgotten password” in the guide (it takes access to the machine).",
                "Exiger une clé d'accès : si la console se joint d'ailleurs que de votre réseau (proxy inversé, nom public), un mot de passe se devine, se vole ou se réutilise, pas une clé d'accès, et quelqu'un qui s'acharne sur le mot de passe ne peut plus vous fermer la porte. Gardez une seconde clé sur un autre appareil. Toutes les clés perdues : voir « Mot de passe oublié » dans le guide (il faut la main sur la machine).",
              )}
            </span>
            <span>
              {t(
                "The lock: preparing a NAS's link text, removing a NAS, pairing or forgetting a phone, adding or removing a passkey ask for Touch ID, Face ID, a security key, or the console's password. It protects a tab left open and a stolen sign-in cookie; not a hub already broken into.",
                "Le verrou : préparer le texte qui relie un NAS, retirer un NAS, appairer ou oublier un téléphone, ajouter ou retirer une clé d'accès demandent Touch ID, Face ID, une clé de sécurité, ou le mot de passe de la console. Il protège d'un onglet resté ouvert et d'un témoin de connexion volé ; pas d'un hub déjà piraté.",
              )}
            </span>
          </More>
        }
      >
        <SignInCard strict={strict} keyHere={keys.some((k) => k.here)} />
        <LockCard locked={locked} />
        <form action={signOut} className="srow">
          <Glyph icon={LogOut} tone="gray" />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="srow-t">{t("Sign out", "Se déconnecter")}</span>
            <span className="srow-d">
              {t(
                "Of this console, on this browser",
                "De cette console, sur ce navigateur",
              )}
            </span>
          </span>
          <button type="submit" className="btn">
            {t("Sign out", "Se déconnecter")}
          </button>
        </form>
      </Group>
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
    <div className="srow flex-wrap" id="verrou">
      <Glyph icon={Icon} tone={locked ? "indigo" : "gray"} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="srow-t">
          {t("Lock on sensitive actions", "Verrou des gestes sensibles")}
        </span>
        <span className="srow-d">
          {locked
            ? t(
                "On: adding or removing a NAS, a phone or a passkey asks you to confirm it's you",
                "Actif : ajouter ou retirer un NAS, un téléphone ou une clé demande de confirmer que c'est vous",
              )
            : t(
                "Off: a tab left open is enough to remove a NAS or pair a phone that reads everything",
                "Coupé : un onglet resté ouvert suffit pour retirer un NAS ou appairer un téléphone qui lit tout",
              )}
        </span>
        {error ? (
          <span role="alert" className="text-[13px] text-crit-text">
            {error}
          </span>
        ) : null}
      </span>
      <button
        type="button"
        className={locked ? "btn" : "btn btn-primary h-8 px-3.5 text-[13px]"}
        disabled={busy}
        onClick={() => change(!locked)}
      >
        {locked ? t("Turn off…", "Couper…") : t("Turn back on", "Rallumer")}
      </button>
    </div>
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
    <div className="srow flex-wrap">
      <Glyph icon={ShieldCheck} tone={strict ? "green" : "gray"} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="srow-t">
          {t(
            "Require a passkey to sign in",
            "Exiger une clé d'accès pour entrer",
          )}
        </span>
        <span className="srow-d">
          {strict
            ? t(
                "On: the password alone opens nothing. Nothing to guess from outside",
                "Actif : le mot de passe seul n'ouvre rien. Rien à deviner de l'extérieur",
              )
            : keyHere
              ? t(
                  "Off: the password or a passkey opens the console. Turn it on before exposing the console to the Internet",
                  "Coupé : le mot de passe ou une clé d'accès ouvre la console. À activer avant d'exposer la console sur Internet",
                )
              : t(
                  "Add a passkey on this device first, just above",
                  "Ajoutez d'abord une clé d'accès sur cet appareil, juste au-dessus",
                )}
        </span>
        {error ? (
          <span role="alert" className="text-[13px] text-crit-text">
            {error}
          </span>
        ) : null}
      </span>
      <button
        type="button"
        className={
          strict || !keyHere ? "btn" : "btn btn-primary h-8 px-3.5 text-[13px]"
        }
        disabled={busy || (!strict && !keyHere)}
        onClick={() => change(!strict)}
      >
        {strict
          ? t("Allow the password again…", "Réadmettre le mot de passe…")
          : t("Require…", "Exiger…")}
      </button>
    </div>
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

  const canAdd = Boolean(rpId && possible);
  return (
    <Group
      id="cles"
      label={t("Passkeys", "Clés d'accès")}
      note={
        canAdd ? (
          t(
            `Touch ID, Face ID, Windows Hello or a security key, one per device that opens the console as ${rpId}. To sign orders, it takes a key from a Mac, an iPhone or a security key: a Windows Hello key opens the console but cannot sign. The private key never leaves the device.`,
            `Touch ID, Face ID, Windows Hello ou une clé de sécurité, une par appareil qui ouvre la console sous ${rpId}. Pour signer des ordres, il faut une clé d'un Mac, d'un iPhone ou une clé de sécurité : une clé Windows Hello ouvre la console mais ne signe pas. La clé privée ne quitte jamais l'appareil.`,
          )
        ) : rpId ? (
          t(
            "This browser cannot make a passkey here. The console's password confirms each action.",
            "Ce navigateur ne sait pas faire de clé d'accès ici. Le mot de passe de la console confirme chaque action.",
          )
        ) : (
          <>
            {t(
              "Opened by an IP address, the console cannot have a passkey: browsers tie a passkey to a name. Until then, the console's password confirms each action.",
              "Ouverte par une adresse IP, la console ne peut pas avoir de clé d'accès : les navigateurs lient une clé d'accès à un nom. D'ici là, le mot de passe de la console confirme chaque action.",
            )}{" "}
            <More label={t("How to get one", "Comment en avoir une")}>
              <span>
                {t(
                  "Open the console by its name, with a certificate your device trusts: DSM's reverse proxy gives both (installation guide, HTTPS section). With a certificate warning accepted, browsers refuse to create a passkey.",
                  "Ouvrez la console par son nom, avec un certificat que l'appareil approuve : le proxy inversé de DSM donne les deux (mode d'emploi, section HTTPS). Avec un avertissement de certificat accepté, les navigateurs refusent de créer une clé d'accès.",
                )}
              </span>
            </More>
          </>
        )
      }
    >
      {keys.map((key) => (
        <div key={key.id} className="srow flex-wrap">
          <Glyph icon={KeyRound} tone={key.signs ? "green" : "gray"} />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="srow-t truncate">{key.name}</span>
            <span className="srow-d truncate">
              {key.lastUsed
                ? t(
                    `${key.rpId}, used ${when(key.lastUsed, lang)}`,
                    `${key.rpId}, servie le ${when(key.lastUsed, lang)}`,
                  )
                : t(
                    `${key.rpId}, created ${when(key.created, lang)}`,
                    `${key.rpId}, créée le ${when(key.created, lang)}`,
                  )}
              {key.here ? "" : t(" (another address)", " (autre adresse)")}
            </span>
            <span className="srow-d truncate">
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
          <button
            type="button"
            className="btn shrink-0"
            disabled={busy}
            onClick={() => remove(key)}
          >
            {t("Remove…", "Retirer…")}
          </button>
        </div>
      ))}
      {canAdd ? (
        <div className={`srow flex-wrap ${keys.length ? "" : "plain"}`}>
          <Glyph icon={Fingerprint} tone="accent" />
          <label htmlFor={nameId} className="sr-only">
            {t("Name of this device", "Nom de cet appareil")}
          </label>
          <input
            id={nameId}
            className="field h-9 min-w-[180px] flex-1 text-[14px]"
            maxLength={64}
            placeholder={t(
              "Name of this device, e.g. Office MacBook",
              "Nom de cet appareil, par exemple MacBook du bureau",
            )}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-primary h-9 px-4 text-[13.5px]"
            disabled={busy}
            onClick={add}
          >
            {busy
              ? t("Waiting for your device…", "En attente de l'appareil…")
              : t("Add a passkey", "Ajouter une clé d'accès")}
          </button>
        </div>
      ) : keys.length ? null : (
        <div className="srow">
          <Glyph icon={Fingerprint} tone="gray" />
          <span className="srow-d">
            {t("No passkey yet", "Aucune clé d'accès pour l'instant")}
          </span>
        </div>
      )}
      {error ? (
        <p role="alert" className="m-0 px-4 pb-3 text-[13.5px] text-crit-text">
          {error}
        </p>
      ) : null}
    </Group>
  );
}
