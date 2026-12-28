import {
  BadgeCheck,
  BookOpen,
  Code2,
  Globe,
  Info,
  Keyboard,
  Scale,
  Sparkles,
  SunMoon,
} from "lucide-react";
import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { LanguageGap } from "@/components/settings/language-gap";
import { LanguageChoice, ThemeChoice } from "@/components/shell/sidebar";
import { Glyph, Group, Row } from "@/components/ui/settings";
import { type Locale, tr } from "@/i18n";
import { pageLocale } from "@/i18n/locales";
import { isHub } from "@/lib/agents/config";
import { hubReadiness } from "@/lib/agents/rights";
import { hubLine, TIER_LABEL } from "@/lib/agents/rights-words";
import { readAlerts } from "@/lib/agents/setup";
import { PRODUCT_NAME, PRODUCT_VERSION, SOURCE_URL } from "@/lib/product";

type Props = { params: Promise<{ lang: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const lang = await pageLocale(params);
  return { title: tr(lang, { en: "Settings", fr: "Réglages" }) };
}

const RELEASES = "https://github.com/capepebble/fulmar/releases";
const GUIDE = `https://github.com/capepebble/fulmar/blob/v${PRODUCT_VERSION}/deploy/INSTALL.md`;

/** Un lien vers l'extérieur, en ligne de réglage. */
function Out({
  href,
  icon,
  title,
  detail,
}: {
  href: string;
  icon: Parameters<typeof Glyph>[0]["icon"];
  title: string;
  detail: string;
}) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="srow text-fg">
      <Glyph icon={icon} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="srow-t">{title}</span>
        <span className="srow-d">{detail}</span>
      </span>
      <span className="srow-v" aria-hidden="true">
        ↗
      </span>
    </a>
  );
}

/** L'abonnement de ce hub, en tête des réglages : gratuit, Perso ou Pro, et ce qu'il permet. */
async function PlanGroup({ lang }: { lang: Locale }) {
  await connection();
  const ready = await hubReadiness();
  if (!ready) return null;
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  return (
    <Group id="abonnement" label={t("Plan", "Abonnement")}>
      <Row
        icon={BadgeCheck}
        title={`${PRODUCT_NAME} ${TIER_LABEL[ready.tier][lang]}`}
        detail={hubLine(ready)[lang]}
        value={
          ready.tier === "free"
            ? t("Switch to Personal or Pro", "Passer à Perso ou Pro")
            : null
        }
        href="/settings/actions"
      />
    </Group>
  );
}

/** Sous la langue de la console, celle du hub quand elle en diffère. */
async function HubLanguage() {
  await connection();
  const alerts = isHub() ? await readAlerts() : null;
  return alerts ? (
    <LanguageGap hub={alerts.language} phones={alerts.phones} />
  ) : null;
}

/** Réglages › Général : l'apparence, la langue, les raccourcis, et ce qu'est cette version. */
export default async function GeneralSettings({ params }: Props) {
  const lang = await pageLocale(params);
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const keys: [string, string][] = [
    [
      "⌘K",
      t(
        "Search a NAS, a page, an issue",
        "Chercher un NAS, une page, un point",
      ),
    ],
    ["1 … 9", t("Open the NAS of that rank", "Ouvrir le NAS de ce rang")],
    ["0", t("Back to the overview", "Revenir à la vue d'ensemble")],
    ["R", t("Read the fleet again", "Relire le parc")],
    [",", t("Open these settings", "Ouvrir ces réglages")],
  ];
  return (
    <>
      <Suspense fallback={null}>
        <PlanGroup lang={lang} />
      </Suspense>
      <Group id="apparence" label={t("Appearance", "Apparence")}>
        <Row
          icon={SunMoon}
          title={t("Theme", "Thème")}
          detail={t(
            "Light, dark, or like your system",
            "Clair, sombre, ou comme votre système",
          )}
        >
          <ThemeChoice labels />
        </Row>
        <Row
          icon={Globe}
          title={t("Language", "Langue")}
          detail={t(
            "Of this console, on this browser",
            "De cette console, sur ce navigateur",
          )}
        >
          <LanguageChoice labels />
        </Row>
        <Suspense fallback={null}>
          <HubLanguage />
        </Suspense>
      </Group>

      <Group
        id="raccourcis"
        className="max-md:hidden"
        label={t("Keyboard shortcuts", "Raccourcis clavier")}
      >
        <div className="srow">
          <Glyph icon={Keyboard} />
          <dl className="m-0 grid flex-1 grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 py-1">
            {keys.map(([key, what]) => (
              <div key={key} className="contents">
                <dt>
                  <span className="kbd">{key}</span>
                </dt>
                <dd className="m-0 text-small text-fg-2">{what}</dd>
              </div>
            ))}
          </dl>
        </div>
      </Group>

      <Group
        id="a-propos"
        label={t("About", "À propos")}
        note={t(
          "Free software: you may read, change and share its code, under the terms of the AGPL-3.0.",
          "Logiciel libre : vous pouvez lire son code, le modifier et le partager, selon les termes de l'AGPL-3.0.",
        )}
      >
        <Row
          icon={Info}
          title={PRODUCT_NAME}
          detail={t("This hub and its console", "Ce hub et sa console")}
          value={<span className="tabular-nums">{PRODUCT_VERSION}</span>}
        />
        <Out
          href={RELEASES}
          icon={Sparkles}
          title={t("What's new", "Nouveautés")}
          detail={t(
            "Each version and its notes",
            "Chaque version et ses notes",
          )}
        />
        <Out
          href={GUIDE}
          icon={BookOpen}
          title={t("Installation guide", "Mode d'emploi")}
          detail={t(
            "HTTPS, passkeys, a NAS elsewhere, your AI",
            "HTTPS, clés d'accès, un NAS ailleurs, votre IA",
          )}
        />
        <Out
          href={SOURCE_URL}
          icon={Code2}
          title={t("Source code", "Code source")}
          detail={t("Of this exact version", "De cette version exacte")}
        />
        <Out
          href="https://www.gnu.org/licenses/agpl-3.0.html"
          icon={Scale}
          title={t("Licence", "Licence")}
          detail="GNU AGPL-3.0"
        />
      </Group>
    </>
  );
}
