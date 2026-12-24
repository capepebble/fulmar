import { ChevronRight } from "lucide-react";
import { TAILSCALE_OUTBOUND } from "@/lib/agents/releveur";

// Ce qu'il faut vérifier quand un NAS relié par le releveur ne dépose pas. Né du DS1821+ du
// 2026-12-11 : un NAS d'un autre tailnet, partagé, que Tailscale empêchait d'ouvrir la
// connexion vers le hub ; rien ne l'apprenait à qui regardait la console.

type T = (en: string, fr: string) => string;

export function NoDepositHelp({ t, open = false }: { t: T; open?: boolean }) {
  const steps = [
    t(
      "The NAS is on and connected to the network.",
      "Le NAS est allumé et sur le réseau.",
    ),
    t(
      "In DSM, the “Fulmar” task exists, is enabled and runs as root (Control Panel › Task Scheduler). It has been run once, or the NAS has restarted since.",
      "Dans DSM, la tâche « Fulmar » existe, activée, avec l'utilisateur root (Panneau de configuration › Planificateur de tâches). Elle a été exécutée une fois, ou le NAS a redémarré depuis.",
    ),
    t(
      "The NAS reaches the deposit address given when it was added: the hub's machine accepts connections on that port (firewall, published port).",
      "Le NAS joint l'adresse de dépôt donnée à l'ajout : la machine du hub accepte les connexions sur ce port (pare-feu, port publié).",
    ),
    t(
      "Through Tailscale, the deposit address is the hub's 100.x address, not its .ts.net name: DSM's Tailscale package does not resolve those names. Otherwise, Replace the text with the 100.x address.",
      "Par Tailscale, l'adresse de dépôt est l'adresse en 100.x du hub, pas son nom en .ts.net : le paquet Tailscale de DSM ne résout pas ces noms. Sinon, remplacez le texte avec l'adresse en 100.x.",
    ),
    t(
      "Through Tailscale, the NAS must be allowed to open connections to the tailnet: by default, DSM's Tailscale package lets nothing out. In DSM, Task Scheduler › Create › Triggered Task › User-defined script: name “Tailscale outbound”, user root, event Boot-up, with the command below; OK, then Run it once. The Fulmar task connects within a minute.",
      "Par Tailscale, le NAS doit pouvoir ouvrir des connexions vers le tailnet : par défaut, le paquet Tailscale de DSM ne laisse rien sortir. Dans DSM, Planificateur de tâches › Créer › Tâche déclenchée › Script défini par l'utilisateur : nom « Tailscale sortant », utilisateur root, événement Démarrage, avec la commande ci-dessous ; OK, puis Exécuter une fois. La tâche Fulmar se connecte dans la minute.",
    ),
    t(
      "If the NAS is in another tailnet than the hub (a machine shared with you), Tailscale stops it from opening that connection. Share the hub's machine with the account that owns the NAS too, then, in the access rules of the hub's tailnet, allow autogroup:shared to it on the deposit port only.",
      "Si le NAS est dans un autre tailnet que le hub (une machine qu'on vous partage), Tailscale l'empêche d'ouvrir cette connexion. Partagez aussi la machine du hub avec le compte qui possède le NAS, puis, dans les règles d'accès du tailnet du hub, autorisez autogroup:shared vers elle sur le seul port de dépôt.",
    ),
  ];
  return (
    <details className="group" open={open}>
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 text-body text-accent [&::-webkit-details-marker]:hidden">
        <ChevronRight
          className="size-3.5 transition-transform duration-200 group-open:rotate-90 motion-reduce:transition-none"
          aria-hidden="true"
        />
        {t(
          "Nothing arriving? What to check",
          "Rien n'arrive ? Ce qu'il faut vérifier",
        )}
      </summary>
      <ol className="m-0 mt-2 flex max-w-[68ch] list-decimal flex-col gap-1.5 pl-5 text-body text-fg-2">
        {steps.map((step) => (
          <li key={step}>
            {step.split(/(autogroup:shared)/).map((part, i) =>
              i % 2 ? (
                <code key={part} className="font-mono text-small text-fg">
                  {part}
                </code>
              ) : (
                part
              ),
            )}
          </li>
        ))}
      </ol>
      <pre className="m-0 mt-2 max-w-[68ch] select-all whitespace-pre-wrap [overflow-wrap:anywhere] rounded-[10px] bg-surface-2 p-3 font-mono text-small leading-[1.5]">
        {TAILSCALE_OUTBOUND}
      </pre>
    </details>
  );
}
