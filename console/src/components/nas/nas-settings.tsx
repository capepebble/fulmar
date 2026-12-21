import {
  Cable,
  Cpu,
  Eye,
  Moon,
  PauseCircle,
  Route,
  Sparkles,
  TriangleAlert,
} from "lucide-react";
import { type Locale, tr } from "@/i18n";
import { type DepositState, depositSilence } from "@/lib/agents/releveur";
import { formatDateTime } from "@/lib/agents/time";
import { nasSettingsHref } from "../shell/nav";
import { Glyph, Group, More, Row } from "../ui/settings";
import { NoDepositHelp } from "./releveur-help";
import { RemoveNas } from "./remove-nas";

// Les réglages d'un NAS (refonte du 2026-12-16) : sa liaison avec le hub, ce qu'il accepte, ses
// téléphones, de quoi le suspendre ou le retirer. Avant, tout cela vivait au bas d'un onglet
// « Accès », sous des paragraphes d'explication, et dans un onglet « Téléphones » à part.

/** La liaison vue du hub : où en est la tâche « Fulmar » de ce NAS, en trois lignes. */
export function LinkGroup({
  state,
  lang,
  now,
  tz,
}: {
  /** null : le hub ne dit rien de ses dépôts. */
  state: DepositState | null;
  lang: Locale;
  now: Date;
  tz: string;
}) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const silence = depositSilence(state, now);
  const linked = state?.lastAt != null && silence === null;
  // Relié à l'instant : les constantes arrivent, le premier relevé complet suit.
  const first = linked && state?.surveyAt === null;
  return (
    <Group
      id="liaison"
      label={t("Link", "Liaison")}
      note={
        <>
          {t(
            "Fulmar reads this NAS through “Fulmar”, a boot-up task of its DSM: a closed list of readings, sent to this hub. No account, no password, no port opened on the NAS.",
            "Fulmar lit ce NAS par « Fulmar », une tâche de démarrage de son DSM : une liste fermée de lectures, envoyées à ce hub. Ni compte, ni mot de passe, ni port ouvert sur le NAS.",
          )}{" "}
          <More
            label={t(
              "When a NAS is said unreachable",
              "Quand un NAS est dit injoignable",
            )}
          >
            <span>
              {t(
                "With nothing from this NAS for five minutes, or no full reading for twenty-five (six hours and twenty-five minutes when its disks are at rest), the hub says it is unreachable.",
                "Sans rien de ce NAS depuis cinq minutes, ou sans relevé complet depuis vingt-cinq (six heures vingt-cinq quand ses disques sont au repos), le hub le dit injoignable.",
              )}
            </span>
          </More>
        </>
      }
    >
      <Row
        icon={Cable}
        title={
          linked
            ? t("Linked", "Relié")
            : silence === "never"
              ? t(
                  "Waiting for its first reading",
                  "En attente de son premier relevé",
                )
              : t("Silent", "Muet")
        }
        detail={
          first
            ? t(
                "Its first full reading is on its way: about a minute",
                "Son premier relevé complet arrive : une minute environ",
              )
            : state?.lastAt
              ? t(
                  `Last reading ${formatDateTime(state.lastAt, now, tz, lang)}`,
                  `Dernier relevé ${formatDateTime(state.lastAt, now, tz, lang)}`,
                )
              : t("No reading yet", "Aucun relevé encore")
        }
        value={
          first ? (
            <span className="b b-off">{t("on its way", "en route")}</span>
          ) : linked ? (
            <span className="b b-ok">
              <span className="b-dot" />
              {t("OK", "OK")}
            </span>
          ) : (
            <span className="b b-off">
              {silence === "never"
                ? t("waiting", "en attente")
                : t("silent", "muet")}
            </span>
          )
        }
      />
      <Row
        icon={Cpu}
        title={t(
          "Fulmar's program on the NAS",
          "Programme de Fulmar sur le NAS",
        )}
        detail={
          state?.textCurrent === true
            ? t(
                "The one of this hub's version; updates need nothing in DSM",
                "Celui de la version de ce hub ; les mises à jour ne demandent rien dans DSM",
              )
            : state?.textCurrent === false
              ? t(
                  "From an earlier version: replace its text below, once",
                  "D'une version précédente : remplacez son texte plus bas, une fois",
                )
              : t("Not known yet", "Pas encore connu")
        }
        value={
          state?.textCurrent === true ? (
            <span className="b b-ok">{t("current", "à jour")}</span>
          ) : state?.textCurrent === false ? (
            <span className="b b-warn">{t("to replace", "à remplacer")}</span>
          ) : null
        }
      />
      <Row
        icon={Route}
        title={t("Path to the hub", "Chemin vers le hub")}
        detail={
          state?.relay
            ? t(
                "Through the Fulmar relay, sealed: the relay reads nothing",
                "Par le relais de Fulmar, sous scellé : le relais ne lit rien",
              )
            : t(
                "Direct: your network or your VPN, certificate pinned in the text",
                "Direct : votre réseau ou votre VPN, certificat épinglé dans le texte",
              )
        }
      />
      {state?.restSince ? (
        <Row
          icon={Moon}
          title={t("Disks at rest", "Disques au repos")}
          detail={t(
            `Since ${formatDateTime(state.restSince, now, tz, lang)}: the full reading waits for the disks to wake up, every six hours at most, so as not to wake them. The vitals keep coming.`,
            `Depuis ${formatDateTime(state.restSince, now, tz, lang)} : le relevé complet attend leur réveil, au plus tard toutes les six heures, pour ne pas les réveiller. Les constantes continuent d'arriver.`,
          )}
        />
      ) : null}
      {state?.refused ? (
        <Row
          icon={TriangleAlert}
          title={t("Refused reading", "Relevé refusé")}
          detail={t(
            `${formatDateTime(state.refused.at, now, tz, lang)}: the hub refused a ${state.refused.kind} (code ${state.refused.code}), too large or malformed. The NAS stays shown as unreachable until a reading is accepted.`,
            `${formatDateTime(state.refused.at, now, tz, lang)} : le hub a refusé un dépôt (${state.refused.kind}, code ${state.refused.code}), trop gros ou mal formé. Le NAS reste dit injoignable jusqu'à ce qu'un relevé soit accepté.`,
          )}
        />
      ) : null}
      {silence ? (
        <div className="srow plain srow-sep">
          <NoDepositHelp t={t} open={silence === "never"} />
        </div>
      ) : null}
    </Group>
  );
}

/** Ce que Fulmar lit ici, qui y accède, et les outils de l'utilisateur : la page de détail. */
export function TransparencyGroup({
  nasId,
  lang,
}: {
  nasId: string;
  lang: Locale;
}) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  return (
    <Group
      id="transparence"
      label={t("Access and journal", "Accès et journal")}
    >
      <Row
        icon={Eye}
        title={t(
          "What Fulmar reads, and who reaches this NAS",
          "Ce que Fulmar lit, et qui accède à ce NAS",
        )}
        detail={t(
          "The closed list of readings, the tokens, every call in the journal",
          "La liste fermée des lectures, les jetons, chaque appel au journal",
        )}
        href={nasSettingsHref(nasId, "access")}
      />
      <Row
        icon={Sparkles}
        title={t("Your AI and your tools", "Votre IA et vos outils")}
        detail={t(
          "This NAS's MCP and API, read only, with a token",
          "Le MCP et l'API de ce NAS, en lecture, avec un jeton",
        )}
        href={`${nasSettingsHref(nasId, "access")}#votre-ia`}
      />
    </Group>
  );
}

/** Suspendre la tâche depuis DSM, ou retirer le NAS du parc. */
export function StopGroup({
  nasId,
  name,
  member,
  lang,
}: {
  nasId: string;
  name: string;
  /** Un NAS du parc du hub : il se retire d'ici. */
  member: boolean;
  lang: Locale;
}) {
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
    <Group id="arreter" label={t("Pause or remove", "Suspendre ou retirer")}>
      <div className="srow items-start">
        <Glyph icon={PauseCircle} />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="srow-t">
            {t(
              "Pause or cut it from DSM",
              "La suspendre ou la couper depuis DSM",
            )}
          </span>
          <span className="srow-d">
            {t(
              "You keep the hand on the NAS itself, without this console",
              "Vous gardez la main sur le NAS lui-même, sans cette console",
            )}
          </span>
          <More label={t("The three gestures", "Les trois gestes")}>
            <ol className="m-0 flex list-decimal flex-col gap-1.5 pl-5 text-[13.5px] text-fg-2">
              {steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
          </More>
        </span>
      </div>
      {member ? <RemoveNas nasId={nasId} name={name} /> : null}
    </Group>
  );
}
