"use client";

import { Check, Copy } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { useGesture } from "@/components/auth/gesture";
import { type Locale, type Texts, tr } from "@/i18n";
import { useLocale } from "@/i18n/client";
import { INTL_TAG } from "@/i18n/locales";
import {
  type AddReleveurResult,
  type DepositState,
  TAILSCALE_OUTBOUND,
  viaTailscale,
  type WriteAct,
} from "@/lib/agents/releveur";
import { NoDepositHelp } from "../nas/releveur-help";
import { Field } from "../ui/field";
import { AllowSwitches } from "./allow-switches";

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
  writers,
  licensed,
}: {
  deposit: string;
  add: (form: FormData, proof?: unknown) => Promise<AddReleveurResult>;
  state: (id: string) => Promise<DepositState | null>;
  /** Les clés d'accès de la console qui peuvent signer un ordre (ES256, Ed25519). */
  writers: number;
  /** Le hub a une licence des actions (Perso ou Pro). */
  licensed: boolean;
}) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const [fields, setFields] = useState({ name: "", place: "", deposit });
  const [allow, setAllow] = useState<WriteAct[]>([]);
  // Comment ce NAS joint le hub : directement (réseau, VPN), ou par le relais (Perso, Pro).
  const [relay, setRelay] = useState(false);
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
    if (relay) form.set("relay", "1");
    else form.set("deposit", fields.deposit);
    for (const act of allow) form.append("allow", act);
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
          tailnet={!relay && viaTailscale(fields.deposit)}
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
          <Reach relay={relay} onChange={setRelay} licensed={licensed} t={t} />
          {relay ? null : (
            <Field
              label={t(
                "Deposit address, as the NAS reaches it",
                "Adresse de dépôt, vue du NAS",
              )}
              value={fields.deposit}
              onChange={(e) =>
                setFields({ ...fields, deposit: e.target.value })
              }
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
                      "This hub's address on your network and its deposit port (3420 unless you changed it), as the NAS reaches them, for example 192.168.1.10:3420. Through Tailscale: its 100.x address, not its .ts.net name, which DSM does not resolve.",
                      "L'adresse de ce hub sur votre réseau et son port de dépôt (3420 sauf changement), tels que le NAS les joint, par exemple 192.168.1.10:3420. Par Tailscale : son adresse en 100.x, pas son nom en .ts.net, que DSM ne résout pas.",
                    )
              }
            />
          )}
          <AllowSwitches
            value={allow}
            onChange={setAllow}
            writers={writers}
            lang={lang}
            licensed={licensed}
          />
          {error ? (
            <p role="alert" className="m-0 text-[14px] text-crit-text">
              {error[lang]}
            </p>
          ) : null}
          <button
            type="submit"
            className="btn btn-primary"
            disabled={busy || (allow.length > 0 && !writers)}
          >
            {busy
              ? t("Preparing the text…", "Préparation du texte…")
              : t("Prepare the text", "Préparer le texte")}
          </button>
        </form>
      )}
    </>
  );
}

/** Comment ce NAS joint le hub : deux choix, l'un gratuit, l'autre par le relais (conception
 * 2026-12-13-depot-par-le-relais). */
function Reach({
  relay,
  onChange,
  licensed,
  t,
}: {
  relay: boolean;
  onChange: (relay: boolean) => void;
  licensed: boolean;
  t: (en: string, fr: string) => string;
}) {
  const options = [
    {
      value: false,
      title: t("On your network", "Sur votre réseau"),
      text: t(
        "The NAS reaches this hub directly: same network, or through your VPN (Tailscale, for example). Free.",
        "Le NAS joint ce hub directement : même réseau, ou par votre VPN (Tailscale, par exemple). Gratuit.",
      ),
      disabled: false,
    },
    {
      value: true,
      title: t("Through the Fulmar relay", "Par le relais de Fulmar"),
      text: licensed
        ? t(
            "For a NAS elsewhere (a client, another house): nothing to open, no VPN. Its readings go through our relay encrypted for this hub only: we cannot read them.",
            "Pour un NAS ailleurs (un client, une autre maison) : rien à ouvrir, aucun VPN. Ses relevés passent par notre relais, chiffrés pour ce seul hub : nous ne pouvons pas les lire.",
          )
        : t(
            "For a NAS elsewhere, without opening anything: comes with Perso or Pro. Add your subscription to this hub in Your access.",
            "Pour un NAS ailleurs, sans rien ouvrir : vient avec Perso ou Pro. Ajoutez votre abonnement à ce hub dans Votre accès.",
          ),
      disabled: !licensed,
    },
  ];
  return (
    <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
      <legend className="mb-1.5 p-0 font-medium text-[13px] text-fg-2">
        {t("How this NAS reaches the hub", "Comment ce NAS joint le hub")}
      </legend>
      <div className="flex flex-col overflow-hidden rounded-[12px] border border-[var(--border)]">
        {options.map((o) => (
          <label
            key={String(o.value)}
            className={`flex gap-3 border-[var(--border)] border-b px-3.5 py-3 last:border-b-0 ${
              o.disabled
                ? "opacity-55"
                : "cursor-pointer hover:bg-[var(--hover)]"
            }`}
          >
            <input
              type="radio"
              name="reach"
              className="mt-1 accent-[var(--accent)]"
              checked={relay === o.value}
              disabled={o.disabled}
              onChange={() => onChange(o.value)}
            />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="font-medium text-[14px]">{o.title}</span>
              <span className="meta">{o.text}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Paste({
  added,
  deposit,
  tailnet,
  name,
  lang,
  t,
}: {
  added: Added;
  deposit: Deposit;
  /** Le NAS joint le hub par Tailscale : DSM doit d'abord pouvoir se connecter vers le tailnet. */
  tailnet: boolean;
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

      {tailnet ? <TailscaleFirst t={t} /> : null}

      <section className="flex flex-col gap-2" aria-labelledby="dans-dsm">
        <h2 id="dans-dsm" className="m-0 font-semibold text-[17px]">
          {tailnet
            ? t("Then, the Fulmar task", "Puis, la tâche Fulmar")
            : t("In DSM", "Dans DSM")}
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
        <p className="meta m-0">
          {t(
            "Why root: only root can read the whole state of the NAS (disks, backups, accounts). The task only reads, unless you allow one of the three signed actions above. To remove Fulmar, delete the task: everything stops within three minutes.",
            "Pourquoi root : seul root peut lire tout l'état du NAS (disques, sauvegardes, comptes). La tâche ne fait que lire, sauf si vous permettez une des trois actions signées plus haut. Pour retirer Fulmar, supprimez la tâche : tout s'arrête en trois minutes au plus.",
          )}
        </p>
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
            "The same on every NAS of this version. Before pasting, check the text on fulmar.watch/en/verify, outside this hub: same fingerprint, same published program; the allowed actions and the keys are shown in clear.",
            "La même sur tous les NAS de cette version. Avant de coller, vérifiez le texte sur fulmar.watch/fr/verifier, hors de ce hub : même empreinte, même programme publié ; les actions permises et les clés s'y lisent en clair.",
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
      {expired ? null : <NoDepositHelp t={t} />}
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

/** Par Tailscale, le paquet de DSM ne laisse rien sortir vers le tailnet tant qu'on ne le lui
 * permet pas (une tâche de démarrage, documentée par Tailscale) : sans elle, rien n'arrive au hub.
 * Vu sur deux NAS le 2026-12-13. */
function TailscaleFirst({ t }: { t: (en: string, fr: string) => string }) {
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLPreElement>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(TAILSCALE_OUTBOUND);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      const node = ref.current;
      const selection = window.getSelection();
      if (node && selection) {
        const range = document.createRange();
        range.selectNodeContents(node);
        selection.removeAllRanges();
        selection.addRange(range);
      }
    }
  }
  return (
    <section
      className="flex flex-col gap-2"
      aria-labelledby="tailscale-d-abord"
    >
      <div className="flex items-end justify-between gap-3">
        <h2 id="tailscale-d-abord" className="m-0 font-semibold text-[17px]">
          {t(
            "First, once: let DSM reach your tailnet",
            "D'abord, une fois : laisser DSM joindre votre tailnet",
          )}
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
      <p className="m-0 text-[14px] text-fg-2">
        {t(
          "This NAS reaches the hub through Tailscale. By default, DSM's Tailscale package lets nothing out to the tailnet: without this task, nothing arrives. Task Scheduler › Create › Triggered Task › User-defined script: name “Tailscale outbound”, user root, event Boot-up; paste this command under “Run command”, OK, then Run. Already done on this NAS? Skip it.",
          "Ce NAS joint le hub par Tailscale. Par défaut, le paquet Tailscale de DSM ne laisse rien sortir vers le tailnet : sans cette tâche, rien n'arrive. Planificateur de tâches › Créer › Tâche déclenchée › Script défini par l'utilisateur : nom « Tailscale sortant », utilisateur root, événement Démarrage ; collez cette commande sous « Exécuter la commande », OK, puis Exécuter. Déjà fait sur ce NAS ? Passez.",
        )}
      </p>
      <pre
        ref={ref}
        className="card m-0 overflow-x-auto whitespace-pre px-[14px] py-3 font-mono text-[11.5px] leading-[1.5] text-fg-2"
      >
        {TAILSCALE_OUTBOUND}
      </pre>
    </section>
  );
}
