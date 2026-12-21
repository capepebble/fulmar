import { Globe, Server } from "lucide-react";
import { type Locale, tr } from "@/i18n";
import type { AccessOk } from "@/lib/agents/access";
import { Card, CardHeader } from "../ui/card";
import { AiTokens } from "./ai-tokens";

// « Accès et journal » d'un NAS relié par le releveur (bloc 1 du 2026-12-08) : une tâche de
// démarrage de DSM, en root, lit le NAS et dépose ses relevés au hub. Ni compte, ni mot de passe :
// ce qui se dit de l'ancien compte de service ne vaut pas ici. L'état de la liaison et les gestes
// qui la coupent sont dans les réglages du NAS (`nas-settings.tsx`).

export function ReleveurLead({ lang }: { lang: Locale }) {
  return (
    <p className="m-0 max-w-[68ch] text-[15px] text-fg-2">
      {tr(lang, {
        en: "Fulmar reads this NAS through “Fulmar”, a boot-up task of its DSM run as root. It reads a closed list of DSM calls, changes nothing, and sends its readings to this hub. No account, no password.",
        fr: "Fulmar lit ce NAS par « Fulmar », une tâche de démarrage de son DSM, lancée en root. Elle lit une liste fermée d'appels de DSM, ne modifie rien, et envoie ses relevés à ce hub. Ni compte, ni mot de passe.",
      })}
    </p>
  );
}

/** Vers où le NAS se connecte : ce hub seul. Ce que le hub lit de son côté est à part. */
export function ReleveurConnections({
  view,
  lang,
}: {
  view: AccessOk;
  lang: Locale;
}) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  return (
    <Card labelledBy="vers-ou">
      <CardHeader
        id="vers-ou"
        title={t("Where it connects", "Vers où il se connecte")}
      />
      <div className="row items-start">
        <Server className="icon mt-0.5 shrink-0 text-fg-3" aria-hidden="true" />
        <div className="flex min-w-0 flex-col">
          <span className="font-medium">
            {t("This hub, and nothing else", "Ce hub, et rien d'autre")}
          </span>
          <span className="meta">
            {t(
              "Its deposit address, over HTTPS, with the certificate pinned in the text. The NAS opens no port and answers no call.",
              "Son adresse de dépôt, en HTTPS, avec le certificat épinglé dans le texte. Le NAS n'ouvre aucun port et ne répond à aucun appel.",
            )}
          </span>
        </div>
      </div>
      {view.outbound.map((o) => (
        <div key={`${o.why}-${o.to}`} className="row items-start">
          <Globe
            className="icon mt-0.5 shrink-0 text-fg-3"
            aria-hidden="true"
          />
          <div className="flex min-w-0 flex-col">
            <span className="break-all font-medium font-mono text-[13px]">
              {o.to}
            </span>
            <span className="meta">
              {t(
                "Read by the hub, not by the NAS: public pages, nothing of this NAS is sent.",
                "Lu par le hub, pas par le NAS : des pages publiques, rien de ce NAS n'y est envoyé.",
              )}
            </span>
          </div>
        </div>
      ))}
    </Card>
  );
}

/** Votre IA et vos outils : le MCP et l'API de ce NAS, relayés par la console sous /api/, à qui
 * présente un jeton créé pour lui (bloc 1 du 2026-12-08). */
export function ReleveurTools({
  nasId,
  host,
  lang,
  demo = false,
}: {
  nasId: string;
  /** NAS fictif : on voit le réglage, aucun jeton ne se crée. */
  demo?: boolean;
  /** L'hôte par lequel on lit cette page (« nas.local:3410 ») ; null : inconnu. */
  host: string | null;
  lang: Locale;
}) {
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const base = `https://${host ?? t("<engine address>", "<adresse du moteur>")}/api/nas/${nasId}`;
  const rows = [
    { label: "MCP", value: `${base}/mcp` },
    { label: "API", value: `${base}/v1/…` },
  ];
  return (
    <Card labelledBy="votre-ia">
      <CardHeader
        id="votre-ia"
        title={t("Your AI and your tools", "Votre IA et vos outils")}
        meta={t("read only, with a token", "en lecture, avec un jeton")}
      />
      {rows.map((r) => (
        <div key={r.label} className="row flex-col items-start gap-1 py-2.5">
          <span className="meta">{r.label}</span>
          <code className="block max-w-full select-all break-all font-mono text-[12.5px]">
            {r.value}
          </code>
        </div>
      ))}
      <AiTokens nasId={nasId} mcpUrl={`${base}/mcp`} demo={demo} />
      <p className="meta m-0 px-[18px] pt-1 pb-4">
        {t(
          "A token reads this NAS (vitals, storage, backups, security, checks), never its accounts, sign-ins or files, and manages nothing; it lasts a year. It is shown once: keep it like a password. Each call goes to this NAS's journal. Your tool must reach the console (your network, your tailnet) and trust its certificate: see the installation guide, “Your AI and your tools”.",
          "Un jeton lit ce NAS (constantes, stockage, sauvegardes, sécurité, contrôles), jamais ses comptes, ses connexions ni ses fichiers, et ne gère rien ; il dure un an. Il ne s'affiche qu'une fois : gardez-le comme un mot de passe. Chaque appel s'inscrit au journal de ce NAS. Votre outil doit joindre la console (votre réseau, votre tailnet) et faire confiance à son certificat : voir le mode d'emploi, « Votre IA et vos outils ».",
        )}
      </p>
    </Card>
  );
}
