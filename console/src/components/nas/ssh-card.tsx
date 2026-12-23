"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { type Texts, tr } from "@/i18n";
import { useLocale } from "@/i18n/client";
import { OPEN_FOR, OPEN_MINUTES, type OpenMinutes } from "@/lib/agents/orders";
import { formatClock } from "@/lib/agents/time";
import { sshView } from "@/lib/fleet/ssh";
import type { TodoButton } from "@/lib/fleet/todo";
import type { SshState } from "@/lib/fleet/types";
import { duration } from "@/lib/format";
import { ToneBadge } from "../ui/badge";
import { Card, CardHeader } from "../ui/card";
import type { Tone } from "../ui/tone";
import { OrderButton } from "./order-button";
import { useTextWatch } from "./text-watch";

/** « SSH », en tête de l'onglet Sécurité (conception 2026-12-22-ouvrir-ssh) : ouvrir la porte le
 * temps d'un travail, voir quand elle se referme, la fermer tout de suite. C'est le NAS qui tient
 * l'heure ; un SSH ouvert dans DSM n'en a pas, et Fulmar ne le referme que sur un ordre. */
export function SshCard({
  nasId,
  ssh,
  open,
  close,
  now: loadedAt,
  tz,
}: {
  nasId: string;
  ssh: SshState | null | undefined;
  /** L'ordre, ou le lien vers ce qui manque ; `null` : NAS fictif, ou lu sans ce hub. */
  open: TodoButton;
  close: TodoButton;
  now: string;
  tz: string;
}) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const [minutes, setMinutes] = useState<OpenMinutes>(60);
  const [now, setNow] = useState(() => new Date(loadedAt));
  const view = sshView(ssh, now);
  const timed = view.kind === "timed" || view.kind === "late";
  // Le temps qui reste se voit passer, et la page change d'elle-même quand le NAS referme.
  useEffect(() => {
    if (!timed) return;
    const tick = () => setNow(new Date());
    tick();
    const timer = setInterval(tick, 15_000);
    return () => clearInterval(timer);
  }, [timed]);
  useTextWatch(nasId, timed && close !== null);

  const at = formatClock(ssh?.closesAt, tz, lang);
  const port = ssh?.port ? ` Port ${ssh.port}.` : "";
  const [badge, tone, text]: [string, Tone, string] =
    view.kind === "timed"
      ? [
          t("Open", "Ouvert"),
          "ok",
          view.left
            ? t(
                `Open until ${at}, ${duration(view.left, lang)} left.${port} This NAS closes it by itself.`,
                `Ouvert jusqu'à ${at}, encore ${duration(view.left, lang)}.${port} Ce NAS le referme lui-même.`,
              )
            : t(
                `Its time is up (${at}): this NAS is closing it.`,
                `L'heure est passée (${at}) : ce NAS est en train de le refermer.`,
              ),
        ]
      : view.kind === "late"
        ? [
            t("Open", "Ouvert"),
            "warn",
            t(
              `Still open: this NAS should have closed it at ${at}.${port}`,
              `Toujours ouvert : ce NAS aurait dû le refermer à ${at}.${port}`,
            ),
          ]
        : view.kind === "open"
          ? [
              t("Open", "Ouvert"),
              "warn",
              t(
                `Opened in DSM, with no closing time.${port} Fulmar closes it only on an order.`,
                `Ouvert dans DSM, sans heure de fermeture.${port} Fulmar ne le ferme que sur un ordre.`,
              ),
            ]
          : view.kind === "closed"
            ? [
                t("Closed", "Fermé"),
                "ok",
                t(
                  "Open it for the time of a job: this NAS closes it by itself, even if this hub is off.",
                  "Ouvrez-le le temps d'un travail : ce NAS le referme lui-même, même si ce hub est éteint.",
                ),
              ]
            : [
                t("Unknown", "Inconnu"),
                "off",
                t(
                  "The state of SSH could not be read.",
                  "L'état de SSH n'a pas pu être lu.",
                ),
              ];
  // Passé l'heure, plus rien à prolonger : il se referme, ou il aurait dû.
  const running = view.kind === "timed" && view.left > 0;
  const canOpen = open !== null && (view.kind === "closed" || running);
  const canClose = close !== null && (timed || view.kind === "open");
  return (
    <Card labelledBy="ssh">
      <CardHeader
        id="ssh"
        title="SSH"
        action={<ToneBadge tone={tone}>{badge}</ToneBadge>}
      />
      <div className="flex flex-col items-start gap-3 px-[18px] py-4">
        <p className="m-0 max-w-[68ch] leading-[1.5]">{text}</p>
        {ssh?.open ? (
          <p className="meta m-0 max-w-[68ch]">
            {t(
              "Closing SSH refuses new connections. A session already open goes on until it is ended.",
              "Fermer SSH refuse les nouvelles connexions. Une session déjà ouverte continue jusqu'à ce qu'on la quitte.",
            )}
          </p>
        ) : null}
        {canClose && close.kind === "order" ? (
          <OrderButton
            act="access.close"
            service="ssh"
            nas={[nasId]}
            allowed
            label={
              timed
                ? { en: "Close now", fr: "Fermer maintenant" }
                : { en: "Close SSH", fr: "Fermer SSH" }
            }
          />
        ) : null}
        {canOpen && open.kind === "order" ? (
          <div className="flex flex-wrap items-start gap-3">
            <fieldset className="seg m-0">
              <legend className="sr-only">
                {t("For how long", "Pour combien de temps")}
              </legend>
              {OPEN_MINUTES.map((m) => (
                <button
                  key={m}
                  type="button"
                  className="seg-b"
                  aria-pressed={m === minutes}
                  aria-current={m === minutes ? "true" : undefined}
                  onClick={() => setMinutes(m)}
                >
                  {OPEN_FOR[m][lang]}
                </button>
              ))}
            </fieldset>
            <OrderButton
              // Une autre durée, un autre ordre : le plan affiché ne ment jamais.
              key={`${view.kind}-${minutes}`}
              act="access.open"
              minutes={minutes}
              nas={[nasId]}
              allowed
              label={
                timed
                  ? {
                      en: `Close in ${OPEN_FOR[minutes].en} instead`,
                      fr: `Refermer plutôt dans ${OPEN_FOR[minutes].fr}`,
                    }
                  : {
                      en: `Open SSH for ${OPEN_FOR[minutes].en}`,
                      fr: `Ouvrir SSH pendant ${OPEN_FOR[minutes].fr}`,
                    }
              }
            />
          </div>
        ) : null}
        {canOpen && open.kind === "link" ? (
          <Missing
            link={open}
            why={{
              en: "To open SSH from here, this NAS's text must allow it: paste a new one, once.",
              fr: "Pour ouvrir SSH d'ici, le texte de ce NAS doit le permettre : collez-en un nouveau, une fois.",
            }}
            lang={lang}
          />
        ) : null}
        {canClose && close.kind === "link" && !canOpen ? (
          <Missing link={close} lang={lang} />
        ) : null}
      </div>
    </Card>
  );
}

function Missing({
  link,
  why,
  lang,
}: {
  link: Extract<TodoButton, { kind: "link" }>;
  why?: Texts;
  lang: "en" | "fr";
}) {
  // L'explication du texte à recoller ne vaut que quand c'est bien lui qui manque.
  const text = link.href.endsWith("#remplacer") ? why : undefined;
  return (
    <span className="flex flex-col items-start gap-2">
      <Link href={link.href} className="btn">
        {link.label[lang]}
      </Link>
      {text ? <span className="meta">{text[lang]}</span> : null}
    </span>
  );
}
