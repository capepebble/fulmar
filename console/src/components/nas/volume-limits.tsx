"use client";

import { HardDrive } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { volumeLimitsAction } from "@/app/[lang]/(console)/nas/add/actions";
import { tr } from "@/i18n";
import { useLocale } from "@/i18n/client";
import {
  limitsBody,
  tbFromGb,
  type VolumeLimits,
} from "@/lib/fleet/volume-limits";
import { Glyph, Group } from "../ui/settings";

export interface VolumeLine {
  path: string;
  name: string;
  /** « 87 % · 11,3 To libres sur 87 To ». */
  usage: string;
}

/** Réglages d'un NAS › Volumes (retour d'essai du 2026-12-21) : par défaut, un volume est à
 * surveiller passé 80 % s'il lui reste moins de 5 To ; ici, chacun dit lui-même, volume par
 * volume, sous quelle place libre il veut du jaune, puis du rouge. Un réglage du hub, jamais une
 * écriture sur le NAS. */
export function VolumeLimitsGroup({
  nasId,
  volumes,
  limits,
  demo = false,
}: {
  nasId: string;
  volumes: VolumeLine[];
  limits: VolumeLimits;
  /** NAS fictif : on voit le réglage, rien ne s'enregistre. */
  demo?: boolean;
}) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const router = useRouter();
  const initial = () =>
    Object.fromEntries(
      volumes.map((v) => [
        v.path,
        {
          warning: tbFromGb(
            limits.volumes[v.path]?.warning_free_gb ?? null,
            lang,
          ),
          failure: tbFromGb(
            limits.volumes[v.path]?.failure_free_gb ?? null,
            lang,
          ),
        },
      ]),
    );
  const [fields, setFields] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, start] = useTransition();
  const changed = JSON.stringify(fields) !== JSON.stringify(saved);
  const d = limits.defaults;
  const set = (path: string, key: "warning" | "failure", value: string) => {
    setDone(false);
    setError(null);
    setFields((f) => ({ ...f, [path]: { ...f[path], [key]: value } }));
  };
  const save = () => {
    const body = limitsBody(fields);
    if (!body.ok) {
      setError(
        t(
          `${body.path}: type a size in TB, red below yellow.`,
          `${body.path} : tapez une place en To, le rouge sous le jaune.`,
        ),
      );
      return;
    }
    start(async () => {
      const r = await volumeLimitsAction(nasId, body.volumes);
      if (!r.ok) {
        setError(tr(lang, r.error));
        return;
      }
      setSaved(fields);
      setDone(true);
      router.refresh();
    });
  };
  return (
    <Group
      id="volumes"
      label={t("Volumes", "Volumes")}
      note={t(
        `By default a volume needs watching past ${d.warning_pct} % used with less than ${tbFromGb(d.warning_free_gb, lang)} TB free, and fails past ${d.failure_pct} % with less than ${tbFromGb(d.failure_free_gb, lang)} TB. Here you choose, volume by volume, below how much free space you want yellow, then red; left empty, the common rule applies. A hub setting: nothing is written on the NAS.`,
        `Par défaut, un volume est à surveiller passé ${d.warning_pct} % s'il lui reste moins de ${tbFromGb(d.warning_free_gb, lang)} To, et en échec passé ${d.failure_pct} % sous ${tbFromGb(d.failure_free_gb, lang)} To. Ici, vous choisissez, volume par volume, sous quelle place libre vous voulez du jaune, puis du rouge ; laissé vide, la règle commune s'applique. Un réglage du hub : rien ne s'écrit sur le NAS.`,
      )}
    >
      {volumes.map((v) => (
        <div key={v.path} className="srow flex-wrap gap-y-2.5">
          <Glyph icon={HardDrive} />
          <span className="flex min-w-[11rem] flex-1 basis-[11rem] flex-col gap-0.5">
            <span className="srow-t">{v.name}</span>
            <span className="srow-d">{v.usage}</span>
          </span>
          <span className="ml-auto flex flex-none flex-wrap items-center justify-end gap-x-3 gap-y-2 text-[13px] text-fg-2">
            <Limit
              label={t("Yellow below", "Jaune sous")}
              value={fields[v.path]?.warning ?? ""}
              onChange={(x) => set(v.path, "warning", x)}
              aria={t(
                `${v.name}, yellow below, in TB free`,
                `${v.name}, jaune sous, en To libres`,
              )}
            />
            <Limit
              label={t("Red below", "Rouge sous")}
              value={fields[v.path]?.failure ?? ""}
              onChange={(x) => set(v.path, "failure", x)}
              aria={t(
                `${v.name}, red below, in TB free`,
                `${v.name}, rouge sous, en To libres`,
              )}
            />
          </span>
        </div>
      ))}
      <div className="srow plain justify-end gap-3">
        {error ? (
          <span className="t-crit text-[13px]" role="alert">
            {error}
          </span>
        ) : done ? (
          <span className="text-[13px] text-fg-2" role="status">
            {t(
              "Saved: the check uses it at once.",
              "Enregistré : le contrôle en tient compte tout de suite.",
            )}
          </span>
        ) : null}
        <button
          type="button"
          className="btn btn-primary h-8 px-3.5 text-[13px]"
          disabled={demo || !changed || busy}
          onClick={save}
        >
          {busy ? t("Saving…", "Enregistrement…") : t("Save", "Enregistrer")}
        </button>
      </div>
    </Group>
  );
}

function Limit({
  label,
  value,
  onChange,
  aria,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  aria: string;
}) {
  const lang = useLocale();
  return (
    <label className="flex items-center gap-1.5">
      <span>{label}</span>
      <input
        className="field h-8 w-16 px-2 text-right text-[13.5px] tabular-nums"
        inputMode="decimal"
        placeholder="–"
        value={value}
        aria-label={aria}
        onChange={(e) => onChange(e.target.value)}
      />
      <span>{lang === "fr" ? "To" : "TB"}</span>
    </label>
  );
}
