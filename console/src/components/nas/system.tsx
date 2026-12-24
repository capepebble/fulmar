import { type Locale, tr } from "@/i18n";
import { bytes } from "@/lib/agents/time";
import type { TodoButton } from "@/lib/fleet/todo";
import type { Nas } from "@/lib/fleet/types";
import { ToneBadge } from "../ui/badge";
import { Card, CardHeader } from "../ui/card";
import { DataTable } from "../ui/table";
import { ContainersCard } from "./containers";

function Facts({ rows }: { rows: [string, React.ReactNode][] }) {
  return (
    <dl className="m-0 grid grid-cols-[minmax(96px,34%)_1fr] md:grid-cols-[200px_1fr] gap-x-6 gap-y-2.5 px-[18px] py-4 text-small">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-fg-3">{k}</dt>
          <dd className="m-0 min-w-0">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Onglet Système : matériel, DSM et ses mises à jour, paquets, onduleur, réseau, heure,
 * conteneurs, tous lus par l'agent. */
export function SystemSection({
  lang,
  nas,
  now,
  restart = null,
}: {
  lang: Locale;
  nas: Nas;
  now: Date;
  /** Redémarrer un conteneur d'ici, ou ce qui manque pour le faire. */
  restart?: TodoButton;
}) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const ram = nas.ramMb ? bytes(nas.ramMb * 1024 * 1024, lang) : "–";
  const upd = nas.dsmUpdate;
  const withAgent = nas.agent.kind !== "unlinked";
  const updateText = !upd ? (
    t("Could not read", "Lecture impossible")
  ) : upd.available || upd.major ? (
    <ToneBadge tone="warn">
      {upd.available
        ? t(`${upd.available} available`, `${upd.available} disponible`)
        : t(
            `${upd.major} available (major version)`,
            `${upd.major} disponible (version majeure)`,
          )}
    </ToneBadge>
  ) : upd.checkOk === false ? (
    t("DSM could not ask Synology", "DSM n'a pas pu interroger Synology")
  ) : (
    t("Up to date", "À jour")
  );
  return (
    <>
      <Card labelledBy="materiel">
        <CardHeader id="materiel" title={t("Hardware", "Matériel")} />
        <Facts
          rows={[
            [t("Model", "Modèle"), nas.model],
            [t("Memory", "Mémoire"), ram],
            ...(nas.agent.kind === "ok"
              ? [
                  [t("Up for", "Allumé depuis"), nas.vitals.uptime] as [
                    string,
                    string,
                  ],
                ]
              : []),
          ]}
        />
      </Card>
      {withAgent ? (
        <Card labelledBy="dsm">
          <CardHeader
            id="dsm"
            title={t("DSM and updates", "DSM et mises à jour")}
          />
          <Facts
            rows={[
              ["Version", upd?.current ?? nas.dsm],
              [t("Update", "Mise à jour"), updateText],
              [
                t("Automatic updates", "Mises à jour automatiques"),
                upd?.auto ?? "–",
              ],
              [t("Time zone", "Fuseau"), nas.timeZone],
              [t("UPS", "Onduleur"), nas.ups],
            ]}
          />
        </Card>
      ) : null}
      {nas.packages ? (
        <Card labelledBy="paquets">
          <CardHeader
            id="paquets"
            title={t("Packages", "Paquets")}
            meta={t(
              `${nas.packages.length} installed · ${nas.packages.filter((p) => p.update).length} to update`,
              `${nas.packages.length} installés · ${nas.packages.filter((p) => p.update).length} à mettre à jour`,
            )}
          />
          <DataTable
            label={t("Packages", "Paquets")}
            columns={[
              { label: t("Package", "Paquet"), kind: "name" },
              { label: "Version" },
              { label: t("State", "État"), kind: "state" },
              { label: t("Update", "Mise à jour") },
            ]}
            rows={nas.packages.map((p) => ({
              key: p.name,
              cells: [
                p.name,
                p.version,
                p.running ? t("Running", "En marche") : t("Stopped", "Arrêté"),
                p.update ? (
                  <ToneBadge key="u" tone={p.security ? "crit" : "warn"}>
                    {p.update}
                    {p.security ? t(" · security", " · sécurité") : ""}
                  </ToneBadge>
                ) : null,
              ],
            }))}
          />
        </Card>
      ) : null}
      {nas.network ? (
        <Card labelledBy="reseau">
          <CardHeader id="reseau" title={t("Network", "Réseau")} />
          <Facts
            rows={[
              [t("Gateway", "Passerelle"), nas.network.gateway ?? "–"],
              ["DNS", nas.network.dns.join(", ") || "–"],
            ]}
          />
          {nas.network.interfaces.length ? (
            <div className="border-border border-t">
              <DataTable
                label={t("Interfaces", "Prises réseau")}
                columns={[
                  { label: "Interface", kind: "name" },
                  { label: t("Address", "Adresse") },
                  { label: t("Link", "Lien"), kind: "state" },
                ]}
                rows={nas.network.interfaces.map((i) => ({
                  key: i.name,
                  cells: [
                    i.name,
                    i.address,
                    i.connected === false
                      ? t("Disconnected", "Déconnectée")
                      : i.speedMbps
                        ? i.speedMbps >= 1000
                          ? `${i.speedMbps / 1000} Gb/s`
                          : `${i.speedMbps} Mb/s`
                        : null,
                  ],
                }))}
              />
            </div>
          ) : null}
        </Card>
      ) : null}
      {nas.containers?.length ? (
        <ContainersCard
          lang={lang}
          nasId={nas.id}
          restart={restart}
          containers={nas.containers}
          checks={nas.checks}
          now={now}
        />
      ) : null}
    </>
  );
}
