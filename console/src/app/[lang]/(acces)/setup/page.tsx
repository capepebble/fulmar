import { redirect } from "next/navigation";

// L'installation reliait l'agent à DSM par le mot de passe d'un compte. Depuis le bloc 1 du
// 2026-12-08, il n'y a plus rien à relier : chaque NAS s'ajoute depuis le parc, par le texte à
// coller dans son DSM. L'ancienne adresse mène au parc.
export default function Setup() {
  redirect("/");
}
