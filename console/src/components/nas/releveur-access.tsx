import { Globe, Server } from "lucide-react";
import { type Locale, tr } from "@/i18n";
import type { AccessOk } from "@/lib/agents/access";
import { type DepositState, depositSilence } from "@/lib/agents/releveur";
import { formatDateTime } from "@/lib/agents/time";
import { ToneBadge } from "../ui/badge";
import { Card, CardHeader } from "../ui/card";
import { NoDepositHelp } from "./releveur-help";

// L'onglet Accès d'un NAS relié par le releveur (bloc 1 du 2026-12-08) : une tâche de démarrage
// de DSM, en root, lit le NAS et dépose ses relevés au hub. Ni compte, ni mot de passe : ce qui
// se dit de l'ancien compte de service ne vaut pas ici.

export function ReleveurLead({ lang }: { lang: Locale }) {
  return (
    <p className="m-0 max-w-[68ch] text-[15px] text-fg-2">
      {tr(lang, {
        en: "Fulmar reads this NAS through “Fulmar”, a boot-up task of its DSM run as root. It reads a closed list of DSM calls, changes nothing, and sends its readings to this hub. No account, no password.",
        fr: "Fulmar lit ce NAS par « Fulmar », une tâche de démarrage de son DSM, lancée en root. Elle lit une liste fermée d'appels de DSM, ne modifie rien, et envoie ses relevés à ce hub. Ni compte, ni mot de passe.",
      })}
    </p>
  );
}

/** La tâche vue du hub : son dernier relevé, son dernier refus, son programme. */
export function ReleveurState({
  state,
  lang,
  now,
  tz,
}: {
  state: DepositState | null;
  lang: Locale;
  now: Date;
  tz: string;
}) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const silence = depositSilence(state, now);
  const program =
    state?.textCurrent === true ? (
      <ToneBadge tone="ok">{t("this version", "cette version")}</ToneBadge>
    ) : state?.textCurrent === false ? (
      <ToneBadge tone="warn">
        {t("text to replace", "texte à remplacer")}
      </ToneBadge>
    ) : (
      <span className="meta">{t("not known yet", "pas encore connu")}</span>
    );
  return (
    <Card labelledBy="la-tache">
      <CardHeader
        id="la-tache"
        title={t("The “Fulmar” task", "La tâche « Fulmar »")}
        meta={t("as this hub sees it", "vue de ce hub")}
      />
      <div className="row justify-between py-2.5">
        <span>{t("Last reading", "Dernier relevé")}</span>
        <span className="meta tabular-nums">
          {state?.lastAt
            ? formatDateTime(state.lastAt, now, tz, lang)
            : t("none yet", "aucun encore")}
        </span>
      </div>
      <div className="row justify-between py-2.5">
        <span>{t("Program", "Programme")}</span>
        {program}
      </div>
      {state?.restSince ? (
        <div className="row flex-col items-start gap-0.5 py-2.5">
          <span>{t("Disks at rest", "Disques au repos")}</span>
          <span className="meta">
            {t(
              `Since ${formatDateTime(state.restSince, now, tz, lang)}: the full reading waits for the disks to wake up, every six hours at most, so as not to wake them. The vitals keep coming.`,
              `Depuis ${formatDateTime(state.restSince, now, tz, lang)} : le relevé complet attend leur réveil, au plus tard toutes les six heures, pour ne pas les réveiller. Les constantes continuent d'arriver.`,
            )}
          </span>
        </div>
      ) : null}
      {state?.textCurrent === false ? (
        <p className="meta m-0 px-[18px] pb-2">
          {t(
            "This NAS's task comes from an earlier version of Fulmar. Once only: \u201cReplace the text\u201d below, then paste the new text in place of the old one, in the same task in DSM. After that, new versions come from Updates, without pasting anything.",
            "La tâche de ce NAS vient d'une version précédente de Fulmar. Une seule fois : « Remplacer le texte » plus bas, puis collez le nouveau texte à la place de l'ancien, dans la même tâche de DSM. Ensuite, les nouvelles versions passent par Mises à jour, sans rien recoller.",
          )}
        </p>
      ) : null}
      {state?.refused ? (
        <div className="row flex-col items-start gap-0.5 py-2.5">
          <span className="text-crit-text">
            {t("Refused reading", "Relevé refusé")}
          </span>
          <span className="meta">
            {t(
              `${formatDateTime(state.refused.at, now, tz, lang)}: the hub refused a ${state.refused.kind} (code ${state.refused.code}), too large or malformed. The NAS stays shown as unreachable until a reading goes through.`,
              `${formatDateTime(state.refused.at, now, tz, lang)} : le hub a refusé un dépôt (${state.refused.kind}, code ${state.refused.code}), trop gros ou mal formé. Le NAS reste dit injoignable tant qu'aucun relevé ne passe.`,
            )}
          </span>
        </div>
      ) : null}
      {silence ? (
        <div className="px-[18px] py-2.5">
          <NoDepositHelp t={t} open={silence === "never"} />
        </div>
      ) : null}
      <p className="meta m-0 px-[18px] pt-1 pb-4">
        {t(
          "With nothing from this NAS for five minutes, or no full reading for twenty-five (six hours and twenty-five minutes when its disks are at rest), the hub says it is unreachable.",
          "Sans rien de ce NAS depuis cinq minutes, ou sans relevé complet depuis vingt-cinq (six heures vingt-cinq quand ses disques sont au repos), le hub le dit injoignable.",
        )}
      </p>
    </Card>
  );
}

/** Vers où le NAS se connecte : ce hub seul. Ce que le hub lit de son côté est à part. */
export function ReleveurConnections({
  view,
  lang,
}: {
  view: AccessOk;
  lang: Locale;
}) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  return (
    <Card labelledBy="vers-ou">
      <CardHeader
        id="vers-ou"
        title={t("Where it connects", "Vers où il se connecte")}
      />
      <div className="row items-start">
        <Server className="icon mt-0.5 shrink-0 text-fg-3" aria-hidden="true" />
        <div className="flex min-w-0 flex-col">
          <span className="font-medium">
            {t("This hub, and nothing else", "Ce hub, et rien d'autre")}
          </span>
          <span className="meta">
            {t(
              "Its deposit address, over HTTPS, with the certificate pinned in the text. The NAS opens no port and answers no call.",
              "Son adresse de dépôt, en HTTPS, avec le certificat épinglé dans le texte. Le NAS n'ouvre aucun port et ne répond à aucun appel.",
            )}
          </span>
        </div>
      </div>
      {view.outbound.map((o) => (
        <div key={`${o.why}-${o.to}`} className="row items-start">
          <Globe
            className="icon mt-0.5 shrink-0 text-fg-3"
            aria-hidden="true"
          />
          <div className="flex min-w-0 flex-col">
            <span className="break-all font-medium font-mono text-[13px]">
              {o.to}
            </span>
            <span className="meta">
              {t(
                "Read by the hub, not by the NAS: public pages, nothing of this NAS is sent.",
                "Lu par le hub, pas par le NAS : des pages publiques, rien de ce NAS n'y est envoyé.",
              )}
            </span>
          </div>
        </div>
      ))}
    </Card>
  );
}

/** Les gestes de DSM qui la coupent, sans passer par la console. */
export function ReleveurCut({ lang }: { lang: Locale }) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const steps = [
    t(
      "See it: Control Panel › Task Scheduler lists the “Fulmar” task, its user root and its Boot-up event.",
      "La voir : Panneau de configuration › Planificateur de tâches montre la tâche « Fulmar », son utilisateur root et son événement Démarrage.",
    ),
    t(
      "Pause it: disable the task. It stops within a few minutes and keeps its secret; enabled and run again, it resumes.",
      "La suspendre : désactiver la tâche. Elle s'arrête en quelques minutes et garde son secret ; réactivée puis exécutée, elle reprend.",
    ),
    t(
      "Remove it: delete the task. It stops within a few minutes and erases its secret; nothing else was installed on the NAS.",
      "La retirer : supprimer la tâche. Elle s'arrête en quelques minutes et efface son secret ; rien d'autre n'a été installé sur le NAS.",
    ),
  ];
  return (
    <Card labelledBy="couper-depuis-dsm">
      <CardHeader
        id="couper-depuis-dsm"
        title={t("Cut it from DSM", "La couper depuis DSM")}
        meta={t("no need for this console", "sans passer par cette console")}
      />
      <ol className="m-0 flex list-none flex-col gap-3 px-[18px] py-4">
        {steps.map((step, i) => (
          <li key={step} className="flex gap-3">
            <span
              className="mt-px flex size-5 shrink-0 items-center justify-center rounded-full bg-[var(--hover)] font-semibold text-[11px] tabular-nums"
              aria-hidden="true"
            >
              {i + 1}
            </span>
            <span className="text-fg-2">{step}</span>
          </li>
        ))}
      </ol>
    </Card>
  );
}

/** Votre IA et vos outils : le MCP et l'API de ce NAS, relayés par la console sous /api/, à qui
 * présente un jeton créé pour lui (bloc 1 du 2026-12-08). */
export function ReleveurTools({
  nasId,
  host,
  lang,
}: {
  nasId: string;
  /** L'hôte par lequel on lit cette page (« nas.local:3410 ») ; null : inconnu. */
  host: string | null;
  lang: Locale;
}) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const base = `https://${host ?? t("<engine address>", "<adresse du moteur>")}/api/nas/${nasId}`;
  const command = `nas-agent --data-dir /data/nas/${nasId} token create --label ${t("my-ai", "mon-ia")} --scopes system:read,storage:read,backup:read,security:read,audit:checks`;
  const rows = [
    { label: "MCP", value: `${base}/mcp` },
    { label: "API", value: `${base}/v1/…` },
    {
      label: t(
        "Token, in the agent container",
        "Jeton, dans le conteneur de l'agent",
      ),
      value: command,
    },
  ];
  return (
    <Card labelledBy="votre-ia">
      <CardHeader
        id="votre-ia"
        title={t("Your AI and your tools", "Votre IA et vos outils")}
        meta={t("read only, with a token", "en lecture, avec un jeton")}
      />
      {rows.map((r) => (
        <div key={r.label} className="row flex-col items-start gap-1 py-2.5">
          <span className="meta">{r.label}</span>
          <code className="block max-w-full select-all break-all font-mono text-[12.5px]">
            {r.value}
          </code>
        </div>
      ))}
      <p className="meta m-0 px-[18px] pt-1 pb-4">
        {t(
          "The token is shown once: keep it like a password. Each call goes to this NAS's journal. Your tool must trust the console's certificate: see the installation guide, “Your AI and your tools”, which also says when --cidr can limit the token to your network.",
          "Le jeton ne s'affiche qu'une fois : gardez-le comme un mot de passe. Chaque appel s'inscrit au journal de ce NAS. Votre outil doit faire confiance au certificat de la console : voir le mode d'emploi, « Votre IA et vos outils », qui dit aussi quand --cidr peut limiter le jeton à votre réseau.",
        )}
      </p>
    </Card>
  );
}
