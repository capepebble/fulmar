import Link from "next/link";
import { type Locale, tr } from "@/i18n";
import { nasHref } from "../shell/nav";
import { ToneBadge } from "../ui/badge";
import { Card, CardHeader } from "../ui/card";

// Page « Mises à jour » : ce que DSM et les paquets ont de plus récent chez Synology, NAS par
// NAS. Fulmar n'installe plus rien (bloc 1 du 2026-12-08) : il dit ce qui attend, et où
// l'installer dans DSM.

export interface UpdatableNas {
  id: string;
  name: string;
  model: string;
  dsm: { current: string; available: string } | null;
  packages: {
    id: string;
    name: string;
    version: string;
    update: string;
    security: boolean;
  }[];
}

export function UpdatesBoard({
  lang,
  fleet,
  unread,
}: {
  lang: Locale;
  fleet: UpdatableNas[];
  /** Les NAS qui n'ont pas été lus : on ne sait rien de leurs mises à jour. */
  unread: { id: string; name: string }[];
}) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const waiting = fleet.filter((n) => n.dsm || n.packages.length);
  return (
    <div className="flex flex-col gap-4">
      {unread.length ? (
        <Card labelledBy="non-lus">
          <CardHeader
            id="non-lus"
            title={t("Not read", "Non lus")}
            meta={t(
              "their updates show at their next reading",
              "leurs mises à jour se diront à leur prochain relevé",
            )}
          />
          {unread.map((n) => (
            <Link key={n.id} href={nasHref(n.id)} className="row">
              <span className="flex-1">{n.name}</span>
              <span className="chev" aria-hidden="true">
                ›
              </span>
            </Link>
          ))}
        </Card>
      ) : null}
      {waiting.length === 0 && fleet.length > 0 ? (
        <Card className="px-6 py-10 text-center">
          <p className="m-0 font-semibold text-[17px]">
            {unread.length
              ? t(
                  "Nothing to install on the NAS read",
                  "Rien à installer sur les NAS lus",
                )
              : t("Everything is up to date", "Tout est à jour")}
          </p>
          <p className="meta m-0 mt-1">
            {t(
              "DSM and every package match Synology's catalog.",
              "DSM et chaque paquet sont à la version du catalogue de Synology.",
            )}
          </p>
        </Card>
      ) : null}
      {waiting.map((nas) => (
        <Card key={nas.id} labelledBy={`maj-${nas.id}`}>
          <CardHeader
            id={`maj-${nas.id}`}
            title={
              <Link href={nasHref(nas.id)} className="text-fg">
                {nas.name}
              </Link>
            }
            meta={nas.model}
          />
          {nas.dsm ? (
            <div className="row justify-between gap-3 py-2.5">
              <span className="font-medium">DSM</span>
              <span className="meta tabular-nums">
                {nas.dsm.current} → {nas.dsm.available}
              </span>
            </div>
          ) : null}
          {nas.packages.map((p) => (
            <div key={p.id} className="row justify-between gap-3 py-2.5">
              <span className="flex min-w-0 items-center gap-2">
                <span className="truncate">{p.name}</span>
                {p.security ? (
                  <ToneBadge tone="warn">{t("security", "sécurité")}</ToneBadge>
                ) : null}
              </span>
              <span className="meta shrink-0 tabular-nums">
                {p.version} → {p.update}
              </span>
            </div>
          ))}
        </Card>
      ))}
      <Card labelledBy="ou-installer">
        <CardHeader
          id="ou-installer"
          title={t("Where to install them", "Où les installer")}
          meta={t("Fulmar installs nothing", "Fulmar n'installe rien")}
        />
        <p className="m-0 px-[18px] pt-3 text-fg-2">
          {t(
            "DSM: Control Panel › Update & Restore. It restarts the NAS.",
            "DSM : Panneau de configuration › Mise à jour et restauration. Le NAS redémarre.",
          )}
        </p>
        <p className="m-0 px-[18px] pt-2 pb-4 text-fg-2">
          {t(
            "Packages: Package Center › Installed, then Update. A package stops while it updates.",
            "Paquets : Centre de paquets › Installés, puis Mettre à jour. Un paquet s'arrête le temps de sa mise à jour.",
          )}
        </p>
      </Card>
    </div>
  );
}
