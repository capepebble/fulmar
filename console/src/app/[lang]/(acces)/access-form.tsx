"use client";

import {
  startTransition,
  useActionState,
  useEffect,
  useRef,
  useState,
} from "react";
import { tr } from "@/i18n";
import { useLocale } from "@/i18n/client";
import type { FormState } from "./actions";

/** Le formulaire d'une page d'accès : champs, erreur lue à voix haute, un seul bouton. Un refus
 * garde la saisie et mène au champ à corriger : avant, un mauvais code d'installation effaçait aussi
 * les deux mots de passe déjà tapés (React vide un formulaire après son action ; 2026-12-24). */
export function AccessForm({
  action,
  submit,
  pending,
  children,
}: {
  action: (prev: FormState, form: FormData) => Promise<FormState>;
  submit: string;
  pending: string;
  children: React.ReactNode;
}) {
  const lang = useLocale();
  const [state, run, busy] = useActionState(action, {});
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!state.error || !state.field) return;
    const field = form.current?.elements.namedItem(state.field);
    if (field instanceof HTMLInputElement) {
      field.focus();
      field.select();
    }
  }, [state]);
  return (
    <form
      ref={form}
      // Sans JavaScript, le formulaire part quand même.
      action={run}
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        startTransition(() => run(data));
      }}
      className="flex flex-col gap-4"
    >
      {children}
      {state.error ? (
        <p role="alert" className="m-0 text-body text-crit-text">
          {state.error[lang]}
        </p>
      ) : null}
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {busy ? pending : submit}
      </button>
    </form>
  );
}

export { Field } from "@/components/ui/field";

/** Sur le réseau local sans HTTPS, le dire : le mot de passe passe en clair. */
export function PlainHttpNotice() {
  const lang = useLocale();
  const [plain, setPlain] = useState(false);
  useEffect(() => setPlain(window.location.protocol === "http:"), []);
  if (!plain) return null;
  return (
    <p className="meta m-0">
      {tr(lang, {
        en: "Unencrypted connection: on a network you do not control, open the console over HTTPS, through DSM's reverse proxy.",
        fr: "Connexion non chiffrée : sur un réseau que vous ne maîtrisez pas, ouvrez la console en HTTPS, par le proxy inversé de DSM.",
      })}
    </p>
  );
}
