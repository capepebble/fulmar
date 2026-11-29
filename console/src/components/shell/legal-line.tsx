"use client";

import { tr } from "@/i18n";
import { useLocale } from "@/i18n/client";
import { PRODUCT_NAME, PRODUCT_VERSION, SOURCE_URL } from "@/lib/product";

/** Mentions de la licence (AGPL-3.0, articles 5 d et 13) : version, licence, code source. */
export function LegalLine({ className = "" }: { className?: string }) {
  const lang = useLocale();
  return (
    <p className={`meta m-0 leading-[1.45] ${className}`}>
      {PRODUCT_NAME} {PRODUCT_VERSION} ·{" "}
      <a
        href="https://www.gnu.org/licenses/agpl-3.0.html"
        target="_blank"
        rel="noreferrer"
        className="text-inherit underline-offset-2 hover:text-fg"
      >
        AGPL-3.0
      </a>{" "}
      ·{" "}
      <a
        href={SOURCE_URL}
        target="_blank"
        rel="noreferrer"
        className="text-inherit underline-offset-2 hover:text-fg"
      >
        {tr(lang, { en: "Source code", fr: "Code source" })}
      </a>
    </p>
  );
}
