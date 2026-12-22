import { ArrowRight, WifiOff } from "lucide-react";
import Link from "next/link";
import { type Locale, tr } from "@/i18n";
import { silence } from "@/lib/fleet/silent";
import type { Nas } from "@/lib/fleet/types";
import { nasSettingsHref } from "../shell/nav";

/** Ce que dit d'abord la page d'un NAS qui ne répond plus : depuis quand, et quoi vérifier. */
export function SilentNotice({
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
  const said = silence(nas, now, tz, lang);
  if (!said) return null;
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  return (
    <section
      className="card flex gap-4 p-[18px] max-md:flex-col md:gap-5 md:p-6"
      aria-labelledby="silence"
    >
      <span
        className="flex size-11 flex-none items-center justify-center rounded-full bg-off-bg text-off-text"
        aria-hidden="true"
      >
        <WifiOff className="size-5" />
      </span>
      <div className="flex min-w-0 max-w-[68ch] flex-col gap-3">
        <div>
          <h2
            className="m-0 font-semibold text-head leading-[1.25] tracking-[-0.016em]"
            id="silence"
          >
            {said.title}
          </h2>
          <p className="m-0 mt-1 text-body text-fg-2">
            {said.last ? `${said.last} ` : ""}
            {t(
              "Its page fills in again by itself as soon as it answers.",
              "Sa page se remplit de nouveau d'elle-même dès qu'il répond.",
            )}
          </p>
        </div>
        <ol className="m-0 flex list-decimal flex-col gap-1.5 pl-[22px] text-body leading-[1.5] marker:text-fg-3">
          {said.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <Link
          href={`${nasSettingsHref(nas.id)}#liaison`}
          className="inline-flex w-fit items-center gap-1.5 text-body max-md:min-h-11"
        >
          {t("Still nothing? Every check", "Toujours rien ? Tout vérifier")}
          <ArrowRight className="size-4" aria-hidden="true" />
        </Link>
      </div>
    </section>
  );
}
