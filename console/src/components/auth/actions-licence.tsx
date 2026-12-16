"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import {
  claimLicenceAction,
  forgetLicenceAction,
  startLicenceAction,
} from "@/app/actions";
import { Field } from "@/components/ui/field";
import { More } from "@/components/ui/settings";
import { tr } from "@/i18n";
import { useLocale } from "@/i18n/client";
import type { LicenceState } from "@/lib/agents/licence";

// Voir est gratuit, agir est payant (conception 2026-12-12-actions-payantes, section 8) : sans
// abonnement, comment l'ajouter à ce hub (courriel, code reçu) ; avec, la formule, les places
// prises et la date jusqu'à laquelle le jeton du jour vaut. La lecture n'en dépend jamais.
// Première étape de Réglages › Actions (refonte du 2026-12-16).

export function PlanStep({
  licence,
}: {
  /** null : le hub ne répond pas, ou n'a pas de service de licence. */
  licence: LicenceState | null;
}) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const router = useRouter();
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<"idle" | "email" | "code">("idle");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [label, setLabel] = useState("");

  const prices =
    lang === "fr"
      ? "https://fulmar.watch/fr#prix"
      : "https://fulmar.watch/en#prices";
  const active = licence?.active === true;
  const until = licence?.until
    ? new Date(licence.until).toLocaleDateString(
        lang === "fr" ? "fr-FR" : "en-GB",
        {
          day: "numeric",
          month: "long",
        },
      )
    : null;

  function ask() {
    setError(null);
    start(async () => {
      const got = await startLicenceAction(email, lang);
      if (!got.ok) return setError(tr(lang, got.error));
      setStep("code");
    });
  }

  function claim() {
    setError(null);
    start(async () => {
      const got = await claimLicenceAction(email, code, label);
      if (!got.ok) return setError(tr(lang, got.error));
      setStep("idle");
      setCode("");
      router.refresh();
    });
  }

  function forget() {
    setError(null);
    start(async () => {
      if (!(await forgetLicenceAction()))
        return setError(
          t(
            "The hub did not answer: try again.",
            "Le hub n'a pas répondu : réessayez.",
          ),
        );
      router.refresh();
    });
  }

  const errorLine = error ? (
    <p role="alert" className="m-0 text-[13.5px] text-crit-text">
      {error}
    </p>
  ) : null;

  if (active && licence)
    return (
      <div className="flex flex-col gap-2">
        <p className="srow-d m-0">
          {t(
            `${licence.plan === "perso" ? "Perso" : "Pro"}, on this hub (${licence.label ?? "Fulmar"}): ${licence.granted.length} of ${licence.nasLimit ?? 0} places used.`,
            `${licence.plan === "perso" ? "Perso" : "Pro"}, sur ce hub (${licence.label ?? "Fulmar"}) : ${licence.granted.length} place${licence.granted.length > 1 ? "s" : ""} prise${licence.granted.length > 1 ? "s" : ""} sur ${licence.nasLimit ?? 0}.`,
          )}{" "}
          {licence.valid && until
            ? t(
                `Today's token is valid until ${until}; the hub renews it every day.`,
                `Le jeton du jour vaut jusqu'au ${until} ; le hub le renouvelle chaque jour.`,
              )
            : t(
                "No valid token yet: actions wait for the hub to reach Cape Pebble. Reading is not affected.",
                "Pas encore de jeton valable : les actions attendent que le hub joigne Cape Pebble. La lecture n'en souffre pas.",
              )}
        </p>
        {licence.waiting.length ? (
          <p className="m-0 text-[13px] text-warn-text">
            {t(
              `${licence.waiting.length} NAS wait for a place: a NAS you remove frees its place after fourteen days.`,
              `${licence.waiting.length} NAS attendent une place : un NAS retiré libère la sienne au bout de quatorze jours.`,
            )}
          </p>
        ) : null}
        <More label={t("Manage this plan", "Gérer cet abonnement")}>
          {licence.program ? (
            <span className="srow-d">
              {t(
                `Actions program ${licence.program.version}, signed by Cape Pebble.`,
                `Programme des actions ${licence.program.version}, signé par Cape Pebble.`,
              )}
            </span>
          ) : null}
          <div>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={forget}
            >
              {t(
                "Remove the plan from this hub",
                "Retirer l'abonnement de ce hub",
              )}
            </button>
          </div>
        </More>
        {errorLine}
      </div>
    );

  return (
    <div className="flex flex-col gap-3">
      <p className="srow-d m-0">
        {t(
          "Seeing is free, forever. Acting from here comes with Perso or Pro.",
          "Voir est gratuit, pour toujours. Agir d'ici vient avec Perso ou Pro.",
        )}
      </p>
      {step === "idle" ? (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="btn btn-primary h-8 px-3.5 text-[13px]"
            onClick={() => setStep("email")}
          >
            {t("I have a plan", "J'ai un abonnement")}
          </button>
          <a className="btn" href={prices} target="_blank" rel="noreferrer">
            {t("See Perso and Pro", "Voir Perso et Pro")}
          </a>
        </div>
      ) : null}
      {step === "email" ? (
        <form
          className="flex max-w-[420px] flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            ask();
          }}
        >
          <Field
            label={t("Your account's email", "Le courriel de votre compte")}
            hint={t(
              "Cape Pebble sends an eight-digit code there, valid 10 minutes.",
              "Cape Pebble y envoie un code à huit chiffres, valable 10 minutes.",
            )}
            type="email"
            autoComplete="email"
            autoFocus
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <div className="flex gap-2">
            <button
              type="submit"
              className="btn btn-primary h-9 px-4 text-[13.5px]"
              disabled={busy}
            >
              {t("Send the code", "Envoyer le code")}
            </button>
            <button
              type="button"
              className="btn h-9"
              onClick={() => setStep("idle")}
            >
              {t("Cancel", "Annuler")}
            </button>
          </div>
        </form>
      ) : null}
      {step === "code" ? (
        <form
          className="flex max-w-[420px] flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            claim();
          }}
        >
          <Field
            label={t("Code received", "Code reçu")}
            hint={t(`Sent to ${email}.`, `Envoyé à ${email}.`)}
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{8}"
            maxLength={8}
            autoFocus
            required
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
          />
          <Field
            label={t("Name of this hub", "Nom de ce hub")}
            hint={t(
              "To tell your hubs apart, at most five per account.",
              "Pour reconnaître vos hubs, cinq au plus par compte.",
            )}
            maxLength={60}
            placeholder={t("Office", "Bureau")}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
          <div className="flex gap-2">
            <button
              type="submit"
              className="btn btn-primary h-9 px-4 text-[13.5px]"
              disabled={busy}
            >
              {t("Add the plan", "Ajouter l'abonnement")}
            </button>
            <button
              type="button"
              className="btn h-9"
              disabled={busy}
              onClick={ask}
            >
              {t("Send again", "Renvoyer")}
            </button>
          </div>
        </form>
      ) : null}
      {errorLine}
    </div>
  );
}
