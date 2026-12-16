import { SETTINGS_LABEL } from "@/components/shell/nav";
import { SettingsTabs } from "@/components/shell/settings-tabs";
import { pageLocale } from "@/i18n/locales";

// Les réglages de la console (refonte du 2026-12-16) : tout ce qui se règle, à un seul endroit,
// rangé par sujet comme les Réglages d'un Mac. Ce qui règle un NAS vit dans ses propres réglages.

export default async function SettingsLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ lang: string }>;
}) {
  const lang = await pageLocale(params);
  return (
    <div className="mx-auto flex w-full max-w-[760px] flex-col gap-6">
      <header className="flex flex-col gap-4">
        <h1 className="m-0 font-bold text-[28px] leading-[1.15] tracking-[0.004em] max-md:text-[30px]">
          {SETTINGS_LABEL[lang]}
        </h1>
        <SettingsTabs />
      </header>
      {children}
    </div>
  );
}
