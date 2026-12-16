"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useId, useState, useTransition } from "react";
import { replaceTextAction } from "@/app/actions";
import { useGesture } from "@/components/auth/gesture";
import { type Texts, tr } from "@/i18n";
import { useLocale } from "@/i18n/client";
import type { WriteAct } from "@/lib/agents/releveur";
import { AllowSwitches } from "../setup/allow-switches";
import { Field } from "../ui/field";
import { ReplaceProgress } from "./text-watch";

/** « Remplacer le texte » : un nouveau texte pour un NAS déjà relié, pour lui permettre d'autres
 * actions sur ordre signé ou d'autres clés (conception 2026-12-11-ecritures-ordre-signe,
 * section 9). L'ancien texte vaut jusqu'à ce que le nouveau soit collé dans la même tâche. */
export function ReplaceText({
  nasId,
  name,
  deposit,
  relay = false,
  reason,
  writers,
  licensed,
}: {
  nasId: string;
  name: string;
  deposit: string;
  /** Relié par le relais : il garde sa boîte, aucune adresse à donner. */
  relay?: boolean;
  /** Pourquoi le remplacer : une tâche d'une version précédente, ou rien reçu depuis l'ajout. */
  reason?: "older" | "silent";
  writers: number;
  /** Le hub a une licence des actions (Perso ou Pro). */
  licensed: boolean;
}) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const headingId = useId();
  const [open, setOpen] = useState(false);
  // Arrivé par le bandeau du NAS (#remplacer) : le formulaire est déjà ouvert.
  useEffect(() => {
    if (window.location.hash !== "#remplacer") return;
    setOpen(true);
    // La section est loin dans la page : on y descend, une fois le formulaire ouvert.
    requestAnimationFrame(() =>
      document
        .getElementById("remplacer")
        ?.scrollIntoView({ block: "start", behavior: "smooth" }),
    );
  }, []);
  const [address, setAddress] = useState(deposit);
  const [allow, setAllow] = useState<WriteAct[]>([]);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<Texts | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, start] = useTransition();
  const confirm = useGesture();

  async function prepare() {
    setError(null);
    const proof = await confirm(
      `nas.text:${nasId}`,
      t(
        `Prepare a new text for ${name}.`,
        `Préparer un nouveau texte pour ${name}.`,
      ),
    );
    if (!proof) return;
    const form = new FormData();
    if (relay) form.set("relay", "1");
    else form.set("deposit", address);
    for (const act of allow) form.append("allow", act);
    start(async () => {
      const result = await replaceTextAction(nasId, form, proof);
      if (!result.ok) return setError(result.error);
      setText(result.text);
    });
  }

  async function copy() {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <section
      id="remplacer"
      className="card flex scroll-mt-24 flex-col gap-3 p-5"
      aria-labelledby={headingId}
    >
      <h3 id={headingId} className="m-0 font-semibold text-[15px]">
        {t("Replace the text", "Remplacer le texte")}
      </h3>
      <p className="m-0 text-[14px] text-fg-2">
        {reason === "older"
          ? t(
              "This NAS's task comes from an earlier version of Fulmar: replace its text, once. The old text keeps working until then.",
              "La tâche de ce NAS vient d'une version précédente de Fulmar : remplacez son texte, une seule fois. L'ancien texte vaut jusque-là.",
            )
          : reason === "silent"
            ? t(
                "Nothing has arrived from this NAS since it was added. Prepare a new text (check the address), then paste it in place of the old one and run the task.",
                "Rien n'est arrivé de ce NAS depuis son ajout. Préparez un nouveau texte (vérifiez l'adresse), puis collez-le à la place de l'ancien et exécutez la tâche.",
              )
            : t(
                "To let this NAS update DSM, update its packages or close SSH and Telnet on a signed order, or to change the passkeys that sign: a new text, pasted in place of the old one in the same “Fulmar” task. The old text keeps working until then.",
                "Pour permettre à ce NAS de mettre à jour DSM, ses paquets ou de fermer SSH et Telnet sur ordre signé, ou pour changer les clés d'accès qui signent : un nouveau texte, collé à la place de l'ancien dans la même tâche « Fulmar ». L'ancien texte vaut jusque-là.",
              )}
      </p>
      {text ? (
        <>
          <button type="button" className="btn self-start" onClick={copy}>
            {copied ? (
              <Check className="size-4" aria-hidden="true" />
            ) : (
              <Copy className="size-4" aria-hidden="true" />
            )}
            {copied ? t("Copied", "Copié") : t("Copy", "Copier")}
          </button>
          <pre className="m-0 max-h-[260px] overflow-auto rounded-[10px] bg-surface-2 p-3 font-mono text-[11.5px] leading-[1.5]">
            {text}
          </pre>
          <h4 className="m-0 mt-1 font-semibold text-[14px]">
            {t("In DSM", "Dans DSM")}
          </h4>
          <ol className="m-0 flex list-none flex-col gap-2 p-0 text-[14px]">
            {[
              t(
                "Control Panel › Task Scheduler: select the “Fulmar” task, then Edit.",
                "Panneau de configuration › Planificateur de tâches : sélectionnez la tâche « Fulmar », puis Modifier.",
              ),
              t(
                "Task Settings tab: select all the old text under “Run command”, paste the new one in its place, then OK.",
                "Onglet Paramètres de tâche : sélectionnez tout l'ancien texte sous « Exécuter la commande », collez le nouveau à sa place, puis OK.",
              ),
              t(
                "Select the task again, then Run: without this, nothing starts before the NAS next restarts. DSM does not restart a task you edit.",
                "Sélectionnez de nouveau la tâche, puis Exécuter : sans ce geste, rien ne démarre avant le prochain redémarrage du NAS. DSM ne relance pas une tâche qu'on modifie.",
              ),
            ].map((step, i) => (
              <li key={step} className="flex gap-3">
                <span
                  aria-hidden="true"
                  className="mt-px flex size-5 shrink-0 items-center justify-center rounded-full bg-accent-bg font-semibold text-[11.5px] text-accent tabular-nums"
                >
                  {i + 1}
                </span>
                <span>{step}</span>
              </li>
            ))}
          </ol>
          <ReplaceProgress nasId={nasId} />
          <p className="meta m-0">
            {t(
              "You can check the text on fulmar.watch/en/verify before pasting. Its one-time token is valid 24 hours.",
              "Vous pouvez vérifier le texte sur fulmar.watch/fr/verifier avant de le coller. Son jeton à usage unique vaut 24 heures.",
            )}
          </p>
        </>
      ) : open ? (
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            prepare();
          }}
        >
          {relay ? (
            <p className="meta m-0">
              {t(
                "This NAS goes through the Fulmar relay: it keeps its box, no address to give.",
                "Ce NAS passe par le relais de Fulmar : il garde sa boîte, aucune adresse à donner.",
              )}
            </p>
          ) : (
            <Field
              label={t(
                "Deposit address, as the NAS reaches it",
                "Adresse de dépôt, vue du NAS",
              )}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="nas.local:3420"
              autoCapitalize="none"
              spellCheck={false}
              required
            />
          )}
          <AllowSwitches
            value={allow}
            onChange={setAllow}
            writers={writers}
            lang={lang}
            licensed={licensed}
          />
          {error ? (
            <p role="alert" className="m-0 text-[14px] text-crit-text">
              {error[lang]}
            </p>
          ) : null}
          <button
            type="submit"
            className="btn btn-primary self-start"
            disabled={busy || (allow.length > 0 && !writers)}
          >
            {busy
              ? t("Preparing the text…", "Préparation du texte…")
              : t("Prepare the new text", "Préparer le nouveau texte")}
          </button>
        </form>
      ) : (
        <button
          type="button"
          className="btn self-start"
          onClick={() => setOpen(true)}
        >
          {t("Replace the text", "Remplacer le texte")}
        </button>
      )}
    </section>
  );
}
