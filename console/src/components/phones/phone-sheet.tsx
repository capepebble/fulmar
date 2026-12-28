"use client";

import { CircleCheck, Smartphone, X } from "lucide-react";
import { useRouter } from "next/navigation";
import {
  createContext,
  type ReactNode,
  use,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { forgetHubPhone, hubPhones, pairHubPhone } from "@/app/actions";
import { useGesture } from "@/components/auth/gesture";
import { useFleet } from "@/components/console-provider";
import { tr } from "@/i18n";
import { useLocale } from "@/i18n/client";
import {
  type HubOffer,
  type HubPhone,
  type HubPhones,
  readsLine,
  settledBy,
} from "@/lib/agents/hub-phones";
import { formatDate } from "@/lib/agents/time";
import { plural } from "@/lib/format";
import { Qr } from "./qr";

// « Téléphone » (2026-12-27) : un bouton toujours en vue, un geste, un QR code, et tous les NAS du
// hub arrivent sur le téléphone. Avant, le code se cachait dans les réglages de chaque NAS, un par
// un : le propriétaire de trois NAS ne l'a pas trouvé, et il lui en aurait fallu trois.

const POLL_MS = 2_000;

interface PhoneContextValue {
  /** Null : ce moteur ne parle pas aux téléphones, aucun bouton. */
  phones: Promise<HubPhones | null>;
  open: () => void;
}

const PhoneContext = createContext<PhoneContextValue | null>(null);

function usePhones(): PhoneContextValue {
  const value = useContext(PhoneContext);
  if (!value) throw new Error("usePhones hors de PhoneProvider");
  return value;
}

/** Ouvre la fenêtre des téléphones ; null quand ce moteur n'en a pas. Suspend comme le parc. */
export function useConnectPhone(): (() => void) | null {
  const { phones, open } = usePhones();
  return use(phones) ? open : null;
}

export function PhoneProvider({
  phones,
  tz,
  children,
}: {
  phones: Promise<HubPhones | null>;
  tz: string;
  children: ReactNode;
}) {
  const [shown, setShown] = useState(false);
  const open = useCallback(() => setShown(true), []);
  const value = useMemo(() => ({ phones, open }), [phones, open]);
  return (
    <PhoneContext.Provider value={value}>
      {children}
      {shown ? <PhoneSheet tz={tz} close={() => setShown(false)} /> : null}
    </PhoneContext.Provider>
  );
}

type Stage =
  | { kind: "idle" }
  | { kind: "asking" }
  | { kind: "code"; offer: HubOffer }
  | { kind: "done"; name: string | null; nas: number };

function PhoneSheet({ tz, close }: { tz: string; close: () => void }) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const initial = use(usePhones().phones);
  const [view, setView] = useState<HubPhones>(
    initial ?? { nas: 0, pairing: null, phones: [] },
  );
  const [stage, setStage] = useState<Stage>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDialogElement>(null);
  const known = useRef<Set<string>>(new Set());
  const started = useRef(false);
  const titleId = useId();
  const confirm = useGesture();
  const router = useRouter();

  const show = useCallback(async () => {
    setError(null);
    setStage({ kind: "asking" });
    const proof = await confirm(
      "phones.pair",
      tr(lang, {
        en: "Connect a phone: it will read all your NAS, without being able to act on them.",
        fr: "Connecter un téléphone : il lira tous vos NAS, sans pouvoir agir dessus.",
      }),
    );
    if (!proof) return setStage({ kind: "idle" });
    // Les téléphones d'aujourd'hui, relus : la page a pu rester ouverte depuis hier.
    const before = await hubPhones(lang);
    if (before) setView(before);
    known.current = new Set(before?.phones.map((p) => p.id));
    const result = await pairHubPhone(lang, proof);
    if (result.ok) setStage({ kind: "code", offer: result.offer });
    else {
      setError(result.reason);
      setStage({ kind: "idle" });
    }
  }, [confirm, lang]);

  // Aucun téléphone encore : le bouton mène droit au geste, puis au code.
  const first = view.phones.length === 0;
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    if (started.current) return;
    started.current = true;
    if (first) show();
  }, [first, show]);

  // Le code affiché : guetter le téléphone qui le lit, et le retirer à son échéance.
  const offer = stage.kind === "code" ? stage.offer : null;
  useEffect(() => {
    if (!offer) return;
    let over = false;
    const id = window.setInterval(async () => {
      if (Date.now() >= Date.parse(offer.expiresAt)) {
        setStage({ kind: "idle" });
        setError(
          tr(lang, {
            en: "This code expired: show a new one.",
            fr: "Ce code a expiré : affichez-en un nouveau.",
          }),
        );
        return;
      }
      const next = await hubPhones(lang);
      if (!next || over) return;
      setView(next);
      const read = settledBy(known.current, next);
      if (!read) return;
      setStage({ kind: "done", name: read.name, nas: offer.nas });
      // La page derrière suit : l'invitation du parc s'en va, la liste compte ce téléphone.
      router.refresh();
    }, POLL_MS);
    return () => {
      over = true;
      window.clearInterval(id);
    };
  }, [offer, lang, router]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={close}
      onClick={(e) => {
        // Un toucher à côté de la fenêtre la ferme.
        if (e.target === e.currentTarget) ref.current?.close();
      }}
      onKeyDown={() => {}}
      className="m-auto max-h-[calc(100dvh-32px)] w-[min(420px,calc(100vw-32px))] overflow-y-auto rounded-[20px] border-0 bg-[var(--surface)] p-0 text-[var(--text)] shadow-[0_24px_64px_rgba(0,0,0,0.28)] backdrop:bg-black/30 backdrop:backdrop-blur-sm"
    >
      <div className="flex flex-col gap-4 px-6 pt-5 pb-6">
        <div className="flex items-center justify-between gap-3">
          <h2 id={titleId} className="m-0 font-semibold text-lead">
            {first || stage.kind === "code"
              ? t("Connect a phone", "Connecter un téléphone")
              : t("Phones", "Téléphones")}
          </h2>
          <button
            type="button"
            className="round -mr-2"
            aria-label={t("Close", "Fermer")}
            onClick={() => ref.current?.close()}
          >
            <X className="icon" aria-hidden="true" />
          </button>
        </div>

        {stage.kind === "code" ? <Code offer={stage.offer} /> : null}

        {stage.kind === "done" ? (
          <div
            className="flex flex-col items-center gap-3 py-4 text-center"
            role="status"
          >
            <CircleCheck
              className="size-12 text-[var(--ok-text)]"
              aria-hidden="true"
            />
            <p className="m-0 font-semibold text-lead">
              {stage.name
                ? t(`${stage.name} is connected`, `${stage.name} est connecté`)
                : t("Phone connected", "Téléphone connecté")}
            </p>
            <p className="m-0 text-fg-2">
              {stage.nas > 1
                ? t(
                    `Your ${stage.nas} NAS are on it. The next ones you add will arrive by themselves.`,
                    `Vos ${stage.nas} NAS y sont. Les prochains que vous ajouterez y arriveront tout seuls.`,
                  )
                : t(
                    "Your NAS is on it. The next ones you add will arrive by themselves.",
                    "Votre NAS y est. Les prochains que vous ajouterez y arriveront tout seuls.",
                  )}
            </p>
            <button
              type="button"
              className="btn btn-primary mt-1 px-6"
              onClick={() => ref.current?.close()}
            >
              {t("Done", "Terminé")}
            </button>
          </div>
        ) : null}

        {stage.kind === "asking" ? (
          <p className="m-0 py-6 text-center text-fg-2" role="status">
            {t(
              "Confirm it's you, and the code appears.",
              "Confirmez que c'est vous, et le code s'affiche.",
            )}
          </p>
        ) : null}

        {stage.kind === "idle" ? (
          <>
            {first ? (
              <p className="m-0 text-fg-2">
                {t(
                  "One QR code, and all your NAS are on your phone.",
                  "Un QR code, et tous vos NAS sont sur votre téléphone.",
                )}
              </p>
            ) : (
              <PhoneList
                view={view}
                tz={tz}
                onView={setView}
                onError={setError}
              />
            )}
            {error ? (
              <p className="m-0 text-crit-text" role="alert">
                {error}
              </p>
            ) : null}
            <button
              type="button"
              className="btn btn-primary justify-center"
              onClick={show}
            >
              <Smartphone className="icon" aria-hidden="true" />
              {first
                ? t("Show the QR code", "Afficher le QR code")
                : t("Connect another phone", "Connecter un autre téléphone")}
            </button>
          </>
        ) : null}
      </div>
    </dialog>
  );
}

function Code({ offer }: { offer: HubOffer }) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  return (
    <div className="flex flex-col items-center gap-4 text-center">
      {/* La console ouverte sur le téléphone à connecter : il ne peut pas viser son écran. */}
      <a
        href={offer.uri}
        className="btn btn-primary w-full justify-center md:hidden"
      >
        {t("This phone: open Fulmar", "Ce téléphone : ouvrir Fulmar")}
      </a>
      <Qr modules={offer.modules} size={304} />
      <p className="m-0 text-body">
        <strong className="block font-semibold">
          {t(
            "Open Fulmar on the phone and scan this code.",
            "Ouvrez Fulmar sur le téléphone et visez ce code.",
          )}
        </strong>
        {offer.nas > 1
          ? t(
              `Your ${offer.nas} NAS arrive at once.`,
              `Vos ${offer.nas} NAS arrivent d'un coup.`,
            )
          : t("Your NAS arrives at once.", "Votre NAS arrive aussitôt.")}
      </p>
      <p className="meta m-0">
        {t(
          "For your phone only: whoever scans it sees all your NAS, without being able to act on them. It works once, for 10 minutes.",
          "Pour votre téléphone seulement : qui le lit voit tous vos NAS, sans pouvoir agir dessus. Il sert une fois, pendant 10 minutes.",
        )}{" "}
        {offer.account
          ? null
          : t(
              "Away from home, the app will ask for your email.",
              "Hors de chez vous, l'appli demandera votre courriel.",
            )}
      </p>
    </div>
  );
}

function PhoneList({
  view,
  tz,
  onView,
  onError,
}: {
  view: HubPhones;
  tz: string;
  onView: (view: HubPhones) => void;
  onError: (reason: string | null) => void;
}) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const fleet = useFleet();
  const names = useMemo(
    () => new Map(fleet.map((n) => [n.id, n.name])),
    [fleet],
  );
  const [asked, setAsked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const confirm = useGesture();
  const router = useRouter();
  const now = new Date();

  async function remove(phone: HubPhone) {
    onError(null);
    setBusy(true);
    const proof = await confirm(
      `phones.forget:${phone.id}`,
      t(
        `Remove ${phone.name}: it no longer reads any NAS, and its alerts stop.`,
        `Retirer ${phone.name} : il ne lit plus aucun NAS, et ses alertes s'arrêtent.`,
      ),
    );
    if (proof) {
      const result = await forgetHubPhone(phone.id, lang, proof);
      if (!result.ok) onError(result.reason);
      const next = await hubPhones(lang);
      if (next) onView(next);
      router.refresh();
    }
    setAsked(null);
    setBusy(false);
  }

  return (
    <ul className="m-0 flex list-none flex-col p-0">
      {view.phones.map((phone) => (
        <li
          key={phone.id}
          className="flex items-center gap-3 border-border border-b-[0.5px] py-3 last:border-b-0"
        >
          <Smartphone className="icon shrink-0 text-fg-3" aria-hidden="true" />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate font-medium">{phone.name}</span>
            <span className="meta">
              {t("Reads ", "Lit ")}
              {readsLine(phone.nas, view.nas, names, lang)}
              {" · "}
              {t(
                `since ${formatDate(phone.pairedAt, now, tz, lang)}`,
                `depuis ${formatDate(phone.pairedAt, now, tz, lang)}`,
              )}
              {phone.rings === false
                ? t(" · alerts off", " · alertes coupées")
                : null}
            </span>
          </span>
          {asked === phone.id ? (
            <span className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => remove(phone)}
                disabled={busy}
              >
                {t("Remove", "Retirer")}
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => setAsked(null)}
                disabled={busy}
              >
                {t("Cancel", "Annuler")}
              </button>
            </span>
          ) : (
            <button
              type="button"
              className="btn shrink-0"
              onClick={() => setAsked(phone.id)}
              aria-label={t(`Remove ${phone.name}`, `Retirer ${phone.name}`)}
            >
              {t("Remove", "Retirer")}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Le parc, tant qu'aucun téléphone n'est connecté : ce qu'on gagne, et le geste. */
export function PhoneInvite({ nas, cookie }: { nas: number; cookie: string }) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const { open } = usePhones();
  const [gone, setGone] = useState(false);
  if (gone) return null;
  return (
    <section
      aria-label={t("Phone", "Téléphone")}
      className="card flex items-center gap-x-4 gap-y-3 max-md:items-start px-[18px] py-3.5 max-md:flex-wrap"
    >
      <Smartphone
        className="size-5 flex-none text-[var(--accent-text)]"
        aria-hidden="true"
      />
      <p className="m-0 min-w-0 flex-1 text-body leading-[1.45] max-md:basis-[calc(100%-40px)]">
        <strong className="font-semibold">
          {t("Your NAS on your phone.", "Vos NAS sur votre téléphone.")}
        </strong>{" "}
        <span className="text-fg-2">
          {t(
            `One QR code to scan, and ${plural(nas, "NAS", "NAS", lang)} in your pocket.`,
            `Un QR code à viser, et ${plural(nas, "NAS", "NAS", lang)} dans la poche.`,
          )}
        </span>
      </p>
      <span className="flex flex-none flex-wrap items-center gap-2 max-md:pl-9">
        <button type="button" className="btn btn-primary" onClick={open}>
          {t("Connect my phone", "Connecter mon téléphone")}
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => {
            // biome-ignore lint/suspicious/noDocumentCookie: une préférence de ce navigateur, comme la langue
            document.cookie = `${cookie}=1; Path=/; Max-Age=2592000; SameSite=Lax`;
            setGone(true);
          }}
        >
          {t("Later", "Plus tard")}
        </button>
      </span>
    </section>
  );
}
