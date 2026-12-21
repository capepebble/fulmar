"use client";

import { KeyRound } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import {
  aiTokensAction,
  createAiTokenAction,
  revokeAiTokenAction,
} from "@/app/actions";
import { useGesture } from "@/components/auth/gesture";
import { tr } from "@/i18n";
import { useLocale } from "@/i18n/client";
import type { AiToken } from "@/lib/agents/setup";

/** « Brancher une IA » (retour d'essai du 2026-12-21) : un jeton en lecture pour ce NAS, créé
 * d'un clic et d'un geste, montré une fois avec la commande toute prête pour Claude Code ; la
 * liste des jetons, pour en révoquer un. Plus de commande à taper dans le conteneur. */
export function AiTokens({
  nasId,
  mcpUrl,
  demo,
}: {
  nasId: string;
  mcpUrl: string;
  demo: boolean;
}) {
  const lang = useLocale();
  const t = (en: string, fr: string) => tr(lang, { en, fr });
  const confirm = useGesture();
  const [tokens, setTokens] = useState<AiToken[] | null>(null);
  const [label, setLabel] = useState("Claude");
  const [made, setMade] = useState<{ token: string; label: string } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, start] = useTransition();

  const refresh = () => {
    if (demo) return setTokens([]);
    aiTokensAction(nasId).then(setTokens);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: une lecture à l'ouverture
  useEffect(refresh, [nasId]);

  async function create() {
    setError(null);
    setCopied(false);
    const name = label.trim();
    if (!name)
      return setError(t("Give the token a name.", "Donnez un nom au jeton."));
    const proof = await confirm(
      `ai.token:${nasId}`,
      t(
        `Create a read token for “${name}”: whoever holds it reads this NAS.`,
        `Créer un jeton en lecture pour « ${name} » : qui le tient lit ce NAS.`,
      ),
    );
    if (!proof) return;
    start(async () => {
      const r = await createAiTokenAction(nasId, name, lang, proof);
      if (!r.ok) return setError(r.reason);
      setMade({ token: r.token, label: name });
      refresh();
    });
  }

  function revoke(id: string) {
    setError(null);
    start(async () => {
      const r = await revokeAiTokenAction(nasId, id, lang);
      if (!r.ok) return setError(r.reason ?? null);
      refresh();
    });
  }

  const command = made
    ? `claude mcp add --transport http fulmar-${nasId} ${mcpUrl} --header "Authorization: Bearer ${made.token}"`
    : "";
  const live = (tokens ?? []).filter((x) => !x.revoked);

  return (
    <div className="flex flex-col gap-3 px-[18px] pt-2 pb-4">
      {made ? (
        <div className="flex flex-col gap-2 rounded-[12px] bg-[var(--surface-2)] p-3.5">
          <span className="font-semibold text-[13.5px]">
            {t(
              `Token for “${made.label}”, shown only now`,
              `Jeton pour « ${made.label} », montré seulement maintenant`,
            )}
          </span>
          <span className="meta">
            {t(
              "In a terminal, for Claude Code (or give the address and the token to another MCP tool):",
              "Dans un terminal, pour Claude Code (ou donnez l'adresse et le jeton à un autre outil MCP) :",
            )}
          </span>
          <code className="block max-w-full select-all break-all font-mono text-[12.5px]">
            {command}
          </code>
          <button
            type="button"
            className="btn h-8 self-start px-3.5 text-[13px]"
            onClick={() => {
              navigator.clipboard.writeText(command).then(
                () => setCopied(true),
                () => setCopied(false),
              );
            }}
          >
            {copied
              ? t("Copied", "Copiée")
              : t("Copy the command", "Copier la commande")}
          </button>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <input
          className="field h-8 w-44 px-2.5 text-[13.5px]"
          value={label}
          maxLength={64}
          aria-label={t("Token name", "Nom du jeton")}
          onChange={(e) => setLabel(e.target.value)}
        />
        <button
          type="button"
          className="btn btn-primary h-8 px-3.5 text-[13px]"
          disabled={demo || busy}
          onClick={create}
        >
          <KeyRound className="icon size-4" aria-hidden="true" />
          {t("Create a read token", "Créer un jeton en lecture")}
        </button>
      </div>
      {error ? (
        <span role="alert" className="text-[13px] text-crit-text">
          {error}
        </span>
      ) : null}
      {live.length ? (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {live.map((x) => (
            <li
              key={x.id}
              className="flex flex-wrap items-center justify-between gap-2"
            >
              <span className="flex min-w-0 flex-col">
                <span className="font-medium text-[13.5px]">{x.label}</span>
                <span className="meta">
                  {x.last_used_at
                    ? t(
                        `last used ${x.last_used_at.slice(0, 10)}`,
                        `dernier usage le ${x.last_used_at.slice(0, 10)}`,
                      )
                    : t("never used", "jamais utilisé")}
                  {" · "}
                  {t(
                    `expires ${x.expires_at.slice(0, 10)}`,
                    `expire le ${x.expires_at.slice(0, 10)}`,
                  )}
                </span>
              </span>
              <button
                type="button"
                className="btn h-7 px-3 text-[12.5px]"
                disabled={busy}
                onClick={() => revoke(x.id)}
              >
                {t("Revoke", "Révoquer")}
              </button>
            </li>
          ))}
        </ul>
      ) : tokens ? (
        <span className="meta">
          {t("No token for this NAS yet.", "Aucun jeton pour ce NAS.")}
        </span>
      ) : null}
    </div>
  );
}
