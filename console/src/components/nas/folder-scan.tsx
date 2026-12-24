"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import {
  eraseFoldersAction,
  folderScansAction,
  scanFoldersAction,
  stopFolderScanAction,
} from "@/app/[lang]/(console)/nas/[nasId]/storage/actions";
import { nasSettingsHref, shareHref } from "@/components/shell/nav";
import { Card, CardHeader } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { type Texts, tr } from "@/i18n";
import { useLocale } from "@/i18n/client";
import { bytes, formatInt, since } from "@/lib/agents/time";
import {
  type FolderScans,
  scanFailure,
  scanSignature,
} from "@/lib/fleet/weights";
import { duration, formatPct } from "@/lib/format";

const POLL_MS = 5_000;
/** Sans nouvelle depuis ce temps, le NAS se tait : par le relais, il parle toutes les 2 minutes. */
const SILENT_MS = 6 * 60_000;

/** Lancer, suivre, arrêter la lecture du poids des dossiers d'un dossier partagé (conception
 * 2026-12-23-pour-la-0.7.0, section 8). Un seul état à la fois ; l'avancement se relit toutes les
 * cinq secondes, et la page se remplit d'elle-même à la fin. */
export function FolderScanCard({
  nasId,
  share,
  initial,
  dsmBytes,
  relay,
  waitsUntil,
  kept,
  demo,
}: {
  nasId: string;
  share: string;
  initial: FolderScans;
  /** Le poids que DSM compte pour ce dossier partagé : l'avancement s'y mesure. */
  dsmBytes: number | null;
  relay: boolean;
  /** Le droit est donné, et attend son heure (déjà écrite). */
  waitsUntil: string | null;
  /** Un résultat est affiché : on propose de relire, et d'effacer. */
  kept: boolean;
  demo: boolean;
}) {
  const lang = useLocale();
  const router = useRouter();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const [scans, setScans] = useState(initial);
  const [files, setFiles] = useState(false);
  const [error, setError] = useState<Texts | null>(null);
  const [busy, start] = useTransition();
  const { scan } = scans;
  const active = scan !== null && scan.state !== "failed";
  const mine = scan?.share === share;

  useEffect(() => {
    if (!active) return;
    let gone = false;
    const timer = setInterval(async () => {
      const got = await folderScansAction(nasId).catch(() => null);
      if (gone || !got) return;
      setScans((before) => {
        if (scanSignature(before) !== scanSignature(got)) router.refresh();
        return got;
      });
    }, POLL_MS);
    return () => {
      gone = true;
      clearInterval(timer);
    };
  }, [active, nasId, router]);

  function run(
    act: () => Promise<
      { ok: true; scans: FolderScans | null } | { ok: false; error: Texts }
    >,
    /** Le suivi s'affiche en haut de la page : sous un long résultat, on ne le verrait pas. */
    follow = false,
  ) {
    setError(null);
    start(async () => {
      const got = await act();
      if (!got.ok) return setError(got.error);
      if (got.scans) setScans(got.scans);
      router.refresh();
      if (follow) window.scrollTo({ top: 0 });
    });
  }

  const problem = error ? (
    <p role="alert" className="m-0 text-crit-text text-small">
      {error[lang]}
    </p>
  ) : null;

  if (active && mine) {
    const said = scan.said;
    const pct =
      said && dsmBytes ? Math.min(99, (said.bytes / dsmBytes) * 100) : null;
    const silent =
      scan.toldAt !== null &&
      Date.now() - new Date(scan.toldAt).getTime() > SILENT_MS;
    return (
      <Card labelledBy="lecture">
        <CardHeader
          id="lecture"
          title={
            scan.state === "asked"
              ? t("Asked", "Demandé")
              : said?.sending
                ? t("Read, the result is on its way", "Lu, le résultat arrive")
                : t("Reading folder sizes", "Lecture du poids des dossiers")
          }
          action={
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => run(() => stopFolderScanAction(nasId))}
            >
              {t("Stop", "Arrêter")}
            </button>
          }
        />
        <div
          role="status"
          className="flex flex-col gap-2.5 px-[18px] py-4 text-body"
        >
          {scan.state === "asked" || !said ? (
            <p className="m-0">
              {relay
                ? t(
                    "The NAS takes the request within two minutes, through the relay, and its progress shows here soon after. Nothing else to do.",
                    "Le NAS prend la demande dans les deux minutes, par le relais, et son avancement s'affiche ici peu après. Rien d'autre à faire.",
                  )
                : t(
                    "The NAS takes the request within 30 seconds, and its progress shows here within a minute. Nothing else to do.",
                    "Le NAS prend la demande dans les 30 secondes, et son avancement s'affiche ici dans la minute. Rien d'autre à faire.",
                  )}
            </p>
          ) : (
            <>
              <p className="m-0 tabular-nums">
                <span className="font-semibold">{bytes(said.bytes, lang)}</span>{" "}
                {t(
                  `in ${formatInt(said.files, lang)} files so far`,
                  `dans ${formatInt(said.files, lang)} fichiers pour l'instant`,
                )}
                {said.seconds >= 60
                  ? t(
                      `, for ${duration(Math.round(said.seconds / 60), lang)}`,
                      `, depuis ${duration(Math.round(said.seconds / 60), lang)}`,
                    )
                  : ""}
              </p>
              {pct !== null && !said.sending ? (
                <span className="flex items-center gap-3">
                  <span className="bar h-1.5 flex-1" aria-hidden="true">
                    <span
                      style={{
                        width: `${Math.max(1, pct)}%`,
                        background: "var(--c1)",
                      }}
                    />
                  </span>
                  <span className="text-fg-2 text-small tabular-nums">
                    {t(
                      `about ${formatPct(pct, lang)}`,
                      `environ ${formatPct(pct, lang)}`,
                    )}
                  </span>
                </span>
              ) : null}
              <p className="meta m-0">
                {silent && scan.toldAt
                  ? t(
                      `No news from the NAS for a while (last ${since(scan.toldAt, new Date(), lang)}).`,
                      `Pas de nouvelle du NAS depuis un moment (dernière ${since(scan.toldAt, new Date(), lang)}).`,
                    )
                  : t(
                      "At low priority: whoever uses the NAS goes first. You can leave this page.",
                      "En priorité basse : ceux qui se servent du NAS passent devant. Vous pouvez quitter cette page.",
                    )}
              </p>
            </>
          )}
          {problem}
        </div>
      </Card>
    );
  }

  if (active)
    return (
      <Card labelledBy="lecture">
        <CardHeader
          id="lecture"
          title={t(
            `This NAS is reading ${scan.share}`,
            `Ce NAS lit ${scan.share}`,
          )}
          action={
            <Link href={shareHref(nasId, scan.share)} className="btn">
              {t("Follow it", "Suivre")}
            </Link>
          }
        />
        <p className="m-0 px-[18px] py-4 text-body">
          {t(
            "One shared folder at a time: this one can be read afterwards.",
            "Un dossier partagé à la fois : celui-ci pourra être lu ensuite.",
          )}
        </p>
      </Card>
    );

  if (!scans.allowed && !demo)
    return (
      <Card labelledBy="lecture">
        <CardHeader
          id="lecture"
          title={
            waitsUntil
              ? t("Allowed soon", "Bientôt permis")
              : t(
                  "This NAS does not let its folder sizes be read",
                  "Ce NAS ne laisse pas lire le poids de ses dossiers",
                )
          }
          action={
            waitsUntil ? null : (
              <Link
                href={`${nasSettingsHref(nasId)}#droits`}
                className="btn btn-primary"
              >
                {t("Allow it…", "Le permettre…")}
              </Link>
            )
          }
        />
        <p className="m-0 max-w-[70ch] px-[18px] py-4 text-body">
          {waitsUntil
            ? t(
                `You gave this NAS that right. It counts after one day: ${waitsUntil}.`,
                `Vous avez donné ce droit à ce NAS. Il vaut au bout d'un jour : ${waitsUntil}.`,
              )
            : t(
                "Folder names can say a lot, so each NAS decides. Turn on “Read folder sizes” in its settings. It is free, and only ever reads.",
                "Des noms de dossiers en disent long : chaque NAS décide. Allumez « Lire le poids des dossiers » dans ses réglages. C'est gratuit, et cela ne fait que lire.",
              )}
        </p>
      </Card>
    );

  const failed = mine && scan?.state === "failed";
  return (
    <Card labelledBy="lecture">
      <CardHeader
        id="lecture"
        title={
          failed
            ? t("Not read", "Pas lu")
            : kept
              ? t("Read these folders again", "Relire ces dossiers")
              : t(
                  `What takes up space in ${share}?`,
                  `Qu'est-ce qui prend de la place dans ${share} ?`,
                )
        }
      />
      <div className="flex flex-col gap-4 px-[18px] py-4 text-body">
        {failed ? (
          <p role="alert" className="m-0 max-w-[70ch]">
            {scanFailure(scan.why)[lang]}
          </p>
        ) : kept ? null : (
          <p className="m-0 max-w-[70ch]">
            {t(
              "The NAS goes through this shared folder and sends the names and sizes of its folders to this hub, and nowhere else. No file is opened, nothing is changed. A few minutes as a rule, hours for millions of files.",
              "Le NAS parcourt ce dossier partagé et envoie le nom et la taille de ses dossiers à ce hub, et nulle part ailleurs. Aucun fichier n'est ouvert, rien n'est modifié. Quelques minutes en général, des heures pour des millions de fichiers.",
            )}
          </p>
        )}
        <div className="flex max-w-[70ch] items-start justify-between gap-4">
          <span className="flex flex-col gap-0.5">
            <span className="font-medium">
              {t(
                "Also list the 50 largest files",
                "Lister aussi les 50 plus gros fichiers",
              )}
            </span>
            <span className="meta">
              {t(
                "Their names are then sent too.",
                "Leurs noms sont alors envoyés aussi.",
              )}
            </span>
          </span>
          <Switch
            on={files}
            label={t(
              "Also list the 50 largest files",
              "Lister aussi les 50 plus gros fichiers",
            )}
            disabled={busy || demo}
            onToggle={() => setFiles(!files)}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            className={kept ? "btn" : "btn btn-primary"}
            disabled={busy || demo}
            onClick={() =>
              run(() => scanFoldersAction(nasId, share, files), true)
            }
          >
            {failed
              ? t("Try again", "Réessayer")
              : kept
                ? t("Read these folders again", "Relire ces dossiers")
                : t("Read folder sizes", "Lire le poids des dossiers")}
          </button>
          {kept ? (
            <button
              type="button"
              className="btn"
              disabled={busy || demo}
              onClick={() => run(() => eraseFoldersAction(nasId, share))}
            >
              {t("Erase this result", "Effacer ce résultat")}
            </button>
          ) : null}
          {demo ? (
            <span className="meta">
              {t(
                "A fictitious NAS: there is nothing to read.",
                "Un NAS fictif : il n'y a rien à lire.",
              )}
            </span>
          ) : null}
        </div>
        {problem}
      </div>
    </Card>
  );
}
