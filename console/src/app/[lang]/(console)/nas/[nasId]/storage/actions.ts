"use server";

import type { Texts } from "@/i18n";
import {
  eraseFolderResult,
  readFolderScans,
  scanFolders,
  stopFolderScan,
} from "@/lib/agents/setup";
import { requireSession } from "@/lib/auth/guard";
import { type FolderScans, validShareName } from "@/lib/fleet/weights";

// Le poids des dossiers (conception 2026-12-23-pour-la-0.7.0, section 8). Une lecture : une
// session suffit, sans signature. Les identifiants reçus sont revérifiés ici, puis par le hub.

type Answer =
  | { ok: true; scans: FolderScans | null }
  | { ok: false; error: Texts };

const INVALID: Answer = {
  ok: false,
  error: { en: "Invalid request.", fr: "Requête invalide." },
};
const memberId = (id: unknown): id is string =>
  typeof id === "string" && /^[0-9a-f]{8}$/.test(id);

export async function folderScansAction(
  id: string,
): Promise<FolderScans | null> {
  await requireSession();
  return memberId(id) ? readFolderScans(id) : null;
}

async function answer(
  id: string,
  done: { ok: true } | { ok: false; error: Texts },
): Promise<Answer> {
  return done.ok ? { ok: true, scans: await readFolderScans(id) } : done;
}

export async function scanFoldersAction(
  id: string,
  share: string,
  files: boolean,
): Promise<Answer> {
  await requireSession();
  if (!memberId(id) || !validShareName(share)) return INVALID;
  return answer(id, await scanFolders(id, share, files === true));
}

export async function stopFolderScanAction(id: string): Promise<Answer> {
  await requireSession();
  return memberId(id) ? answer(id, await stopFolderScan(id)) : INVALID;
}

export async function eraseFoldersAction(
  id: string,
  share: string,
): Promise<Answer> {
  await requireSession();
  if (!memberId(id) || !validShareName(share)) return INVALID;
  return answer(id, await eraseFolderResult(id, share));
}
