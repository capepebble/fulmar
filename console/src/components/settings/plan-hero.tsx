import { type Locale, tr } from "@/i18n";
import type { ActionsReadiness } from "@/lib/agents/actions-ready";
import { hubLine, TIER_LABEL } from "@/lib/agents/rights-words";

// En tête de Réglages › Actions : l'abonnement de ce hub en grand, ce qu'il veut dire pour les NAS,
// et le geste qui suit (retour d'essai du 2026-12-17 : « il faut que ce soit écrit hyper clairement si
// on est en version gratuite et proposé de manière claire de switcher en version Pro. Et quand
// on est en version Pro, bien le dire aussi »).

export function PlanHero({
  ready,
  lang,
}: {
  ready: ActionsReadiness;
  lang: Locale;
}) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const free = ready.tier === "free";
  const prices =
    lang === "fr"
      ? "https://fulmar.watch/fr#prix"
      : "https://fulmar.watch/en#prices";
  const n = ready.nas.length;
  return (
    <section
      className="card flex flex-col gap-3 px-5 py-5"
      aria-labelledby="abonnement-t"
      data-tier={ready.tier}
    >
      <div className="flex flex-wrap items-center gap-3">
        <span className="plan-chip h-8 px-3.5 text-body" data-tier={ready.tier}>
          {TIER_LABEL[ready.tier][lang]}
        </span>
        <h2
          id="abonnement-t"
          className="m-0 font-semibold text-head leading-[1.2] tracking-[-0.02em]"
        >
          {free
            ? t(
                "This hub is on the free version",
                "Ce hub est en version gratuite",
              )
            : t(
                `This hub is on ${TIER_LABEL[ready.tier].en}`,
                `Ce hub est en ${TIER_LABEL[ready.tier].fr}`,
              )}
        </h2>
      </div>
      <p className="m-0 max-w-[64ch] text-body leading-[1.45]">
        <strong className="font-semibold">{hubLine(ready)[lang]}.</strong>{" "}
        {free
          ? t(
              `Fulmar reads your ${n} NAS and tells you what to do, and where in DSM. It writes nothing on them.`,
              `Fulmar lit ${n > 1 ? `vos ${n} NAS` : "votre NAS"} et vous dit quoi faire, et où dans DSM. Il n'y écrit rien.`,
            )
          : ready.ready
            ? t(
                "Updating DSM and its packages, restarting a container, closing SSH or Telnet, opening SSH for a limited time: each action leaves on an order you sign, and the NAS checks it itself.",
                "Mettre à jour DSM et ses paquets, redémarrer un conteneur, fermer SSH ou Telnet, ouvrir SSH pour un temps limité : chaque action part sur un ordre que vous signez, et le NAS le vérifie lui-même.",
              )
            : t(
                "Writing waits for the steps below. Until then, Fulmar reads and writes nothing.",
                "L'écriture attend les étapes ci-dessous. D'ici là, Fulmar lit et n'écrit rien.",
              )}
      </p>
      {free ? (
        <>
          <p className="m-0 max-w-[64ch] text-body text-fg-2 leading-[1.45]">
            {t(
              "With Personal or Pro, act from here: update DSM, update packages, restart a container, close SSH or Telnet, open SSH for a limited time. Each on an order you sign with Touch ID or Face ID, for the NAS you allow, never with a DSM password.",
              "Avec Perso ou Pro, agissez d'ici : mettre à jour DSM, mettre à jour les paquets, redémarrer un conteneur, fermer SSH ou Telnet, ouvrir SSH pour un temps limité. Chacune sur un ordre que vous signez par Touch ID ou Face ID, pour les NAS que vous autorisez, jamais avec un mot de passe de DSM.",
            )}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <a
              className="btn btn-primary h-9 px-4 text-body"
              href={prices}
              target="_blank"
              rel="noreferrer"
            >
              {t("Switch to Personal or Pro", "Passer à Perso ou Pro")}
            </a>
            <span className="text-small text-fg-2">
              {t(
                "Already have a plan? Step 1 below.",
                "Déjà un abonnement ? Étape 1 ci-dessous.",
              )}
            </span>
          </div>
        </>
      ) : null}
    </section>
  );
}
