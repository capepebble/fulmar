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
