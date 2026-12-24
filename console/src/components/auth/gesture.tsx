"use client";

import { Fingerprint } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { gestureFor } from "@/app/lock-actions";
import { tr } from "@/i18n";
import { useLocale } from "@/i18n/client";
import type { GestureOptions, Proof } from "@/lib/auth/gesture";
import { passkeyGesture, passkeysPossible } from "@/lib/auth/webauthn-browser";

// Le verrou de la console, côté page (conception du 2026-12-08) : avant une action engageante,
// `confirm(but, libellé)` obtient le geste. Touch ID, Face ID ou une clé de sécurité d'abord,
// directement par la feuille du système quand une clé d'accès existe pour ce nom ; sinon, ou si
// la personne y renonce, une fenêtre demande le mot de passe de la console. Null : annulé.

type Confirm = (purpose: string, label: string) => Promise<Proof | null>;

const GestureContext = createContext<Confirm>(async () => ({ kind: "none" }));

/** Le geste avant une action engageante ; rend la preuve à joindre à l'action, ou null. */
export function useGesture(): Confirm {
  return useContext(GestureContext);
}

type Asking = {
  label: string;
  options: Extract<GestureOptions, { locked: true }>;
  resolve: (proof: Proof | null) => void;
};

export function GestureProvider({ children }: { children: ReactNode }) {
  const [asking, setAsking] = useState<Asking | null>(null);

  const confirm = useCallback<Confirm>(async (purpose, label) => {
    const options = await gestureFor(purpose);
    if (!options) return null;
    if (!options.locked) return { kind: "none" };
    if (options.keys.length && passkeysPossible()) {
      const assertion = await passkeyGesture(options);
      if (assertion)
        return { kind: "passkey", challengeId: options.challengeId, assertion };
    }
    return new Promise<Proof | null>((resolve) =>
      setAsking({ label, options, resolve }),
    );
  }, []);

  return (
    <GestureContext.Provider value={confirm}>
      {children}
      {asking ? (
        <GestureDialog
          asking={asking}
          done={(proof) => {
            asking.resolve(proof);
            setAsking(null);
          }}
        />
      ) : null}
    </GestureContext.Provider>
  );
}

function GestureDialog({
  asking,
  done,
}: {
  asking: Asking;
  done: (proof: Proof | null) => void;
}) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const ref = useRef<HTMLDialogElement>(null);
  const [password, setPassword] = useState("");
  const [touching, setTouching] = useState(false);
  const titleId = useId();
  const { options } = asking;
  const canTouch = options.keys.length > 0 && passkeysPossible();

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  async function touch() {
    setTouching(true);
    const assertion = await passkeyGesture(options);
    setTouching(false);
    if (assertion)
      done({ kind: "passkey", challengeId: options.challengeId, assertion });
  }

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        done(null);
      }}
      className="m-auto w-[min(400px,calc(100vw-32px))] rounded-[14px] border-0 bg-[var(--surface)] p-0 text-[var(--text)] shadow-[0_24px_64px_rgba(0,0,0,0.28)] backdrop:bg-black/30 backdrop:backdrop-blur-sm"
    >
      <form
        className="flex flex-col gap-4 px-5 pt-5 pb-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (password) done({ kind: "password", password });
        }}
      >
        <div className="flex flex-col gap-1">
          <h2 id={titleId} className="m-0 font-semibold text-lead">
            {t("Confirm it's you", "Confirmez que c'est bien vous")}
          </h2>
          <p className="meta m-0 text-body">{asking.label}</p>
        </div>
        {canTouch ? (
          <button
            type="button"
            className="btn btn-primary justify-center"
            onClick={touch}
            disabled={touching}
          >
            <Fingerprint className="icon size-4" aria-hidden="true" />
            {touching
              ? t("Waiting for your device…", "En attente de l'appareil…")
              : t("Use Touch ID or a passkey", "Touch ID ou une clé d'accès")}
          </button>
        ) : null}
        <label className="flex flex-col gap-1.5">
          <span className="text-small text-fg-2">
            {canTouch
              ? t(
                  "Or the console's password",
                  "Ou le mot de passe de la console",
                )
              : t("The console's password", "Le mot de passe de la console")}
          </span>
          <input
            type="password"
            className="field"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoFocus={!canTouch}
          />
        </label>
        <div className="flex items-center justify-end gap-2">
          <button type="button" className="btn" onClick={() => done(null)}>
            {t("Cancel", "Annuler")}
          </button>
          <button
            type="submit"
            className={canTouch ? "btn" : "btn btn-primary"}
            disabled={!password}
          >
            {t("Confirm", "Confirmer")}
          </button>
        </div>
      </form>
    </dialog>
  );
}
