"use client";

import { Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { removeNas } from "@/app/actions";
import { useGesture } from "@/components/auth/gesture";
import { Glyph } from "@/components/ui/settings";
import { tr } from "@/i18n";
import { useLocale } from "@/i18n/client";

/** « Retirer du parc » : une confirmation qui dit ce qui s'efface, et qu'il reste à supprimer la
 * tâche « Fulmar » dans DSM, puis le parc. */
export function RemoveNas({ nasId, name }: { nasId: string; name: string }) {
  const router = useRouter();
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const headingId = useId();
  const confirm = useGesture();

  async function remove() {
    setError(null);
    const proof = await confirm(
      `nas.remove:${nasId}`,
      t(
        `Remove ${name} from the fleet: it will no longer be watched.`,
        `Retirer ${name} du parc : il ne sera plus surveillé.`,
      ),
    );
    if (!proof) return;
    start(async () => {
      const result = await removeNas(nasId, lang, proof);
      if (!result.ok) return setError(result.reason ?? null);
      router.replace("/");
    });
  }

  return (
    <div className="srow flex-wrap">
      <Glyph icon={Trash2} tone="red" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="srow-t" id={headingId}>
          {t("Remove from the fleet", "Retirer du parc")}
        </span>
        <span className="srow-d">
          {asking
            ? t(
                "This hub refuses the NAS's readings from now on and erases what it kept of it: the history of its vitals, its paired phones. Also delete the “Fulmar” task in DSM: otherwise it stays in place, silent, refused by the hub.",
                "Ce hub refuse désormais les relevés du NAS et efface ce qu'il en gardait : l'historique de ses constantes, ses téléphones appairés. Supprimez aussi la tâche « Fulmar » dans DSM : sinon elle reste en place, muette, refusée par le hub.",
              )
            : t(
                "It is no longer watched; its history is erased",
                "Il n'est plus surveillé ; son historique est effacé",
              )}
        </span>
        {error ? (
          <span role="alert" className="text-[13px] text-crit-text">
            {error}
          </span>
        ) : null}
      </span>
      {asking ? (
        <span className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn btn-danger"
            onClick={remove}
            disabled={busy}
          >
            {busy
              ? t("Removing…", "Retrait…")
              : t(`Remove ${name}`, `Retirer ${name}`)}
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => setAsking(false)}
            disabled={busy}
          >
            {t("Cancel", "Annuler")}
          </button>
        </span>
      ) : (
        <button type="button" className="btn" onClick={() => setAsking(true)}>
          {t("Remove…", "Retirer…")}
        </button>
      )}
    </div>
  );
}
