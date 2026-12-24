"use client";

import { Check, Copy, Mail, Smartphone, Webhook } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import {
  type AlertsResult,
  alertLanguageAction,
  removeAlertChannelAction,
  setAlertChannelAction,
  testAlertChannelAction,
} from "@/app/actions";
import { useGesture } from "@/components/auth/gesture";
import { Field } from "@/components/ui/field";
import { Glyph, Group, More, Row } from "@/components/ui/settings";
import { type Texts, tr } from "@/i18n";
import { useLocale } from "@/i18n/client";
import { LOCALE_NAME, LOCALES } from "@/i18n/locales";
import {
  type AlertChannel,
  type Alerts,
  alertProblem,
  type EmailChannel,
  emailBody,
  mailServer,
  newTopic,
  noPasswordMail,
  topicOf,
  type UrlChannel,
} from "@/lib/agents/alerts";
import { cn } from "@/lib/format";

// Réglages › Alertes : trois canaux, chacun sur sa ligne ; « Régler » ouvre ses champs sur place.
// Un seul bouton enregistre, et il envoie d'abord un message d'essai : un canal affiché ici a
// marché au moins une fois.

type Send = (body: Record<string, unknown>) => void;

const ICON = { ntfy: Smartphone, email: Mail, webhook: Webhook } as const;

const TITLE: Record<AlertChannel, Texts> = {
  ntfy: {
    en: "On your phone, with ntfy",
    fr: "Sur votre téléphone, avec ntfy",
  },
  email: { en: "By email", fr: "Par courriel" },
  webhook: {
    en: "To a tool of yours, by webhook",
    fr: "Vers un de vos outils, par webhook",
  },
};

const PITCH: Record<AlertChannel, Texts> = {
  ntfy: {
    en: "The quickest: a free app, no account, two minutes",
    fr: "Le plus rapide : une appli gratuite, sans compte, deux minutes",
  },
  email: {
    en: "From a mailbox you already have",
    fr: "Depuis une boîte que vous avez déjà",
  },
  webhook: {
    en: "Home Assistant, n8n or any tool that receives JSON",
    fr: "Home Assistant, n8n ou tout outil qui reçoit du JSON",
  },
};

export function AlertsEditor({
  alerts,
  told,
  demo,
}: {
  alerts: Alerts;
  /** Par canal : la dernière alerte partie, ou depuis quand rien ne part. */
  told: Record<string, string>;
  demo: boolean;
}) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  return (
    <>
      <Group id="canaux" label={t("Channels", "Canaux")}>
        <ChannelLine
          name="ntfy"
          channel={alerts.channels.ntfy}
          told={told.ntfy}
          demo={demo}
          first={!Object.keys(alerts.channels).length}
        >
          {(form) => <NtfyForm known={alerts.channels.ntfy} {...form} />}
        </ChannelLine>
        <ChannelLine
          name="email"
          channel={alerts.channels.email}
          told={told.email}
          demo={demo}
        >
          {(form) => <EmailFields known={alerts.channels.email} {...form} />}
        </ChannelLine>
        <ChannelLine
          name="webhook"
          channel={alerts.channels.webhook}
          told={told.webhook}
          demo={demo}
        >
          {(form) => <WebhookForm known={alerts.channels.webhook} {...form} />}
        </ChannelLine>
      </Group>
      <Group id="messages" label={t("Messages", "Messages")}>
        <LanguageLine current={alerts.language} demo={demo} />
      </Group>
    </>
  );
}

function detailOf(name: AlertChannel, channel: EmailChannel | UrlChannel) {
  if ("to" in channel) return channel.to.join(", ");
  if (name === "ntfy") return topicOf(channel.url)?.topic ?? channel.url;
  return channel.url;
}

interface FormProps {
  busy: boolean;
  send: Send;
  refuse: (error: Texts) => void;
  cancel: () => void;
}

function ChannelLine({
  name,
  channel,
  told,
  demo,
  first = false,
  children,
}: {
  name: AlertChannel;
  channel: EmailChannel | UrlChannel | undefined;
  told: string | undefined;
  demo: boolean;
  /** Le geste conseillé quand aucun canal n'est réglé : un seul bouton orange. */
  first?: boolean;
  children: (form: FormProps) => React.ReactNode;
}) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const router = useRouter();
  const confirm = useGesture();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const title = TITLE[name][lang];

  const run = (work: () => Promise<AlertsResult>, done: string | null) =>
    start(async () => {
      setError(null);
      setSaid(null);
      const r = await work();
      if (!r.ok) return setError(r.reason);
      setSaid(done);
      setOpen(false);
      router.refresh();
    });

  const arrived = t(
    "Test message sent. Check that it reached you, and look in the spam folder too.",
    "Message d'essai envoyé. Vérifiez qu'il vous est arrivé, et regardez aussi dans les indésirables.",
  );
  const landed = t(
    "Test message sent: check that it reached you.",
    "Message d'essai envoyé : vérifiez qu'il vous est arrivé.",
  );
  const sentWords = name === "email" ? arrived : landed;

  const send: Send = async (body) => {
    const proof = await confirm(
      `alerts.set:${name}`,
      name === "email"
        ? t(
            "Send the alerts of all your NAS to these addresses.",
            "Envoyer les alertes de tous vos NAS à ces adresses.",
          )
        : t(
            "Send the alerts of all your NAS to this address.",
            "Envoyer les alertes de tous vos NAS à cette adresse.",
          ),
    );
    if (proof)
      run(() => setAlertChannelAction(name, body, lang, proof), sentWords);
  };
  const remove = async () => {
    const proof = await confirm(
      `alerts.remove:${name}`,
      t(
        "Send no more alerts through this channel.",
        "Ne plus envoyer d'alertes par ce canal.",
      ),
    );
    if (proof) run(() => removeAlertChannelAction(name, lang, proof), null);
  };

  const failing = channel?.failing;
  return (
    <div className="flex flex-col">
      <div
        className={cn("srow max-md:flex-wrap", name !== "ntfy" && "srow-sep")}
      >
        <Glyph icon={ICON[name]} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="srow-t">{title}</span>
          <span className="srow-d break-words">
            {channel ? detailOf(name, channel) : PITCH[name][lang]}
          </span>
          {channel && told ? (
            <span
              className={failing ? "text-small text-crit-text" : "srow-d"}
              {...(failing ? { role: "alert" } : {})}
            >
              {told}
            </span>
          ) : null}
          {failing ? (
            <span className="text-small text-fg-2">
              {alertProblem(failing.error, name)[lang]}
            </span>
          ) : null}
          {channel?.fixed ? (
            <span className="srow-d">
              {t(
                "Written in the hub's config.toml: change it there.",
                "Écrit dans le config.toml du hub : changez-le là-bas.",
              )}
            </span>
          ) : null}
        </span>
        <span className="srow-v max-md:w-full max-md:pl-10">
          {channel ? (
            <button
              type="button"
              className="btn"
              disabled={demo || busy}
              onClick={() =>
                run(() => testAlertChannelAction(name, lang), sentWords)
              }
              aria-label={t(
                `Send a test: ${title}`,
                `Envoyer un essai : ${title}`,
              )}
            >
              {busy && !open
                ? t("Sending…", "Envoi…")
                : t("Send a test", "Envoyer un essai")}
            </button>
          ) : null}
          {channel?.fixed || open ? null : (
            <button
              type="button"
              className={first ? "btn btn-primary" : "btn"}
              disabled={demo || busy}
              onClick={() => {
                setError(null);
                setSaid(null);
                setOpen(true);
              }}
              aria-label={
                channel
                  ? t(`Change: ${title}`, `Modifier : ${title}`)
                  : t(`Set up: ${title}`, `Régler : ${title}`)
              }
            >
              {channel ? t("Change", "Modifier") : t("Set up", "Régler")}
            </button>
          )}
        </span>
      </div>
      {open || error || said ? (
        <div className="flex flex-col gap-4 px-4 pb-[18px] md:pl-14">
          {open
            ? children({
                busy,
                send,
                refuse: (e) => setError(e[lang]),
                cancel: () => {
                  setOpen(false);
                  setError(null);
                },
              })
            : null}
          {error ? (
            <p role="alert" className="m-0 text-body text-crit-text">
              {error}
            </p>
          ) : null}
          {said ? (
            <output className="flex items-start gap-2 text-body text-ok-text">
              <Check className="mt-0.5 size-4 flex-none" aria-hidden="true" />
              {said}
            </output>
          ) : null}
          {open && channel ? (
            <button
              type="button"
              className="hit self-start text-crit-text text-small"
              disabled={busy}
              onClick={remove}
            >
              {t("Stop using this channel", "Ne plus utiliser ce canal")}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function FormButtons({ busy, cancel }: { busy: boolean; cancel: () => void }) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button type="submit" className="btn btn-primary" disabled={busy}>
        {busy
          ? t("Sending a test…", "Envoi d'un essai…")
          : t("Send a test and save", "Envoyer un essai et enregistrer")}
      </button>
      <button type="button" className="btn" disabled={busy} onClick={cancel}>
        {t("Cancel", "Annuler")}
      </button>
    </div>
  );
}

function NtfyForm({
  known,
  busy,
  send,
  cancel,
}: FormProps & { known: UrlChannel | undefined }) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const [url, setUrl] = useState(
    () => known?.url ?? newTopic(crypto.getRandomValues(new Uint8Array(20))),
  );
  const [token, setToken] = useState("");
  const [copied, setCopied] = useState(false);
  const topic = topicOf(url);
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        send({ url: url.trim(), secret: token.trim() || null });
      }}
    >
      <ol className="m-0 flex list-decimal flex-col gap-2 pl-[22px] text-body leading-[1.5] marker:text-fg-3">
        <li>
          {t("Install the free ", "Installez l'appli gratuite ")}
          <a href="https://ntfy.sh" target="_blank" rel="noreferrer">
            ntfy
          </a>
          {t(
            " app on your phone (App Store, Google Play or F-Droid).",
            " sur votre téléphone (App Store, Google Play ou F-Droid).",
          )}
        </li>
        <li>
          {t(
            "In the app, add a subscription to this topic:",
            "Dans l'appli, abonnez-vous à ce sujet :",
          )}
          <span className="mt-1.5 flex flex-wrap items-center gap-2">
            <code className="select-all break-all rounded-[8px] bg-[var(--surface-2)] px-2 py-1 font-mono text-small">
              {topic?.topic ?? "…"}
            </code>
            <button
              type="button"
              className="btn"
              disabled={!topic}
              onClick={() => {
                // Sans HTTPS, le navigateur refuse le presse-papiers : le texte se sélectionne.
                navigator.clipboard?.writeText(topic?.topic ?? "").then(
                  () => setCopied(true),
                  () => setCopied(false),
                );
              }}
            >
              {copied ? (
                <Check className="size-4" aria-hidden="true" />
              ) : (
                <Copy className="size-4" aria-hidden="true" />
              )}
              {copied ? t("Copied", "Copié") : t("Copy", "Copier")}
            </button>
          </span>
          {topic?.server ? (
            <span className="meta mt-1 block">
              {t(
                `Choose “Use another server”: ${topic.server}`,
                `Choisissez « Utiliser un autre serveur » : ${topic.server}`,
              )}
            </span>
          ) : null}
        </li>
        <li>
          {t(
            "Send the test: it must ring on your phone.",
            "Envoyez l'essai : il doit sonner sur votre téléphone.",
          )}
        </li>
      </ol>
      <p className="meta m-0">
        {t(
          "Whoever knows this topic reads your alerts (names of your NAS, what broke), and they go through ntfy.sh. Keep the random name to yourself, or use your own ntfy server.",
          "Qui connaît ce sujet lit vos alertes (noms de vos NAS, ce qui a cassé), et elles passent par ntfy.sh. Gardez ce nom tiré au hasard pour vous, ou prenez votre propre serveur ntfy.",
        )}
      </p>
      <More label={t("Your own ntfy server", "Votre propre serveur ntfy")}>
        <div className="flex flex-col gap-3 pt-1">
          <Field
            label={t("Address of the topic", "Adresse du sujet")}
            name="url"
            type="url"
            inputMode="url"
            autoComplete="off"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              setCopied(false);
            }}
          />
          <Field
            label={t("Access token (optional)", "Jeton d'accès (facultatif)")}
            name="ntfy-token"
            type="password"
            autoComplete="off"
            value={token}
            placeholder={known?.secret ? t("Kept", "Gardé") : undefined}
            onChange={(e) => setToken(e.target.value)}
          />
        </div>
      </More>
      <FormButtons busy={busy} cancel={cancel} />
    </form>
  );
}

function EmailFields({
  known,
  busy,
  send,
  refuse,
  cancel,
}: FormProps & { known: EmailChannel | undefined }) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const [to, setTo] = useState(known?.to.join(", ") ?? "");
  const [sender, setSender] = useState(known?.sender ?? "");
  const [password, setPassword] = useState("");
  const [host, setHost] = useState(known?.host ?? "");
  const [port, setPort] = useState(String(known?.port ?? 587));
  const [username, setUsername] = useState(
    known?.username && known.username !== known.sender ? known.username : "",
  );
  // Le serveur suit l'adresse tant qu'on ne l'a pas écrit soi-même.
  const [typed, setTyped] = useState(Boolean(known));
  const found = mailServer(sender);
  const outlook = noPasswordMail(sender);
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        const r = emailBody(
          { to, sender, password, host, port, username },
          Boolean(known?.secret),
        );
        if (r.ok) send(r.body);
        else refuse(r.error);
      }}
    >
      <Field
        label={t("Send the alerts to", "Envoyer les alertes à")}
        hint={t(
          "Several addresses: separate them with a comma.",
          "Plusieurs adresses : séparez-les par une virgule.",
        )}
        name="to"
        inputMode="email"
        autoComplete="email"
        autoCapitalize="none"
        spellCheck={false}
        placeholder={t("you@example.com", "vous@example.com")}
        value={to}
        onChange={(e) => setTo(e.target.value)}
      />
      <Field
        label={t("From this mailbox", "Depuis cette boîte")}
        name="sender"
        type="email"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        placeholder={t("nas@example.com", "nas@example.com")}
        value={sender}
        onChange={(e) => {
          setSender(e.target.value);
          const server = mailServer(e.target.value);
          if (server && !typed) {
            setHost(server.host);
            setPort(String(server.port));
          }
        }}
      />
      {outlook ? (
        <p className="m-0 text-small text-warn-text">
          {t(
            "Outlook.com and Hotmail no longer let any program send with a password: use another mailbox here. You can still receive the alerts there.",
            "Outlook.com et Hotmail ne laissent plus aucun programme envoyer avec un mot de passe : prenez ici une autre boîte. Vous pouvez toujours y recevoir les alertes.",
          )}
        </p>
      ) : null}
      <div className="flex flex-col gap-1.5">
        <Field
          label={
            found
              ? t(
                  "App password of this mailbox",
                  "Mot de passe d'application de cette boîte",
                )
              : t("Password of this mailbox", "Mot de passe de cette boîte")
          }
          name="smtp-password"
          type="password"
          autoComplete="off"
          value={password}
          placeholder={known?.secret ? t("Kept", "Gardé") : undefined}
          onChange={(e) => setPassword(e.target.value)}
        />
        <span className="meta">
          {found?.passwords ? (
            <>
              {t(
                "Not your usual password: ",
                "Pas votre mot de passe habituel : ",
              )}
              <a href={found.passwords} target="_blank" rel="noreferrer">
                {t(
                  "create one just for Fulmar",
                  "créez-en un rien que pour Fulmar",
                )}
              </a>
              {t(
                ", you can revoke it whenever you like.",
                ", que vous pourrez révoquer quand vous voudrez.",
              )}
            </>
          ) : (
            t(
              "Kept on this hub only, readable by it alone, and sent to this mail server only. If your provider offers app passwords, use one.",
              "Gardé sur ce hub seulement, lisible par lui seul, et envoyé à ce seul serveur de courriel. Si votre fournisseur propose des mots de passe d'application, prenez-en un.",
            )
          )}
        </span>
      </div>
      <div className="grid grid-cols-[1fr_96px] gap-3">
        <Field
          label={t("Outgoing mail server", "Serveur d'envoi")}
          name="host"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="smtp.example.com"
          value={host}
          onChange={(e) => {
            setTyped(true);
            setHost(e.target.value);
          }}
        />
        <Field
          label={t("Port", "Port")}
          name="port"
          inputMode="numeric"
          autoComplete="off"
          value={port}
          onChange={(e) => {
            setTyped(true);
            setPort(e.target.value);
          }}
        />
      </div>
      <More
        label={t(
          "User name other than the address",
          "Nom d'utilisateur autre que l'adresse",
        )}
      >
        <Field
          label={t("User name", "Nom d'utilisateur")}
          name="smtp-user"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={username}
          onChange={(e) => setUsername(e.target.value)}
        />
      </More>
      <FormButtons busy={busy} cancel={cancel} />
    </form>
  );
}

function WebhookForm({
  known,
  busy,
  send,
  cancel,
}: FormProps & { known: UrlChannel | undefined }) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const [url, setUrl] = useState(known?.url ?? "");
  const [secret, setSecret] = useState("");
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        send({ url: url.trim(), secret: secret.trim() || null });
      }}
    >
      <Field
        label={t("Address of the webhook", "Adresse du webhook")}
        hint={t(
          "HTTPS, or HTTP on your own network. It receives a small JSON: the NAS, the time, the level and what changed.",
          "En HTTPS, ou en HTTP sur votre propre réseau. Elle reçoit un petit JSON : le NAS, l'heure, le niveau et ce qui a changé.",
        )}
        name="url"
        type="url"
        inputMode="url"
        autoComplete="off"
        required
        placeholder="https://example.com/webhook/nas"
        value={url}
        onChange={(e) => setUrl(e.target.value)}
      />
      <Field
        label={t("Signing key (optional)", "Clé de signature (facultative)")}
        hint={t(
          "Each message is then signed (X-Nas-Agent-Signature, HMAC-SHA256): your tool can check that it comes from this hub.",
          "Chaque message est alors signé (X-Nas-Agent-Signature, HMAC-SHA256) : votre outil peut vérifier qu'il vient de ce hub.",
        )}
        name="hook-key"
        type="password"
        autoComplete="off"
        value={secret}
        placeholder={known?.secret ? t("Kept", "Gardée") : undefined}
        onChange={(e) => setSecret(e.target.value)}
      />
      <FormButtons busy={busy} cancel={cancel} />
    </form>
  );
}

function LanguageLine({
  current,
  demo,
}: {
  current: Alerts["language"];
  demo: boolean;
}) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  return (
    <Row
      title={t("Language of the messages", "Langue des messages")}
      detail={
        error ??
        t(
          "Of every alert, phones included",
          "De toutes les alertes, téléphones compris",
        )
      }
    >
      <fieldset className="seg m-0 self-start" disabled={demo || busy}>
        <legend className="sr-only">
          {t("Language of the messages", "Langue des messages")}
        </legend>
        {LOCALES.map((code) => (
          <button
            key={code}
            type="button"
            lang={code}
            aria-pressed={code === current}
            aria-current={code === current ? "true" : undefined}
            className="seg-b"
            onClick={() =>
              code !== current &&
              start(async () => {
                const r = await alertLanguageAction(code, lang);
                setError(r.ok ? null : r.reason);
                router.refresh();
              })
            }
          >
            {LOCALE_NAME[code]}
          </button>
        ))}
      </fieldset>
    </Row>
  );
}
