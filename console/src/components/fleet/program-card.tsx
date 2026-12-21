"use client";

import { useState, useTransition } from "react";
import {
  approveProgramUpdateAction,
  prepareProgramUpdateAction,
} from "@/app/actions";
import { useGesture } from "@/components/auth/gesture";
import { tr } from "@/i18n";
import { useLocale } from "@/i18n/client";
import {
  type ProgramRow,
  programReason,
  programSentence,
  versionOf,
} from "@/lib/agents/program";
import { NO_SIGNATURE } from "@/lib/auth/passkey-words";
import { passkeyGesture, passkeysPossible } from "@/lib/auth/webauthn-browser";

// Le releveur de Fulmar sur chaque NAS (conception 2026-12-13-mise-a-jour-signee) : quelle
// version il tourne, et « Mettre à jour » sans recoller le texte. Un clic pour les NAS sans clé
// d'accès (le hub signe son accord), un Touch ID pour ceux qui en ont ; le NAS vérifie encore la
// signature de Cape Pebble et ne revient jamais à une version plus ancienne.

const DOT: Record<ProgramRow["state"], string> = {
  current: "bg-ok",
  behind: "bg-warn",
  refused: "bg-crit",
  offered: "bg-[var(--accent)]",
  unknown: "bg-off",
};

const NOTES = "https://github.com/capepebble/fulmar/releases";

export function ProgramCard({
  rows,
  names,
  version,
}: {
  rows: ProgramRow[];
  names: Record<string, string>;
  /** La version du hub, la dernière publiée et s'il y a plus récent : dites par le relais avec
   * le jeton du jour (Perso, Pro) ; sans abonnement, le hub ne joint jamais Cape Pebble. */
  version: {
    current: string | null;
    latest: string | null;
    newer: boolean;
    licensed: boolean;
  };
}) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const [busy, start] = useTransition();
  const confirm = useGesture();
  const [said, setSaid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const late = rows.filter(
    (r) => r.state === "behind" || r.state === "refused",
  );

  function stateText(r: ProgramRow): string {
    const run = r.running ? versionOf(r.running.n) : null;
    switch (r.state) {
      case "current":
        return t(`Up to date (${run})`, `À jour (${run})`);
      case "behind":
        return t(
          `${run} → ${r.target?.version}`,
          `${run} → ${r.target?.version}`,
        );
      case "offered":
        return t(
          "Offered: at its next reading",
          "Proposée : à son relevé suivant",
        );
      case "refused":
        return t(
          `Refused: ${programReason(r.reason ?? "", lang)}`,
          `Refusée : ${programReason(r.reason ?? "", lang)}`,
        );
      default:
        return r.running
          ? t(`Runs ${run}`, `Tourne la ${run}`)
          : t(
              "Version unknown: text older than 0.4.0",
              "Version inconnue : texte d'avant la 0.4.0",
            );
    }
  }

  async function update() {
    setError(null);
    setSaid(null);
    // Les NAS sans clé d'accès : l'accord du hub, après « c'est bien vous » (verrou de la console).
    const direct = late.filter((r) => !r.keys).length;
    const proof = direct
      ? await confirm(
          "fleet.update",
          t(
            `Update Fulmar on ${direct} NAS.`,
            `Mettre Fulmar à jour sur ${direct} NAS.`,
          ),
        )
      : undefined;
    if (direct && !proof) return;
    start(async () => {
      const nas = late.map((r) => r.nas);
      const prepared = await prepareProgramUpdateAction(nas);
      if (!prepared.ok) return setError(prepared.error[lang]);
      const p = prepared.prepared;
      let offered: string[] = [];
      let refused = [...p.refused];
      if (p.direct.length) {
        const done = await approveProgramUpdateAction(
          p.direct,
          undefined,
          undefined,
          proof,
        );
        if (!done.ok) return setError(done.error[lang]);
        offered = offered.concat(done.offered);
        refused = refused.concat(done.refused);
      }
      if (p.order && p.keys.length) {
        if (!passkeysPossible())
          return setError(
            t(
              "This browser cannot use a passkey here.",
              "Ce navigateur ne peut pas se servir d'une clé d'accès ici.",
            ),
          );
        const assertion = await passkeyGesture({
          challenge: p.challenge ?? "",
          rpId: window.location.hostname,
          keys: prepared.keys,
        });
        if (!assertion) return setError(NO_SIGNATURE[lang]);
        const done = await approveProgramUpdateAction(
          p.keys,
          p.order,
          assertion,
        );
        if (!done.ok) return setError(done.error[lang]);
        offered = offered.concat(done.offered);
        refused = refused.concat(done.refused);
      }
      setSaid(
        t(
          offered.length > 1
            ? `Offered to ${offered.length} NAS: each takes it at its next reading, within a minute.`
            : "Offered: the NAS takes it at its next reading, within a minute.",
          offered.length > 1
            ? `Proposée à ${offered.length} NAS : chacun la prend à son relevé suivant, dans la minute.`
            : "Proposée : le NAS la prend à son relevé suivant, dans la minute.",
        ) +
          (refused.length
            ? t(" Left out: ", " Laissés de côté : ") +
              refused
                .map(
                  (r) =>
                    `${names[r.nas] ?? r.nas} (${programReason(r.reason, lang)})`,
                )
                .join(" ; ")
            : ""),
      );
    });
  }

  const withKeys = late.some((r) => r.keys);
  return (
    <section
      className="card flex flex-col gap-3 p-5"
      aria-labelledby="releveur"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id="releveur" className="m-0 text-[17px] font-semibold">
            {t("Fulmar on your NAS", "Fulmar sur vos NAS")}
          </h2>
          <p className="m-0 text-[13.5px] text-fg-2">
            {programSentence(rows, lang)}
          </p>
        </div>
        {late.length ? (
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={update}
          >
            {busy
              ? t("Updating…", "Mise à jour…")
              : withKeys
                ? t("Update with Touch ID", "Mettre à jour avec Touch ID")
                : t("Update", "Mettre à jour")}
          </button>
        ) : null}
      </div>
      {version.newer && version.latest ? (
        <div className="flex flex-col gap-1.5 rounded-[10px] bg-accent-bg p-3 text-[13.5px]">
          <span className="font-semibold">
            {t(
              `Fulmar ${version.latest} is available (this hub: ${version.current ?? "?"}).`,
              `Fulmar ${version.latest} est disponible (ce hub : ${version.current ?? "?"}).`,
            )}
          </span>
          <span>
            {t(
              "1. Update the hub, in its folder: ",
              "1. Mettez à jour le hub, dans son dossier : ",
            )}
            <code className="font-mono text-[12.5px]">docker compose pull</code>
            {t(" then ", " puis ")}
            <code className="font-mono text-[12.5px]">
              docker compose up -d
            </code>
            {t(
              ". Your NAS, settings and certificates are kept.",
              ". Vos NAS, réglages et certificats sont gardés.",
            )}
          </span>
          <span>
            {t(
              "2. Come back here and update your NAS: nothing to paste in DSM.",
              "2. Revenez ici et mettez à jour vos NAS : rien à recoller dans DSM.",
            )}
          </span>
          <a
            href={NOTES}
            target="_blank"
            rel="noreferrer"
            className="text-[var(--accent)]"
          >
            {t("What's new", "Les nouveautés")}
          </a>
        </div>
      ) : null}
      {rows.length ? (
        <ul className="m-0 flex list-none flex-col divide-y divide-[var(--border)] p-0">
          {rows.map((r) => (
            <li
              key={r.nas}
              className="flex items-center gap-3 py-2 text-[13.5px]"
            >
              <span
                className={`size-2 shrink-0 rounded-full ${DOT[r.state]}`}
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1 truncate">
                {names[r.nas] ?? r.nas}
              </span>
              <span className="meta text-right">{stateText(r)}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {said ? (
        <p className="m-0 text-[13.5px]" role="status">
          {said}
        </p>
      ) : null}
      {error ? (
        <p className="m-0 text-[13.5px] text-crit-text" role="alert">
          {error}
        </p>
      ) : null}
      {!version.newer && version.current ? (
        <p className="meta m-0">
          {version.licensed
            ? t(
                `This hub: version ${version.current}, the latest published.`,
                `Ce hub : version ${version.current}, la dernière publiée.`,
              )
            : t(
                `This hub: version ${version.current}. Without a subscription it never contacts Cape Pebble, so it cannot tell you about a newer one: `,
                `Ce hub : version ${version.current}. Sans abonnement, il ne contacte jamais Cape Pebble, et ne peut donc pas vous prévenir d'une plus récente : `,
              )}
          {version.licensed ? null : (
            <a
              href={NOTES}
              target="_blank"
              rel="noreferrer"
              className="text-[var(--accent)]"
            >
              {t("see what's new", "voir les nouveautés")}
            </a>
          )}
        </p>
      ) : null}
      <p className="meta m-0">
        {t(
          "Nothing to paste in DSM. Each NAS takes the new version at its next reading, within a minute, and keeps running the current one until then. It accepts only a version signed by Cape Pebble that you approved here, never an older one. A NAS that refuses says why on this page, and keeps running as before.",
          "Rien à recoller dans DSM. Chaque NAS prend la nouvelle version à son relevé suivant, dans la minute, et garde l'actuelle d'ici là. Il n'accepte qu'une version signée par Cape Pebble et que vous avez acceptée ici, jamais une plus ancienne. Un NAS qui refuse dit pourquoi sur cette page, et continue de tourner comme avant.",
        )}
      </p>
    </section>
  );
}
