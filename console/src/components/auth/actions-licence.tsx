"use client";

import { Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import {
  claimLicenceAction,
  forgetLicenceAction,
  startLicenceAction,
} from "@/app/actions";
import { Card, CardHeader } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { tr } from "@/i18n";
import { useLocale } from "@/i18n/client";
import type { LicenceState } from "@/lib/agents/licence";

// Voir est gratuit, agir est payant (conception 2026-12-12-actions-payantes, section 8) : sans
// abonnement, ce que les actions font et comment les ajouter ; avec, la formule, les NAS admis
// et la date jusqu'à laquelle le jeton du jour vaut. La lecture ne dépend jamais de cette carte.

export function ActionsLicenceCard({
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

  return (
    <Card labelledBy="actions-licence">
      <CardHeader
        id="actions-licence"
        title={
          <span className="flex items-center gap-2">
            <Sparkles className="icon size-4" aria-hidden="true" />
            {t("Actions", "Actions")}
          </span>
        }
        meta={
          active
            ? licence?.plan === "perso"
              ? "Perso"
              : "Pro"
            : t("Perso or Pro", "Perso ou Pro")
        }
      />
      <div className="flex flex-col gap-3 px-[18px] pb-4">
        {active && licence ? (
          <>
            <p className="m-0 text-[14px] text-fg-2 leading-[1.5]">
              {t(
                `This hub (${licence.label ?? "Fulmar"}) can update DSM and packages and close SSH or Telnet, on an order you sign. ${licence.granted.length} of ${licence.nasLimit ?? 0} places used.`,
                `Ce hub (${licence.label ?? "Fulmar"}) peut mettre à jour DSM et les paquets et fermer SSH ou Telnet, sur un ordre que vous signez. ${licence.granted.length} place${licence.granted.length > 1 ? "s" : ""} prise${licence.granted.length > 1 ? "s" : ""} sur ${licence.nasLimit ?? 0}.`,
              )}
            </p>
            {licence.waiting.length ? (
              <p className="m-0 text-[14px] text-warn-text">
                {t(
                  `${licence.waiting.length} NAS wait for a place: a NAS you remove frees its place after fourteen days.`,
                  `${licence.waiting.length} NAS attendent une place : un NAS retiré libère la sienne au bout de quatorze jours.`,
                )}
              </p>
            ) : null}
            <p className="meta m-0">
              {licence.valid && until
                ? t(
                    `Today's token is valid until ${until}; the hub renews it every day.`,
                    `Le jeton du jour vaut jusqu'au ${until} ; le hub le renouvelle chaque jour.`,
                  )
                : t(
                    "No valid token yet: actions wait for the hub to reach Cape Pebble. Reading is not affected.",
                    "Pas encore de jeton valable : les actions attendent que le hub joigne Cape Pebble. La lecture n'en souffre pas.",
                  )}
              {licence.program
                ? t(
                    ` Actions program ${licence.program.version}, signed by Cape Pebble.`,
                    ` Programme des actions ${licence.program.version}, signé par Cape Pebble.`,
                  )
                : ""}
            </p>
            <div>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={forget}
              >
                {t(
                  "Remove the licence from this hub",
                  "Retirer la licence de ce hub",
                )}
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="m-0 text-[14px] text-fg-2 leading-[1.5]">
              {t(
                "Seeing is free, forever. Acting comes with Perso or Pro: update DSM and packages, close SSH or Telnet, from here, on an order signed with Touch ID or Face ID that each NAS checks itself. Without it, Fulmar keeps telling you what to do and where in DSM.",
                "Voir est gratuit, pour toujours. Agir vient avec Perso ou Pro : mettre à jour DSM et les paquets, fermer SSH ou Telnet, d'ici, sur un ordre signé d'un Touch ID ou d'un Face ID que chaque NAS vérifie lui-même. Sans abonnement, Fulmar continue de vous dire quoi faire et où dans DSM.",
              )}
            </p>
            {step === "idle" ? (
              <div className="flex flex-wrap gap-2">
                <a
                  className="btn btn-primary"
                  href={prices}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t("See Perso and Pro", "Voir Perso et Pro")}
                </a>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setStep("email")}
                >
                  {t("I have a plan", "J'ai un abonnement")}
                </button>
              </div>
            ) : null}
            {step === "email" ? (
              <form
                className="flex flex-col gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  ask();
                }}
              >
                <Field
                  label={t(
                    "Your account's email",
                    "Le courriel de votre compte",
                  )}
                  hint={t(
                    "Cape Pebble sends an eight-digit code there, valid 10 minutes.",
                    "Cape Pebble y envoie un code à huit chiffres, valable 10 minutes.",
                  )}
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
                <div>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={busy}
                  >
                    {t("Send the code", "Envoyer le code")}
                  </button>
                </div>
              </form>
            ) : null}
            {step === "code" ? (
              <form
                className="flex flex-col gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  claim();
                }}
              >
                <Field
                  label={t("Code received", "Code reçu")}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{8}"
                  maxLength={8}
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
                    className="btn btn-primary"
                    disabled={busy}
                  >
                    {t("Add the licence", "Ajouter la licence")}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={ask}
                  >
                    {t("Send again", "Renvoyer")}
                  </button>
                </div>
              </form>
            ) : null}
            <p className="meta m-0">
              {t(
                "Only your account's email, this hub's name and your NAS's random numbers go to Cape Pebble. Never a NAS name, an address or a reading.",
                "Seuls le courriel du compte, le nom de ce hub et les numéros tirés au hasard de vos NAS partent chez Cape Pebble. Jamais un nom de NAS, une adresse ni un relevé.",
              )}
            </p>
          </>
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
