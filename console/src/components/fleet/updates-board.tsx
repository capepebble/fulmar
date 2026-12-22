import Link from "next/link";
import { type Locale, tr } from "@/i18n";
import { type ActionsReadiness, nasRights } from "@/lib/agents/actions-ready";
import type { WriteAct } from "@/lib/agents/releveur";
import { TIER_LABEL } from "@/lib/agents/rights-words";
import { OrderButton } from "../nas/order-button";
import { RightsChip } from "../rights/rights-chip";
import { nasHref, nasSettingsHref } from "../shell/nav";
import { ToneBadge } from "../ui/badge";
import { Card, CardHeader } from "../ui/card";

// Page « Mises à jour » : ce que DSM et les paquets ont de plus récent chez Synology, NAS par
// NAS, et où les installer dans DSM ; ou, là où le texte du NAS le permet, « Tout mettre à
// jour » par un ordre signé d'un seul geste (conception 2026-12-11-ecritures-ordre-signe).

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
  allow = {},
  ready = null,
}: {
  lang: Locale;
  fleet: UpdatableNas[];
  /** Les NAS qui n'ont pas été lus : on ne sait rien de leurs mises à jour. */
  unread: { id: string; name: string }[];
  /** Les actions que le texte de chaque NAS relié permet sur ordre signé. */
  allow?: Record<string, WriteAct[]>;
  /** Où en est ce hub pour écrire (Réglages › Actions) ; null : pas de hub. */
  ready?: ActionsReadiness | null;
}) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const waiting = fleet.filter((n) => n.dsm || n.packages.length);
  const names = Object.fromEntries(fleet.map((n) => [n.id, n.name]));
  const can = (act: WriteAct, has: (n: UpdatableNas) => boolean) =>
    waiting
      .filter((n) => has(n) && allow[n.id]?.includes(act))
      .map((n) => n.id);
  const packages = can("packages.update", (n) => n.packages.length > 0);
  const dsm = can("dsm.update", (n) => n.dsm !== null);
  return (
    <div className="flex flex-col gap-4">
      {packages.length || dsm.length ? (
        <Card labelledBy="tout-mettre-a-jour">
          <CardHeader
            id="tout-mettre-a-jour"
            title={t("Update everything", "Tout mettre à jour")}
            meta={t(
              "One signature for several NAS, each one checked by the NAS itself",
              "Une signature pour plusieurs NAS, chacun vérifié par le NAS lui-même",
            )}
          />
          <div className="flex flex-wrap gap-4 px-[18px] py-3">
            {packages.length ? (
              <OrderButton
                act="packages.update"
                nas={packages}
                names={names}
                allowed
                label={{
                  en: `Update packages (${packages.length} NAS)`,
                  fr: `Mettre à jour les paquets (${packages.length} NAS)`,
                }}
              />
            ) : null}
            {dsm.length ? (
              <OrderButton
                act="dsm.update"
                nas={dsm}
                names={names}
                allowed
                label={{
                  en: `Update DSM (${dsm.length} NAS)`,
                  fr: `Mettre à jour DSM (${dsm.length} NAS)`,
                }}
              />
            ) : null}
          </div>
        </Card>
      ) : null}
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
          <p className="m-0 font-semibold text-lead">
            {unread.length
              ? t(
                  "Nothing to install on the NAS read",
                  "Rien à installer sur les NAS lus",
                )
              : t("DSM and packages are up to date", "DSM et paquets à jour")}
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
            meta={
              ready ? (
                <span className="flex flex-wrap items-center gap-2">
                  {nas.model}
                  <RightsChip
                    mode={nasRights(ready, nas.id).mode}
                    lang={lang}
                    href={`${nasSettingsHref(nas.id)}#droits`}
                  />
                </span>
              ) : (
                nas.model
              )
            }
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
          meta={t(
            "In DSM, or by a signed order",
            "Dans DSM, ou par un ordre signé",
          )}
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
        {ready === null ? null : (
          <Link href="/settings/actions" className="row srow-sep">
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="font-medium">
                {ready.tier === "free"
                  ? t(
                      "Free: read only, you update in DSM",
                      "Gratuit : lecture seule, vous mettez à jour dans DSM",
                    )
                  : t(
                      `${TIER_LABEL[ready.tier].en}: from here, on an order you sign`,
                      `${TIER_LABEL[ready.tier].fr} : d'ici, sur un ordre que vous signez`,
                    )}
              </span>
              <span className="meta">
                {ready.tier === "free"
                  ? t(
                      "With Personal or Pro, update from here on an order you sign. Switch to Personal or Pro",
                      "Avec Perso ou Pro, mettez à jour d'ici sur un ordre que vous signez. Passer à Perso ou Pro",
                    )
                  : ready.left === 0
                    ? t(
                        "Ready: the Update button shows on each NAS in read and write",
                        "Prêt : le bouton Mettre à jour s'affiche sur chaque NAS en lecture et écriture",
                      )
                    : t(
                        `${ready.left} ${ready.left === 1 ? "step" : "steps"} left: passkey, NAS allowed`,
                        `Encore ${ready.left} étape${ready.left > 1 ? "s" : ""} : clé d'accès, NAS autorisés`,
                      )}
              </span>
            </span>
            <span className="chev" aria-hidden="true">
              ›
            </span>
          </Link>
        )}
      </Card>
    </div>
  );
}
