"use client";

import { Fingerprint } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { tr } from "@/i18n";
import { useLocale } from "@/i18n/client";
import type { SignInOptions } from "@/lib/auth/gesture";
import { NO_PASSKEY_ANSWER } from "@/lib/auth/passkey-words";
import { passkeyGesture, passkeysPossible } from "@/lib/auth/webauthn-browser";
import { passkeySignIn, passkeySignInOptions } from "../actions";

type Ready = Extract<SignInOptions, { available: true }>;

/** Se connecter par Touch ID, Face ID ou une clé de sécurité, quand une clé d'accès existe sous
 * le nom de cette page. Le défi est demandé d'avance : le clic ouvre aussitôt la feuille du
 * système. Rien ne s'affiche sans clé, ni par une adresse IP. */
export function PasskeySignIn() {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const [options, setOptions] = useState<Ready | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const prepare = useCallback(async () => {
    if (!passkeysPossible()) return;
    try {
      const o = await passkeySignInOptions();
      setOptions(o.available ? o : null);
    } catch {
      setOptions(null);
    }
  }, []);

  useEffect(() => {
    void prepare();
  }, [prepare]);

  if (!options) return null;

  async function touch(o: Ready) {
    setBusy(true);
    setError(null);
    const assertion = await passkeyGesture(o);
    if (assertion) {
      const next = new URLSearchParams(window.location.search).get("next");
      const result = await passkeySignIn(
        { kind: "passkey", challengeId: o.challengeId, assertion },
        next,
      );
      // Connecté : la page est redirigée, rien ne revient ici.
      if (result?.error) setError(result.error[lang]);
    } else setError(NO_PASSKEY_ANSWER[lang]);
    // Annulé ou refusé : le défi a servi ou va expirer, un autre est prêt pour le clic suivant.
    await prepare();
    setBusy(false);
  }

  return (
    <div className="flex flex-col gap-3">
      <button
        type="button"
        className="btn btn-primary justify-center"
        onClick={() => touch(options)}
        disabled={busy}
      >
        <Fingerprint className="icon size-4" aria-hidden="true" />
        {busy
          ? t("Waiting for your device…", "En attente de l'appareil…")
          : t(
              "Sign in with Touch ID or a passkey",
              "Se connecter par Touch ID ou une clé d'accès",
            )}
      </button>
      {error ? (
        <p role="alert" className="m-0 text-[14px] text-crit-text">
          {error}
        </p>
      ) : null}
      <p className="meta m-0 text-center">
        {t("or with the password", "ou par le mot de passe")}
      </p>
    </div>
  );
}
