import Link from "next/link";
import { type Locale, tr } from "@/i18n";
import { bytes } from "@/lib/agents/time";
import { front, inBay } from "@/lib/fleet/chassis";
import { diskSentence, diskVerdict, wearText } from "@/lib/fleet/disks";
import type { FillForecast } from "@/lib/fleet/forecast";
import {
  formatMonthDay,
  powerOnAge,
  volumeName,
  volumeTone,
} from "@/lib/fleet/present";
import type { Point } from "@/lib/fleet/series";
import { storageStatus } from "@/lib/fleet/storage-words";
import type { Disk, Nas, Share, Volume } from "@/lib/fleet/types";
import type { VolumeLimits } from "@/lib/fleet/volume-limits";
import { formatPct, formatTemp } from "@/lib/format";
import { TodoMenu } from "../fleet/todo-gestures";
import { shareHref } from "../shell/nav";
import { Card, CardHeader } from "../ui/card";
import { NasFront } from "../ui/nas-front";
import { Sparkline } from "../ui/sparkline";
import { DataTable } from "../ui/table";
import { VolumeLimitLine } from "./volume-limits";

function forecastText(
  f: FillForecast | undefined,
  now: Date,
  tz: string,
  lang: Locale,
): string | null {
  if (!f || f.kind === "unknown") return null;
  if (f.kind === "date") {
    const when = formatMonthDay(f.at, now, tz, lang);
    return tr(lang, { en: `full around ${when}`, fr: `plein vers le ${when}` });
  }
  return tr(lang, {
    en: "stable over 30 days, no fill date in sight",
    fr: "stable sur 30 jours, aucune date de remplissage en vue",
  });
}

/** Un volume : la place qui reste en grand, ce qui est pris, puis ses 30 derniers jours. */
function VolumeBlock({
  lang,
  nas,
  volume,
  forecast,
  history,
  limits,
  now,
  tz,
}: {
  lang: Locale;
  nas: Nas;
  volume: Volume;
  /** Les seuils du NAS ; `null` : ce NAS n'en a pas (agent d'un fichier). */
  limits: VolumeLimits | null;
  forecast?: FillForecast;
  /** Remplissage sur 30 jours, en %. */
  history?: Point[];
  now: Date;
  tz: string;
}) {
  const tone = volumeTone(nas, volume);
  const name = volumeName(volume.path);
  const free =
    volume.totalBytes != null && volume.usedBytes != null
      ? bytes(Math.max(0, volume.totalBytes - volume.usedBytes), lang)
      : null;
  const outlook = forecastText(forecast, now, tz, lang);
  const meta = [
    volume.raid,
    volume.fs,
    volume.status === "almost_full"
      ? tr(lang, {
          en: "almost full according to DSM",
          fr: "presque plein selon DSM",
        })
      : volume.status !== "normal"
        ? storageStatus(volume.status, lang)
        : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="grid items-center gap-x-10 gap-y-4 px-[18px] py-6 md:grid-cols-[minmax(180px,260px)_minmax(0,1fr)] md:px-8">
      <div className="flex flex-col gap-1.5">
        <span className="font-semibold text-display leading-none tracking-[-0.03em]">
          {free ?? formatPct(volume.pct, lang)}
        </span>
        <span className="text-body text-fg-2">
          {free
            ? tr(lang, { en: `free on ${name}`, fr: `libres sur ${name}` })
            : tr(lang, { en: `used on ${name}`, fr: `pris sur ${name}` })}
        </span>
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-small text-fg-2">
          <span>
            {tr(lang, {
              en: `${volume.used} used of ${volume.total}`,
              fr: `${volume.used} pris sur ${volume.total}`,
            })}
          </span>
          <span className={tone === "ok" ? undefined : `t-${tone}`}>
            {[formatPct(volume.pct, lang), outlook].filter(Boolean).join(", ")}
          </span>
        </div>
        <span className="bar h-3.5" aria-hidden="true">
          <span
            className={`fill-${tone}`}
            style={{ width: `${Math.max(1, Math.min(100, volume.pct))}%` }}
          />
        </span>
        {history?.length ? (
          <Sparkline
            lang={lang}
            points={history}
            max={100}
            color="c1"
            label={tr(lang, {
              en: `Usage of ${name} over 30 days`,
              fr: `Remplissage de ${name} sur 30 jours`,
            })}
            format={(v) => formatPct(v, lang, 1)}
            width={240}
            height={40}
            fluid
            span={{ from: now.getTime() - 30 * 86_400_000, to: now.getTime() }}
          />
        ) : null}
        {meta ? <div className="meta">{meta}</div> : null}
        {limits && volume.path.startsWith("/volume") ? (
          <VolumeLimitLine
            nasId={nas.id}
            path={volume.path}
            name={name}
            limits={limits}
            demo={!nas.live}
          />
        ) : null}
      </div>
    </div>
  );
}

/** Un disque, à côté du dessin : le numéro de sa baie, sa taille, son âge, sa température. */
function DiskLine({
  nas,
  disk,
  known,
  menus,
  now,
  tz,
  lang,
}: {
  nas: Nas;
  disk: Disk;
  /** Vrai quand un disque de ce NAS porte un geste : la colonne se réserve pour tous. */
  menus: boolean;
  now: Date;
  tz: string;
  /** Faux quand le NAS ne répond plus : son état est celui de la dernière lecture. */
  known: boolean;
  lang: Locale;
}) {
  const verdict = diskVerdict(disk, lang);
  const wear = disk.wear ? wearText(disk.wear, lang) : null;
  const age = powerOnAge(disk.hours, lang);
  const aside = disk.wear?.aside;
  const parked =
    aside?.kind === "later" && aside.until
      ? tr(lang, {
          en: `back on ${formatMonthDay(aside.until, now, tz, lang)}, or if it gets worse`,
          fr: `revient le ${formatMonthDay(aside.until, now, tz, lang)}, ou s'il empire`,
        })
      : aside
        ? tr(lang, {
            en: "comes back if it gets worse",
            fr: "revient s'il empire",
          })
        : null;
  const meta = [
    disk.model,
    wear ??
      (disk.wear
        ? disk.wear.lastTest === "completed"
          ? tr(lang, {
              en: "S.M.A.R.T. test passed",
              fr: "test S.M.A.R.T. réussi",
            })
          : tr(lang, { en: "no sign of wear", fr: "aucun signe d'usure" })
        : null),
    parked,
    aside?.note || null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <li
      className={`grid ${menus ? "grid-cols-[28px_minmax(0,1fr)_auto_auto_32px]" : "grid-cols-[28px_minmax(0,1fr)_auto_auto]"} items-center gap-x-3.5 border-border-2 border-b-[0.5px] py-3 last:border-0`}
    >
      <span className="grid size-7 place-items-center rounded-[8px] bg-surface-2 font-semibold text-small text-fg-2 tabular-nums">
        <span className="sr-only">
          {disk.slot === "m2" ? "M.2 " : tr(lang, { en: "Bay ", fr: "Baie " })}
        </span>
        {disk.bay}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="text-body">
          <span className="font-semibold">{disk.size}</span>
          {age ? (
            <span className="text-fg-2">
              {" · "}
              {age}
              <span className="max-md:sr-only">
                {tr(lang, { en: " running", fr: " de marche" })}
              </span>
            </span>
          ) : null}
        </span>
        {meta ? <span className="meta">{meta}</span> : null}
      </span>
      <span className="text-small text-fg-2 tabular-nums">
        {known && disk.temp ? formatTemp(disk.temp, lang) : null}
      </span>
      <span
        className={
          known
            ? `min-w-[74px] text-right font-semibold text-small t-${verdict.tone}`
            : "text-small text-fg-3"
        }
      >
        {verdict.label}
      </span>
      {known && disk.wear?.name && (disk.wear.status || aside) ? (
        <TodoMenu
          nasId={nas.id}
          nasName={nas.name}
          checkId="storage.disk_wear"
          disk={disk.wear.name}
          aside={
            aside ? (aside.whole ? { whole: aside.kind } : "disk") : undefined
          }
          about={disk.wear.name}
        />
      ) : null}
    </li>
  );
}

/** Les disques du NAS, à leur place : la façade dessinée, puis la liste, mêmes numéros. */
function Disks({
  nas,
  now,
  tz,
  lang,
}: {
  nas: Nas;
  now: Date;
  tz: string;
  lang: Locale;
}) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const known = nas.agent.kind === "ok";
  const drawing = front(nas, known);
  const menus = known && nas.disks.some((d) => d.wear?.status || d.wear?.aside);
  const model = nas.model && nas.model !== "–" ? nas.model : "";
  const sentence = [model, diskSentence(nas, lang)].filter(Boolean).join(", ");
  const groups = [
    { id: "bay", title: null, disks: nas.disks.filter(inBay) },
    {
      id: "m2",
      title: t("M.2 cache", "Cache M.2"),
      disks: nas.disks.filter((d) => d.slot === "m2"),
    },
    {
      id: "unit",
      title: t("Expansion unit", "Unité d'extension"),
      disks: nas.disks.filter((d) => d.slot === "unit"),
    },
  ].filter((g) => g.disks.length);
  return (
    <Card labelledBy="disques">
      <CardHeader id="disques" title={t("Disks", "Disques")} meta={sentence} />
      {nas.disks.length ? (
        <div className="grid items-center gap-x-10 gap-y-6 px-[18px] pt-2 pb-5 md:px-8 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <div className="flex flex-col items-center gap-3 py-3">
            <NasFront
              front={drawing}
              label={sentence}
              numbers
              className={
                drawing.rack
                  ? "h-auto w-full max-w-[420px]"
                  : "h-auto max-h-[240px] w-full max-w-[340px]"
              }
            />
            {drawing.bays.length > drawing.perRow ? (
              <p className="meta m-0 max-w-[340px] text-center">
                {t(
                  "Numbers are DSM's. Rows may be ordered differently on your model: check the number on the NAS before you remove a disk.",
                  "Les numéros sont ceux de DSM. Sur votre modèle, les rangées peuvent suivre un autre ordre : vérifiez le numéro sur le NAS avant de retirer un disque.",
                )}
              </p>
            ) : null}
          </div>
          <div className="flex min-w-0 flex-col gap-4">
            {groups.map((g) => (
              <div key={g.id}>
                {g.title ? (
                  <h3 className="meta m-0 font-semibold">{g.title}</h3>
                ) : null}
                <ul className="m-0 list-none p-0">
                  {g.disks.map((d) => (
                    <DiskLine
                      key={d.device ?? `${g.id}-${d.bay}`}
                      nas={nas}
                      disk={d}
                      known={known}
                      menus={menus}
                      now={now}
                      tz={tz}
                      lang={lang}
                    />
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <p className="m-0 px-[18px] py-4 text-fg-2">
          {t("No disk read.", "Aucun disque lu.")}
        </p>
      )}
    </Card>
  );
}

/** Les dossiers partagés, le plus lourd d'abord (2026-12-23 : « combien pèse chacun ? ») : le poids
 * que DSM tient pour chacun, et sa part de ce qui est pris sur son volume. */
function Shares({
  nas,
  weighs,
  lang,
}: {
  nas: Nas;
  /** Ce NAS peut peser ses dossiers : chaque ligne y mène (2026-12-23). */
  weighs: boolean;
  lang: Locale;
}) {
  if (!nas.shares.length) return null;
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const weighed = nas.shares.some((s) => s.usedBytes != null);
  const several = new Set(nas.shares.map((s) => s.volume)).size > 1;
  return (
    <Card labelledBy="partages">
      <CardHeader
        id="partages"
        title={t("Shared folders", "Dossiers partagés")}
        meta={weighed ? t("Heaviest first", "Le plus lourd d'abord") : null}
      />
      <DataTable
        label={t("Shared folders", "Dossiers partagés")}
        columns={[
          { label: t("Folder", "Dossier"), kind: "name" },
          ...(weighed ? [{ label: t("Size", "Poids") }] : []),
          { label: t("Recycle bin", "Corbeille") },
          { label: t("Snapshots", "Instantanés") },
          ...(weighs
            ? [{ label: t("Folders", "Dossiers"), kind: "action" as const }]
            : []),
        ]}
        rows={nas.shares.map((s) => ({
          key: s.name,
          cells: [
            several && s.volume ? (
              <span key="n" className="flex flex-col">
                {s.name}
                <span className="meta font-normal">{volumeName(s.volume)}</span>
              </span>
            ) : (
              s.name
            ),
            ...(weighed
              ? [<ShareSize key="p" nas={nas} share={s} lang={lang} />]
              : []),
            s.recycleBin ? t("On", "Active") : t("Off", "Coupée"),
            s.snapshots,
            ...(weighs
              ? [
                  <Link
                    key="d"
                    href={shareHref(nas.id, s.name)}
                    className="btn"
                    aria-label={t(
                      `What takes up space in ${s.name}`,
                      `Ce qui prend de la place dans ${s.name}`,
                    )}
                  >
                    {t("See inside", "Voir dedans")}
                  </Link>,
                ]
              : []),
          ],
        }))}
      />
    </Card>
  );
}

function ShareSize({
  nas,
  share,
  lang,
}: {
  nas: Nas;
  share: Share;
  lang: Locale;
}) {
  if (share.usedBytes == null)
    return (
      <span className="text-fg-3">
        {tr(lang, { en: "not counted by DSM", fr: "non compté par DSM" })}
      </span>
    );
  const used = nas.volumes.find((v) => v.path === share.volume)?.usedBytes;
  const pct = used ? Math.min(100, (share.usedBytes / used) * 100) : null;
  return (
    <span className="flex max-w-[220px] flex-col gap-1.5">
      <span className="flex items-baseline justify-between gap-3 tabular-nums">
        <span className="font-medium">
          {share.usedBytes === 0
            ? tr(lang, { en: "empty", fr: "vide" })
            : bytes(share.usedBytes, lang)}
        </span>
        {pct ? (
          <span className="text-fg-2 text-small">
            {pct < 1
              ? tr(lang, { en: "under 1%", fr: "moins de 1 %" })
              : formatPct(pct, lang)}
          </span>
        ) : null}
      </span>
      {pct ? (
        <span className="bar h-1.5" aria-hidden="true">
          <span
            style={{ width: `${Math.max(1, pct)}%`, background: "var(--c1)" }}
          />
        </span>
      ) : null}
    </span>
  );
}

/** Onglet Stockage (revue du 2026-12-21) : le NAS dessiné et ses disques, puis la place qui
 * reste, les groupes de stockage et les dossiers partagés. */
export function StorageSection({
  lang,
  nas,
  forecasts,
  histories,
  limits,
  weighs,
  now,
  tz,
}: {
  lang: Locale;
  nas: Nas;
  limits: VolumeLimits | null;
  weighs: boolean;
  forecasts: Map<string, FillForecast>;
  histories: Map<string, Point[]>;
  now: Date;
  tz: string;
}) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  return (
    <>
      <Disks nas={nas} now={now} tz={tz} lang={lang} />
      {nas.volumes.length ? (
        <Card labelledBy="volumes">
          <CardHeader id="volumes" title="Volumes" />
          <div className="divide-y-[0.5px] divide-border-2">
            {nas.volumes.map((v) => (
              <VolumeBlock
                key={v.path}
                lang={lang}
                nas={nas}
                volume={v}
                forecast={forecasts.get(v.path)}
                history={histories.get(v.path)}
                limits={limits}
                now={now}
                tz={tz}
              />
            ))}
          </div>
        </Card>
      ) : null}
      {nas.pools.length ? (
        <Card labelledBy="grappes">
          <CardHeader
            id="grappes"
            title={t("Storage pools", "Groupes de stockage")}
          />
          {nas.pools.map((p) => (
            <div key={p.name} className="row justify-between">
              <span className="font-medium">{p.name}</span>
              <span className="text-fg-2">
                {p.raid} ·{" "}
                {p.activity ? (
                  <span className="text-[var(--accent-text)]">
                    {p.activity.label}
                    {p.activity.pct !== null
                      ? ` ${formatPct(p.activity.pct, lang, 1)}`
                      : ""}
                    {p.activity.scheduled
                      ? t(
                          ", started by DSM's schedule",
                          ", lancé par le calendrier de DSM",
                        )
                      : ""}
                  </span>
                ) : (
                  storageStatus(p.status, lang)
                )}
              </span>
            </div>
          ))}
        </Card>
      ) : null}
      <Shares nas={nas} weighs={weighs} lang={lang} />
    </>
  );
}
