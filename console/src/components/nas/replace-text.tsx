"use client";

import { Check, Copy } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useState, useTransition } from "react";
import { replaceTextAction } from "@/app/actions";
import { useGesture } from "@/components/auth/gesture";
import { type Texts, tr } from "@/i18n";
import { useLocale } from "@/i18n/client";
import type { NasRights } from "@/lib/agents/actions-ready";
import {
  toggleAct,
  WRITE_ACT_LABEL,
  WRITE_ACT_ORDER,
  WRITE_ACT_SHORT,
  type WriteAct,
} from "@/lib/agents/releveur";
import { MISSING_TEXT } from "@/lib/agents/rights-words";
import { RightsChip } from "../rights/rights-chip";
import { AllowSwitches } from "../setup/allow-switches";
import { Field } from "../ui/field";
import { ReplaceProgress } from "./text-watch";

/** « Actions sur ce NAS » (réglages d'un NAS, refonte du 2026-12-16) : ce que son texte permet
 * sur ordre signé, et le geste pour le changer, c'est-à-dire un nouveau texte à coller à la
 * place de l'ancien dans la même tâche (conception 2026-12-11-ecritures-ordre-signe,
 * section 9). L'ancien texte vaut jusque-là. Le formulaire part de ce que le NAS permet déjà
 * et de l'adresse qu'il emploie : rien à retaper. */
export function ReplaceText({
  nasId,
  name,
  deposit,
  relay = false,
  reason,
  writers,
  licensed,
  rights = null,
  current = [],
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
  /** Ce que Fulmar peut sur ce NAS, et ce qui manque pour écrire ; null sans hub. */
  rights?: NasRights | null;
  /** Ce que le texte en place permet. */
  current?: WriteAct[];
}) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const headingId = useId();
  const [open, setOpen] = useState(false);
  // Arrivé par le bandeau du NAS ou par Réglages › Actions (#remplacer) : le formulaire est déjà
  // ouvert, et on y descend. Le bandeau mène aussi ici depuis cette même page : un lien vers la
  // même adresse ne remonte pas le composant, on écoute donc le clic lui-même.
  useEffect(() => {
    const reveal = () => {
      setOpen(true);
      requestAnimationFrame(() =>
        document
          .getElementById("remplacer")
          ?.scrollIntoView({ block: "start", behavior: "smooth" }),
      );
    };
    const fromHash = () => {
      if (window.location.hash === "#remplacer") reveal();
    };
    const fromClick = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('a[href$="#remplacer"]')) reveal();
    };
    fromHash();
    window.addEventListener("hashchange", fromHash);
    document.addEventListener("click", fromClick);
    return () => {
      window.removeEventListener("hashchange", fromHash);
      document.removeEventListener("click", fromClick);
    };
  }, []);
  const [address, setAddress] = useState(deposit);
  // On part de ce que le NAS permet déjà : remplacer un texte ne retire rien par oubli.
  const [allow, setAllow] = useState<WriteAct[]>(licensed ? current : []);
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
      className="flex scroll-mt-24 flex-col gap-2"
      aria-labelledby={headingId}
    >
      <h2 id={headingId} className="group-label">
        <span id="droits" className="scroll-mt-24" />
        {t("Rights and actions on this NAS", "Droits et actions sur ce NAS")}
      </h2>
      <div className="card">
        {rights ? (
          <div className="srow plain flex-col items-stretch gap-2 py-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="srow-t">
                {t("What Fulmar may do here", "Ce que Fulmar peut ici")}
              </span>
              <RightsChip mode={rights.mode} lang={lang} />
            </div>
            <p className="srow-d m-0">
              {rights.mode === "write"
                ? t(
                    `Read, and on an order you sign that the NAS checks itself: ${WRITE_ACT_ORDER.filter(
                      (a) => rights.allow.includes(a),
                    )
                      .map((a) => WRITE_ACT_SHORT[a].en)
                      .join(", ")}.`,
                    `Lire, et sur un ordre que vous signez et que le NAS vérifie lui-même : ${WRITE_ACT_ORDER.filter(
                      (a) => rights.allow.includes(a),
                    )
                      .map((a) => WRITE_ACT_SHORT[a].fr)
                      .join(", ")}.`,
                  )
                : rights.missing
                  ? MISSING_TEXT[rights.missing][lang]
                  : null}
            </p>
            {rights.missing === "plan" ? (
              <div className="flex flex-wrap gap-2">
                <Link
                  href="/settings/actions"
                  className="btn btn-primary h-8 px-3.5 text-small"
                >
                  {t("Switch to Personal or Pro", "Passer à Perso ou Pro")}
                </Link>
              </div>
            ) : rights.missing === "key" ? (
              <div>
                <Link href="/settings/security#cles" className="btn">
                  {t("Create a passkey that signs", "Créer une clé qui signe")}
                </Link>
              </div>
            ) : null}
          </div>
        ) : null}
        {(open && !text ? [] : WRITE_ACT_ORDER).map((act) => (
          <div key={act} className="srow plain">
            <span className="srow-t flex-1">{WRITE_ACT_LABEL[act][lang]}</span>
            <span className="srow-v">
              {current.includes(act) ? (
                <span className="b b-ok">
                  <span className="b-dot" />
                  {t("Allowed", "Autorisé")}
                </span>
              ) : licensed && !text ? (
                // Le formulaire s'ouvre avec ce droit déjà allumé, les autres gardés.
                <button
                  type="button"
                  className="btn"
                  aria-label={`${t("Allow", "Autoriser")} : ${WRITE_ACT_LABEL[act][lang]}`}
                  onClick={() => {
                    if (!allow.includes(act)) setAllow(toggleAct(allow, act));
                    setOpen(true);
                  }}
                >
                  {t("Allow…", "Autoriser…")}
                </button>
              ) : (
                <span className="b b-off">
                  {t("Not allowed", "Non autorisé")}
                </span>
              )}
            </span>
          </div>
        ))}
        <div className="srow plain flex-col items-stretch gap-3 py-4">
          {reason ? (
            <p className="m-0 text-body text-fg-2">
              {reason === "older"
                ? t(
                    "This NAS's task comes from an earlier version of Fulmar: replace its text, once. The old text keeps working until then.",
                    "La tâche de ce NAS vient d'une version précédente de Fulmar : remplacez son texte, une seule fois. L'ancien texte vaut jusque-là.",
                  )
                : t(
                    "Nothing has arrived from this NAS since it was added. Prepare a new text (check the address), then paste it in place of the old one and run the task.",
                    "Rien n'est arrivé de ce NAS depuis son ajout. Préparez un nouveau texte (vérifiez l'adresse), puis collez-le à la place de l'ancien et exécutez la tâche.",
                  )}
            </p>
          ) : null}
          {text ? (
            <>
              <button
                type="button"
                className="btn btn-primary h-9 self-start px-4 text-small"
                onClick={copy}
              >
                {copied ? (
                  <Check className="size-4" aria-hidden="true" />
                ) : (
                  <Copy className="size-4" aria-hidden="true" />
                )}
                {copied
                  ? t("Copied", "Copié")
                  : t("Copy the text", "Copier le texte")}
              </button>
              <details className="more">
                <summary>{t("See the text", "Voir le texte")}</summary>
                <pre className="m-0 max-h-[220px] overflow-auto rounded-[10px] bg-surface-2 p-3 font-mono text-small leading-[1.5]">
                  {text}
                </pre>
              </details>
              <h4 className="m-0 mt-1 font-semibold text-body">
                {t("In DSM", "Dans DSM")}
              </h4>
              <ol className="m-0 flex list-none flex-col gap-2 p-0 text-body">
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
                      className="mt-px flex size-5 shrink-0 items-center justify-center rounded-full bg-accent-bg font-semibold text-caption text-accent tabular-nums"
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
                    "This hub's address, as the NAS reaches it",
                    "L'adresse de ce hub, vue du NAS",
                  )}
                  hint={
                    deposit
                      ? t(
                          "Remembered from the last text prepared. Change it only if this NAS reaches the hub by another address.",
                          "Retenue du dernier texte préparé. Ne la changez que si ce NAS joint le hub par une autre adresse.",
                        )
                      : undefined
                  }
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="nas.local:3420"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                />
              )}
              {licensed ? (
                <AllowSwitches
                  value={allow}
                  onChange={setAllow}
                  writers={writers}
                  lang={lang}
                  licensed={licensed}
                />
              ) : null}
              {error ? (
                <p role="alert" className="m-0 text-body text-crit-text">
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
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="srow-d min-w-[200px] flex-1">
                {licensed
                  ? t(
                      "What a NAS allows is written in its own text, out of this hub's reach: even a hacked hub could not give itself one more right. Changing it means a new text, pasted once in its DSM.",
                      "Ce qu'un NAS permet est écrit dans son propre texte, hors de portée de ce hub : même piraté, il ne pourrait pas se donner un droit de plus. Le changer, c'est un nouveau texte, collé une fois dans son DSM.",
                    )
                  : t(
                      "A new text is only needed if the hub changed address, or if the task was deleted in DSM.",
                      "Un nouveau texte ne sert que si le hub a changé d'adresse, ou si la tâche a été supprimée dans DSM.",
                    )}
              </span>
              <button
                type="button"
                className={
                  reason ? "btn btn-primary h-9 px-4 text-small" : "btn"
                }
                onClick={() => setOpen(true)}
              >
                {reason
                  ? t("Replace the text…", "Remplacer le texte…")
                  : licensed
                    ? t("Change…", "Modifier…")
                    : t("New text…", "Nouveau texte…")}
              </button>
            </div>
          )}
        </div>
      </div>
      {licensed || rights ? null : (
        <p className="group-note">
          {t(
            "Actions come with Personal or Pro; reading stays free. ",
            "Les actions viennent avec Perso ou Pro ; la lecture reste gratuite. ",
          )}
          <Link href="/settings/actions">
            {t("See the three steps", "Voir les trois étapes")}
          </Link>
        </p>
      )}
    </section>
  );
}
