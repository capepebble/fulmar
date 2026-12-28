import type { Texts } from "@/i18n";

// Les refus de l'API du parc du hub, dans la langue de la page : l'agent écrit son `detail` en
// anglais, la console traduit par le code (moteur en anglais, section 3). Les refus de DSM à
// la connexion et de l'enrôlement sont partis avec lui (bloc 1 du 2026-12-08).

export interface SetupReply {
  status: number;
  code?: unknown;
  detail?: unknown;
}

/** Le refus d'un appel au hub, en anglais et en français. */
export function setupProblem(reply: SetupReply): Texts {
  switch (reply.code) {
    case "rate_limited":
      return {
        en: "Too many attempts: wait five minutes before trying again.",
        fr: "Trop d'essais : attendez cinq minutes avant de recommencer.",
      };
    case "forbidden":
      return {
        en: "This token may not manage the hub's fleet.",
        fr: "Ce jeton n'a pas le droit de gérer le parc du hub.",
      };
    case "fleet_full":
      return {
        en: "This hub follows as many NAS as it may (NAS_AGENT_FLEET_MAX).",
        fr: "Ce hub suit déjà autant de NAS qu'il le peut (NAS_AGENT_FLEET_MAX).",
      };
    case "not_found":
      return {
        en: "This hub does not follow this NAS.",
        fr: "Ce hub ne suit pas ce NAS.",
      };
    case "no_nas":
      return {
        en: "Link a first NAS: the phone will follow.",
        fr: "Reliez d'abord un NAS : le téléphone suivra.",
      };
    case "not_configured":
      return {
        en: "No phone could reach this hub: give it a relay ([relay] url) or an https address phones can open.",
        fr: "Aucun téléphone ne pourrait joindre ce hub : donnez-lui un relais ([relay] url), ou une adresse https qu'un téléphone peut ouvrir.",
      };
    case "set_in_file":
      return {
        en: "This channel is written in the hub's config.toml: change it there.",
        fr: "Ce canal est écrit dans le config.toml du hub : changez-le là-bas.",
      };
    case "nothing_to_pause":
      return {
        en: "Nothing to postpone: this check is no longer failed or to watch.",
        fr: "Rien à mettre en pause : ce contrôle n'est plus en échec ni à surveiller.",
      };
    // La licence des actions (conception 2026-12-12-actions-payantes).
    case "licence_required":
    case "plan_required":
      return {
        en: "Actions come with Personal or Pro. Reading stays free, forever.",
        fr: "Les actions viennent avec Perso ou Pro. La lecture reste gratuite, pour toujours.",
      };
    case "licence_full":
      return {
        en: "Your plan has no free place for one more NAS with actions. A NAS you remove frees its place after fourteen days.",
        fr: "Votre abonnement n'a plus de place pour un NAS de plus avec actions. Un NAS retiré libère sa place au bout de quatorze jours.",
      };
    case "licence_unavailable":
      return {
        en: "The actions program is not available yet: try again in a moment.",
        fr: "Le programme des actions n'est pas encore disponible : réessayez dans un instant.",
      };
    case "program_too_old":
      return {
        en: "This hub's actions program does not know one of these actions yet: the hub could not fetch the newer one from Cape Pebble. Check its Internet connection and try again, or switch off the latest action to go on without it.",
        fr: "Le programme des actions de ce hub ne connaît pas encore une de ces actions : le hub n'a pas pu prendre le nouveau chez Cape Pebble. Vérifiez sa connexion à Internet et réessayez, ou éteignez l'action la plus récente pour continuer sans.",
      };
    case "bad_code":
      return {
        en: "Wrong or expired code: ask for a new one.",
        fr: "Code faux ou expiré : demandez-en un nouveau.",
      };
    case "no_claim":
      return {
        en: "Ask for a code first.",
        fr: "Demandez d'abord un code.",
      };
    case "bad_email":
      return {
        en: "This is not an email address.",
        fr: "Ce n'est pas une adresse électronique.",
      };
    case "too_many_keys":
      return {
        en: "Five hubs at most per account: remove the licence from another hub first.",
        fr: "Cinq hubs au plus par compte : retirez d'abord la licence d'un autre hub.",
      };
    case "unavailable":
    case "mail_unavailable":
    case "bad_response":
    case "program_refused":
      return {
        en: "Cape Pebble's licence service cannot be reached or answered badly: try again later. Reading is not affected.",
        fr: "Le service des licences de Cape Pebble est injoignable ou a mal répondu : réessayez plus tard. La lecture n'en souffre pas.",
      };
    case "deposit_certificate_missing":
      return {
        en: "The deposit address has no certificate yet: is the console running?",
        fr: "L'adresse de dépôt n'a pas encore de certificat : la console est-elle démarrée ?",
      };
  }
  if (reply.status === 422)
    return {
      en: "The name or the deposit address is not valid.",
      fr: "Le nom ou l'adresse de dépôt n'est pas valide.",
    };
  return {
    en:
      typeof reply.detail === "string"
        ? reply.detail
        : `The agent refused this request (${reply.status}).`,
    fr: `L'agent a refusé cette demande (${reply.status}).`,
  };
}
