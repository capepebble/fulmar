"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { volumeLimitsAction } from "@/app/[lang]/(console)/nas/add/actions";
import { tr } from "@/i18n";
import { useLocale } from "@/i18n/client";
import {
  limitsBody,
  limitText,
  tbFromGb,
  type VolumeLimits,
} from "@/lib/fleet/volume-limits";

/** Stockage › sous chaque volume (retour d'essai du 2026-12-23 : « ça sert à rien de venir dans les
 * réglages ») : sous quelle place libre il passe au jaune, puis au rouge. La règle en cours se lit
 * toujours ; « Modifier » ouvre les deux champs sur place. Un réglage du hub, jamais une écriture
 * sur le NAS. */
export function VolumeLimitLine({
  nasId,
  path,
  name,
  limits,
  demo = false,
}: {
  nasId: string;
  path: string;
  name: string;
  /** Les seuils de tous les volumes du NAS : le hub les garde ensemble. */
  limits: VolumeLimits;
  /** NAS fictif : on voit le réglage, rien ne s'enregistre. */
  demo?: boolean;
}) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const router = useRouter();
  const own = limits.volumes[path];
  const d = limits.defaults;
  const [open, setOpen] = useState(false);
  const [warning, setWarning] = useState("");
  const [failure, setFailure] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();

  const edit = () => {
    setWarning(tbFromGb(own?.warning_free_gb ?? d.warning_free_gb, lang));
    setFailure(tbFromGb(own?.failure_free_gb ?? d.failure_free_gb, lang));
    setError(null);
    setOpen(true);
  };
  const send = (fields: { warning: string; failure: string }) => {
    const mine = limitsBody({ [path]: fields });
    if (!mine.ok)
      return setError(
        t(
          "Type a size in TB, red below yellow.",
          "Tapez une place en To, le rouge sous le jaune.",
        ),
      );
    // Les autres volumes gardent les leurs ; vide, celui-ci reprend la règle commune.
    const { [path]: _mine, ...others } = limits.volumes;
    start(async () => {
      const r = await volumeLimitsAction(nasId, { ...others, ...mine.volumes });
      if (!r.ok) return setError(tr(lang, r.error));
      setOpen(false);
      router.refresh();
    });
  };

  if (!open)
    return (
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span className="meta">{limitText(own, d, lang)}</span>
        <button
          type="button"
          className="hit text-[var(--accent-text)] text-small"
          aria-label={t(
            `Change the alert thresholds of ${name}`,
            `Modifier les seuils d'alerte de ${name}`,
          )}
          onClick={edit}
        >
          {t("Change", "Modifier")}
        </button>
      </div>
    );
  return (
    <form
      className="flex flex-col gap-3 rounded-[14px] bg-surface-2 p-3.5"
      onSubmit={(e) => {
        e.preventDefault();
        send({ warning, failure });
      }}
    >
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-small">
        <Limit
          label={t("Yellow below", "Jaune sous")}
          value={warning}
          onChange={setWarning}
          aria={t(
            `${name}, yellow below, in TB free`,
            `${name}, jaune sous, en To libres`,
          )}
        />
        <Limit
          label={t("Red below", "Rouge sous")}
          value={failure}
          onChange={setFailure}
          aria={t(
            `${name}, red below, in TB free`,
            `${name}, rouge sous, en To libres`,
          )}
        />
      </div>
      {error ? (
        <span className="t-crit text-small" role="alert">
          {error}
        </span>
      ) : demo ? (
        <span className="meta">
          {t(
            "Fictitious NAS: nothing is saved.",
            "NAS fictif : rien ne s'enregistre.",
          )}
        </span>
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {own ? (
          <button
            type="button"
            className="mr-auto text-[var(--accent-text)] text-small"
            disabled={demo || busy}
            onClick={() => send({ warning: "", failure: "" })}
          >
            {t("Use the common rule", "Reprendre la règle commune")}
          </button>
        ) : null}
        <button
          type="button"
          className="btn h-8 px-3 text-small"
          onClick={() => setOpen(false)}
        >
          {t("Cancel", "Annuler")}
        </button>
        <button
          type="submit"
          className="btn btn-primary h-8 px-3.5 text-small"
          disabled={demo || busy}
        >
          {busy ? t("Saving…", "Enregistrement…") : t("Save", "Enregistrer")}
        </button>
      </div>
    </form>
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
        className="field h-8 w-16 px-2 text-right text-small tabular-nums"
        inputMode="decimal"
        placeholder="–"
        value={value}
        aria-label={aria}
        onChange={(e) => onChange(e.target.value)}
      />
      <span>{lang === "fr" ? "To libres" : "TB free"}</span>
    </label>
  );
}
