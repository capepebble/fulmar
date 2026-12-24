import { Check } from "lucide-react";
import Link from "next/link";
import { PlanStep } from "@/components/auth/actions-licence";
import { RightsChip } from "@/components/rights/rights-chip";
import { nasSettingsHref, settingsHref } from "@/components/shell/nav";
import { ToneBadge } from "@/components/ui/badge";
import { type Locale, tr } from "@/i18n";
import {
  type ActionsReadiness,
  type ActionsStep,
  nasRights,
} from "@/lib/agents/actions-ready";
import type { LicenceState } from "@/lib/agents/licence";
import { WRITE_ACT_ORDER, WRITE_ACT_SHORT } from "@/lib/agents/releveur";

// Réglages › Actions (refonte du 2026-12-16) : les trois étapes pour agir d'ici, dans l'ordre,
// chacune avec son état et son bouton. Avant, il fallait trouver quatre endroits.

function StepMark({
  n,
  done,
  next,
}: {
  n: number;
  done: boolean;
  next: boolean;
}) {
  return (
    <span
      className="step-n"
      data-state={done ? "done" : next ? "next" : undefined}
      aria-hidden="true"
    >
      {done ? <Check className="icon size-3.5 stroke-[2.5]" /> : n}
    </span>
  );
}

/** Une étape : son rond, son titre, son état en un mot, puis ce qu'il y a à y faire. */
function Step({
  n,
  step,
  ready,
  title,
  state,
  children,
}: {
  n: number;
  step: ActionsStep;
  ready: ActionsReadiness;
  title: string;
  /** L'état, à droite du titre. */
  state: React.ReactNode;
  children: React.ReactNode;
}) {
  const done =
    step === "plan"
      ? ready.plan.done
      : step === "key"
        ? ready.key.done
        : ready.nas.some((n) => n.state === "ready");
  return (
    <li className="srow plain items-start gap-3.5 py-4">
      <StepMark n={n} done={done} next={ready.next === step} />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <h3 className="m-0 font-semibold text-body tracking-[-0.012em]">
            {title}
          </h3>
          <span className="srow-d">{state}</span>
        </div>
        {children}
      </div>
    </li>
  );
}

export function ActionsSteps({
  ready,
  licence,
  lang,
}: {
  ready: ActionsReadiness;
  licence: LicenceState | null;
  lang: Locale;
}) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  return (
    <ol className="card m-0 list-none p-0">
      <Step
        n={1}
        step="plan"
        ready={ready}
        title={t("A Personal or Pro plan", "Un abonnement Perso ou Pro")}
        state={
          ready.plan.done ? (
            <ToneBadge tone="ok">
              {ready.plan.name === "Perso"
                ? t("Personal", "Perso")
                : ready.plan.name}
            </ToneBadge>
          ) : (
            t("to add", "à ajouter")
          )
        }
      >
        <PlanStep licence={licence} />
      </Step>

      <Step
        n={2}
        step="key"
        ready={ready}
        title={t("A passkey that signs", "Une clé d'accès qui signe")}
        state={
          ready.key.done ? (
            <ToneBadge tone="ok">
              {t(
                `${ready.key.count} ${ready.key.count === 1 ? "key" : "keys"}`,
                `${ready.key.count} clé${ready.key.count > 1 ? "s" : ""}`,
              )}
            </ToneBadge>
          ) : (
            t("to create", "à créer")
          )
        }
      >
        <p className="srow-d m-0">
          {ready.key.done
            ? t(
                "Each order is signed with Touch ID, Face ID or a security key; the NAS checks the signature itself.",
                "Chaque ordre se signe par Touch ID, Face ID ou une clé de sécurité ; le NAS vérifie lui-même la signature.",
              )
            : t(
                "Touch ID on a Mac, Face ID on an iPhone, or a security key: it signs each order, and the NAS checks the signature itself. A Windows Hello key cannot sign.",
                "Touch ID sur un Mac, Face ID sur un iPhone, ou une clé de sécurité : elle signe chaque ordre, et le NAS vérifie lui-même la signature. Une clé Windows Hello ne peut pas signer.",
              )}
        </p>
        <div>
          <Link
            href={`${settingsHref("security")}#cles`}
            className={
              ready.next === "key"
                ? "btn btn-primary h-8 px-3.5 text-small"
                : "btn"
            }
          >
            {ready.key.done
              ? t("See my passkeys", "Voir mes clés d'accès")
              : t("Create a passkey", "Créer une clé d'accès")}
          </Link>
        </div>
      </Step>

      <Step
        n={3}
        step="nas"
        ready={ready}
        title={t("The NAS you allow", "Les NAS que vous autorisez")}
        state={
          ready.nas.length
            ? t(
                `${ready.nas.filter((n) => n.state !== "read-only").length} of ${ready.nas.length}`,
                `${ready.nas.filter((n) => n.state !== "read-only").length} sur ${ready.nas.length}`,
              )
            : t("no NAS yet", "aucun NAS encore")
        }
      >
        <p className="srow-d m-0">
          {t(
            "NAS by NAS, you choose what it accepts. The first time, by pasting a text in its DSM. After that with your passkey, if you allowed it on this NAS.",
            "NAS par NAS, vous choisissez ce qu'il accepte. La première fois, en collant un texte dans son DSM. Ensuite d'un Touch ID, si vous l'avez permis sur ce NAS.",
          )}
        </p>
        {ready.nas.length ? (
          <ul className="m-0 flex list-none flex-col p-0">
            {ready.nas.map((nas) => (
              <li
                key={nas.id}
                className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-[var(--border-2)] border-t-[0.5px] py-2.5 first:border-t-0"
              >
                <span className="min-w-[120px] flex-1 truncate font-medium text-body">
                  {nas.name}
                </span>
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <RightsChip
                    mode={nasRights(ready, nas.id).mode}
                    lang={lang}
                  />
                  {nas.allow.length ? (
                    <span className="srow-d">
                      {WRITE_ACT_ORDER.filter((a) => nas.allow.includes(a))
                        .map((a) => WRITE_ACT_SHORT[a][lang])
                        .join(" · ")}
                    </span>
                  ) : null}
                  {nas.state === "waiting" ? (
                    <span className="srow-d">
                      {t("waits for a place", "attend une place")}
                    </span>
                  ) : null}
                </span>
                <Link
                  href={`${nasSettingsHref(nas.id)}#droits`}
                  className="btn"
                >
                  {nas.state === "read-only"
                    ? t("Allow…", "Autoriser…")
                    : t("Change…", "Modifier…")}
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <div>
            <Link href="/nas/add" className="btn">
              {t("Add a NAS", "Ajouter un NAS")}
            </Link>
          </div>
        )}
      </Step>
    </ol>
  );
}
