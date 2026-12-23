import type { SshState } from "./types";

// SSH d'un NAS, tel que sa carte le montre (conception 2026-12-22-ouvrir-ssh, section 6).

export type SshView =
  | { kind: "unknown" | "closed" }
  /** Ouvert dans DSM : aucune heure, personne ne le referme à la place de l'administrateur. */
  | { kind: "open" }
  /** Ouvert pour un temps par un ordre signé ; `left` : les minutes qui restent, 0 à l'heure. */
  | { kind: "timed"; left: number }
  /** L'heure est passée depuis plus de dix minutes, et SSH est toujours ouvert. */
  | { kind: "late" };

/** Le même délai que le contrôle « SSH » du hub (`SSH_GRACE_MIN`). */
const GRACE_MIN = 10;

export function sshView(ssh: SshState | null | undefined, now: Date): SshView {
  if (!ssh || ssh.open === null) return { kind: "unknown" };
  if (!ssh.open) return { kind: "closed" };
  if (!ssh.closesAt) return { kind: "open" };
  const left = (Date.parse(ssh.closesAt) - now.getTime()) / 60_000;
  if (left < -GRACE_MIN) return { kind: "late" };
  return { kind: "timed", left: Math.max(0, Math.ceil(left)) };
}
