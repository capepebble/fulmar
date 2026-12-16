// La licence des actions du hub (conception 2026-12-12-actions-payantes, section 8) : voir est
// gratuit, agir est payant. Lue telle que le hub la rend, sans rien garder d'étrange.

export interface LicenceState {
  active: boolean;
  label: string | null;
  plan: "perso" | "pro" | null;
  nasLimit: number | null;
  granted: string[];
  waiting: string[];
  until: string | null;
  valid: boolean;
  program: { version: string; r: string } | null;
  error: string | null;
  /** La version de ce hub, la dernière publiée (dite par le relais avec le jeton du jour), et
   * s'il y a plus récent. */
  version: string | null;
  latest: string | null;
  newer: boolean;
}

const MEMBER = /^[0-9a-f]{8}$/;

function members(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((m): m is string => typeof m === "string" && MEMBER.test(m))
    : [];
}

function text(value: unknown, max = 80): string | null {
  return typeof value === "string" && value.length <= max ? value : null;
}

export function licenceState(body: unknown): LicenceState | null {
  if (typeof body !== "object" || body === null) return null;
  const b = body as Record<string, unknown>;
  const program =
    typeof b.program === "object" && b.program !== null
      ? (b.program as Record<string, unknown>)
      : null;
  return {
    active: b.active === true,
    label: text(b.label, 60),
    plan: b.plan === "perso" || b.plan === "pro" ? b.plan : null,
    nasLimit: Number.isInteger(b.nas_limit) ? (b.nas_limit as number) : null,
    granted: members(b.granted),
    waiting: members(b.waiting),
    until: text(b.until, 40),
    valid: b.valid === true,
    program:
      program &&
      typeof program.version === "string" &&
      /^[0-9]+\.[0-9]+\.[0-9]+$/.test(program.version) &&
      typeof program.r === "string" &&
      /^[0-9a-f]{64}$/.test(program.r)
        ? { version: program.version, r: program.r }
        : null,
    error:
      typeof b.error === "string" && /^[a-z_]{1,40}$/.test(b.error)
        ? b.error
        : null,
    version: semver(b.version),
    latest: semver(b.latest),
    newer: b.newer === true && semver(b.latest) !== null,
  };
}

function semver(value: unknown): string | null {
  return typeof value === "string" && /^[0-9]+\.[0-9]+\.[0-9]+$/.test(value)
    ? value
    : null;
}
