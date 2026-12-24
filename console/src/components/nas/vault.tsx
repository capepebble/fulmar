import { type Locale, tr } from "@/i18n";
import { bytes, since } from "@/lib/agents/time";
import type { Check, VaultInfo } from "@/lib/fleet/types";
import { formatPct } from "@/lib/format";
import { ToneBadge } from "../ui/badge";
import { Card, CardHeader } from "../ui/card";

/** Hyper Backup Vault (retour d'essai du 2026-12-21 : « il y a quand même les deux aspects du
 * backup ») : ce que ce NAS reçoit d'autres NAS, ce qui arrive en ce moment, et ce qui ne reçoit
 * plus rien. */
export function VaultCard({
  lang,
  info,
  checks,
  now,
}: {
  lang: Locale;
  info: VaultInfo;
  checks: Check[];
  now: Date;
}) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const check = checks.find((c) => c.id === "backup.vault_received");
  // Nommée par le contrôle : plus rien de neuf, ou une réception qui n'en finit pas.
  const flagged = (name: string) =>
    check?.status === "warning" &&
    check.items.some(
      (i) => i.startsWith(`${name} :`) || i.startsWith(`${name}:`),
    );
  return (
    <Card labelledBy="vault">
      <CardHeader
        id="vault"
        title={t("Received by this NAS", "Reçues par ce NAS")}
        meta="Hyper Backup Vault"
      />
      {info.targets.length ? (
        info.targets.map((v) => (
          <div
            key={`${v.share}-${v.name}`}
            className="row flex-wrap justify-between gap-3"
          >
            <span className="flex min-w-0 grow flex-col gap-0.5">
              <span className="font-medium">{v.name}</span>
              <span className="meta">
                {[
                  v.share,
                  v.usedBytes !== null ? bytes(v.usedBytes, lang) : null,
                  v.encrypted ? t("encrypted", "chiffrée") : null,
                  v.lastBackupAt
                    ? t(
                        `last backup ${since(v.lastBackupAt, now, lang)}`,
                        `dernière sauvegarde ${since(v.lastBackupAt, now, lang)}`,
                      )
                    : null,
                  v.running && v.startedAt
                    ? t(
                        `this one started ${since(v.startedAt, now, lang)}`,
                        `celle-ci commencée ${since(v.startedAt, now, lang)}`,
                      )
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </span>
            {v.running && flagged(v.name) ? (
              <ToneBadge tone="warn">
                {t("Unusually long", "Anormalement longue")}
              </ToneBadge>
            ) : v.running ? (
              <span className="flex items-center gap-2 text-small">
                {v.pct !== null ? (
                  <span className="bar w-24">
                    <span
                      className="bg-[var(--accent)]"
                      style={{ width: `${Math.max(0, Math.min(100, v.pct))}%` }}
                    />
                  </span>
                ) : null}
                <span className="text-[var(--accent-text)]">
                  {v.pct !== null
                    ? formatPct(v.pct, lang, 0)
                    : t("receiving", "en réception")}
                </span>
              </span>
            ) : flagged(v.name) ? (
              <ToneBadge tone="warn">
                {t("Nothing new", "Plus rien de neuf")}
              </ToneBadge>
            ) : (
              <ToneBadge tone="ok">{t("Up to date", "À jour")}</ToneBadge>
            )}
          </div>
        ))
      ) : (
        <p className="m-0 px-[18px] py-4 text-fg-2">
          {t(
            "Installed, this NAS receives no backup.",
            "Installé, ce NAS ne reçoit aucune sauvegarde.",
          )}
        </p>
      )}
    </Card>
  );
}
