"use client";

import { Check, Copy } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { useGesture } from "@/components/auth/gesture";
import { type Locale, type Texts, tr } from "@/i18n";
import { useLocale } from "@/i18n/client";
import { INTL_TAG } from "@/i18n/locales";
import type { AddReleveurResult, DepositState } from "@/lib/agents/releveur";
import { Field } from "../ui/field";

// Ajouter un NAS par le releveur (bloc 1 du 2026-12-08) : un nom, puis le texte à coller dans une
// tâche de démarrage de DSM, puis l'attente du premier relevé. Aucun compte, aucun mot de passe.

type Added = Extract<AddReleveurResult, { ok: true }>;

const POLL_MS = 5000;
const DSM_LIMIT = 8192;

/** L'empreinte en quatre lignes de seize caractères : elle se compare d'un coup d'œil. */
function fingerprintLines(fp: string): string[] {
  return fp.match(/.{1,16}/g) ?? [];
}

export function ReleveurAdd({
  deposit,
  add,
  state,
}: {
  deposit: string;
  add: (form: FormData, proof?: unknown) => Promise<AddReleveurResult>;
  state: (id: string) => Promise<DepositState | null>;
}) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const [fields, setFields] = useState({ name: "", place: "", deposit });
  const initialDeposit = deposit;
  const [added, setAdded] = useState<Added | null>(null);
  const [error, setError] = useState<Texts | null>(null);
  const [busy, start] = useTransition();
  const confirm = useGesture();
  const waiting = useDeposit(added, state);

  async function prepare() {
    setError(null);
    const proof = await confirm(
      "nas.add",
      t(
        "Prepare the text that links a NAS to this hub.",
        "Préparer le texte qui relie un NAS à ce hub.",
      ),
    );
    if (!proof) return;
    const form = new FormData();
    form.set("name", fields.name);
    form.set("place", fields.place);
    form.set("deposit", fields.deposit);
    start(async () => {
      const result = await add(form, proof);
      if (!result.ok) return setError(result.error);
      setAdded(result);
    });
  }

  const step = !added ? 1 : waiting.current?.lastAt ? 3 : 2;

  return (
    <>
      <div className="flex flex-col gap-2">
        <h1 className="m-0 font-bold text-[28px] tracking-[-0.02em]">
          {t("Add a NAS", "Ajouter un NAS")}
        </h1>
        <p className="m-0 text-[15px] text-fg-2">
          {t(
            "The NAS joins through a boot-up task you paste into its DSM. It reads the NAS without changing it and sends its readings to this hub. No account, no password, no port opened on the NAS.",
            "Le NAS se relie par une tâche de démarrage que vous collez dans son DSM. Elle lit le NAS sans le modifier et envoie ses relevés à ce hub. Aucun compte, aucun mot de passe, aucun port ouvert sur le NAS.",
          )}
        </p>
      </div>

      <ol className="m-0 flex list-none gap-2 p-0 text-[12.5px] text-fg-3">
        {(lang === "en"
          ? ["Name", "Paste in DSM", "First reading"]
          : ["Nom", "Coller dans DSM", "Premier relevé"]
        ).map((label, i) => (
          <li
            key={label}
            aria-current={step === i + 1 ? "step" : undefined}
            className={step === i + 1 ? "font-semibold text-fg" : undefined}
          >
            {i + 1}. {label}
          </li>
        ))}
      </ol>

      {added ? (
        <Paste
          added={added}
          deposit={waiting}
          name={fields.name}
          lang={lang}
          t={t}
        />
      ) : (
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            prepare();
          }}
        >
          <Field
            label={t("Name", "Nom")}
            value={fields.name}
            onChange={(e) => setFields({ ...fields, name: e.target.value })}
            placeholder={t("Office", "Bureau")}
            maxLength={64}
            autoFocus
            required
            hint={t(
              "As the console will show it.",
              "Tel que la console le montrera.",
            )}
          />
          <Field
            label={t("Place (optional)", "Lieu (facultatif)")}
            value={fields.place}
            onChange={(e) => setFields({ ...fields, place: e.target.value })}
            placeholder={t("Server room", "Salle serveur")}
            maxLength={64}
          />
          <Field
            label={t(
              "Deposit address, as the NAS reaches it",
              "Adresse de dépôt, vue du NAS",
            )}
            value={fields.deposit}
            onChange={(e) => setFields({ ...fields, deposit: e.target.value })}
            placeholder="nas.local:3420"
            autoCapitalize="none"
            spellCheck={false}
            required
            hint={
              initialDeposit
                ? t(
                    "This hub's address and its deposit port, as the NAS reaches them. Already filled in from the address of this page: change it if the NAS reaches the hub by another name or address.",
                    "L'adresse de ce hub et son port de dépôt, tels que le NAS les joint. Déjà remplie d'après l'adresse de cette page : changez-la si le NAS joint le hub par un autre nom ou une autre adresse.",
                  )
                : t(
                    "This hub's address on your network and its deposit port (3420 unless you changed it), as the NAS reaches them, for example 192.168.1.10:3420.",
                    "L'adresse de ce hub sur votre réseau et son port de dépôt (3420 sauf changement), tels que le NAS les joint, par exemple 192.168.1.10:3420.",
                  )
            }
          />
          {error ? (
            <p role="alert" className="m-0 text-[14px] text-crit-text">
              {error[lang]}
            </p>
          ) : null}
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy
              ? t("Preparing the text…", "Préparation du texte…")
              : t("Prepare the text", "Préparer le texte")}
          </button>
        </form>
      )}
    </>
  );
}

function Paste({
  added,
  deposit,
  name,
  lang,
  t,
}: {
  added: Added;
  deposit: Deposit;
  name: string;
  lang: Locale;
  t: (en: string, fr: string) => string;
}) {
  const [copied, setCopied] = useState(false);
  const textRef = useRef<HTMLPreElement>(null);
  const expires = new Date(added.expiresAt);
  const until = new Intl.DateTimeFormat(INTL_TAG[lang], {
    dateStyle: "long",
    timeStyle: "short",
  }).format(expires);
  const characters = added.characters.toLocaleString(INTL_TAG[lang]);
  const limit = DSM_LIMIT.toLocaleString(INTL_TAG[lang]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(added.text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Presse-papiers refusé : le texte se sélectionne, à copier au clavier.
      const node = textRef.current;
      const selection = window.getSelection();
      if (node && selection) {
        const range = document.createRange();
        range.selectNodeContents(node);
        selection.removeAllRanges();
        selection.addRange(range);
      }
    }
  }

  const gestures = [
    t(
      "Control Panel › Task Scheduler › Create › Triggered Task › User-defined script.",
      "Panneau de configuration › Planificateur de tâches › Créer › Tâche déclenchée › Script défini par l'utilisateur.",
    ),
    t(
      "General: name the task “Fulmar”, user root, event Boot-up. Leave it enabled.",
      "Général : nommez la tâche « Fulmar », utilisateur root, événement Démarrage. Laissez-la activée.",
    ),
    t(
      "Task Settings: paste the text under “Run command”, adding nothing, then OK.",
      "Paramètres de tâche : collez le texte sous « Exécuter la commande », sans rien y ajouter, puis OK.",
    ),
    t(
      "Select the task, then Run: it starts at once, without restarting the NAS.",
      "Sélectionnez la tâche, puis Exécuter : elle démarre tout de suite, sans redémarrer le NAS.",
    ),
  ];

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-2" aria-labelledby="texte">
        <div className="flex items-end justify-between gap-3">
          <h2 id="texte" className="m-0 font-semibold text-[17px]">
            {t(`The text for ${name}`, `Le texte de ${name}`)}
          </h2>
          <button type="button" className="btn" onClick={copy}>
            {copied ? (
              <Check className="size-4" aria-hidden="true" />
            ) : (
              <Copy className="size-4" aria-hidden="true" />
            )}
            {copied ? t("Copied", "Copié") : t("Copy", "Copier")}
          </button>
        </div>
        <pre
          ref={textRef}
          // Le texte défile dans sa section (nommée par son titre) : le clavier doit pouvoir y entrer.
          // biome-ignore lint/a11y/noNoninteractiveTabindex: zone défilante que le clavier doit pouvoir parcourir
          tabIndex={0}
          className="card m-0 max-h-[168px] overflow-auto whitespace-pre px-[14px] py-3 font-mono text-[11.5px] leading-[1.5] text-fg-2"
        >
          {added.text}
        </pre>
        <p className="meta m-0">
          {t(
            `${characters} characters out of the ${limit} DSM accepts. Valid until ${until}: it holds a one-time joining token for this NAS only. Do not share it.`,
            `${characters} caractères sur les ${limit} que DSM accepte. Valable jusqu'au ${until} : il porte un jeton d'ajout à usage unique, pour ce seul NAS. Ne le partagez pas.`,
          )}
        </p>
      </section>

      <section className="flex flex-col gap-2" aria-labelledby="dans-dsm">
        <h2 id="dans-dsm" className="m-0 font-semibold text-[17px]">
          {t("In DSM", "Dans DSM")}
        </h2>
        <ol className="m-0 flex list-none flex-col gap-2.5 p-0 text-[14px]">
          {gestures.map((g, i) => (
            <li key={g} className="flex gap-3">
              <span
                aria-hidden="true"
                className="mt-px flex size-5 shrink-0 items-center justify-center rounded-full bg-accent-bg font-semibold text-[11.5px] text-accent tabular-nums"
              >
                {i + 1}
              </span>
              <span>{g}</span>
            </li>
          ))}
        </ol>
      </section>

      <section className="flex flex-col gap-1.5" aria-labelledby="empreinte">
        <h2 id="empreinte" className="m-0 font-semibold text-[15px]">
          {t("Program fingerprint", "Empreinte du programme")}
        </h2>
        <code className="block font-mono text-[12.5px] leading-[1.6] text-fg-2">
          {fingerprintLines(added.fingerprint).map((line) => (
            <span key={line} className="block">
              {line}
            </span>
          ))}
        </code>
        <p className="meta m-0">
          {t(
            "The same on every NAS of this version: “nas-agent releveur check” computes it again from the pasted text and says whether its program is this version's.",
            "La même sur tous les NAS de cette version : « nas-agent releveur check » la recalcule depuis le texte collé et dit si son programme est bien celui de cette version.",
          )}
        </p>
      </section>

      <Waiting
        current={deposit.current}
        expired={deposit.expired}
        id={added.id}
        name={name}
        t={t}
      />
    </div>
  );
}

type Deposit = { current: DepositState | null; expired: boolean };

/** Le premier relevé, attendu toutes les cinq secondes jusqu'à l'échéance du jeton. */
function useDeposit(
  added: Added | null,
  state: (id: string) => Promise<DepositState | null>,
): Deposit {
  const router = useRouter();
  const [current, setCurrent] = useState<DepositState | null>(null);
  const [expired, setExpired] = useState(false);
  const linked = Boolean(current?.lastAt);
  // Au premier relevé, le parc et la barre latérale se relisent : le NAS y a ses voyants.
  useEffect(() => {
    if (linked) router.refresh();
  }, [linked, router]);
  useEffect(() => {
    if (!added || linked) return;
    const id = added.id;
    const end = new Date(added.expiresAt).getTime();
    let stop = false;
    async function poll() {
      if (Date.now() > end) return setExpired(true);
      const got = await state(id).catch(() => null);
      if (!stop && got) setCurrent(got);
    }
    const timer = setInterval(poll, POLL_MS);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [added, state, linked]);
  return { current, expired };
}

function Waiting({
  current,
  expired,
  id,
  name,
  t,
}: {
  current: DepositState | null;
  expired: boolean;
  id: string;
  name: string;
  t: (en: string, fr: string) => string;
}) {
  if (current?.lastAt)
    return (
      <output className="flex flex-col gap-3">
        <span className="font-medium text-[15px] text-ok-text">
          {t(
            `First reading received: ${name} is in the fleet.`,
            `Premier relevé reçu : ${name} est dans le parc.`,
          )}
        </span>
        <Link href={`/nas/${id}`} className="btn btn-primary">
          {t(`Open ${name}`, `Voir ${name}`)}
        </Link>
      </output>
    );
  return (
    <output aria-live="polite" className="flex flex-col gap-1.5">
      {expired ? (
        <span className="text-[14px] text-warn-text">
          {t(
            "The joining token has expired with no reading. Remove this NAS from its page, then add it again.",
            "Le jeton d'ajout a expiré sans relevé. Retirez ce NAS depuis sa page, puis ajoutez-le de nouveau.",
          )}
        </span>
      ) : (
        <span className="flex items-center gap-2 text-[14px] text-fg-2">
          <span
            aria-hidden="true"
            className="size-2 animate-pulse rounded-full bg-accent motion-reduce:animate-none"
          />
          {t(
            `Waiting for the first reading from ${name}…`,
            `En attente du premier relevé de ${name}…`,
          )}
        </span>
      )}
      {current?.refused ? (
        <span role="alert" className="text-[14px] text-crit-text">
          {t(
            `The hub refused a ${current.refused.kind} from this NAS (code ${current.refused.code}).`,
            `Le hub a refusé un dépôt de ce NAS (${current.refused.kind}, code ${current.refused.code}).`,
          )}
        </span>
      ) : null}
    </output>
  );
}
