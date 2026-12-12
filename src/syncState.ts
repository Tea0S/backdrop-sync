import {
  hashContent,
  hashContentRaw,
  normalizeNewlines,
  splitFrontmatter,
} from "./frontmatter";

/** Bookkeeping / separately merged fields — not user article edits. */
const VOLATILE_FM = new Set([
  "backdrop_synced_at",
  "backdrop_updated_at",
  "discord_sync_enabled",
]);

/**
 * Obsidian rewrites frontmatter shortly after we save. A file whose mtime is
 * still inside this window has not been edited by the user.
 */
export const SYNC_WRITE_SETTLE_MS = 20_000;

/**
 * True when remote is meaningfully newer than our last sync stamp.
 * Uses a small skew so equal write times don't look like a dual-edit.
 */
export function remoteIsNewer(localSynced: string, remoteUpdated: string): boolean {
  if (!remoteUpdated) return false;
  if (!localSynced) return true;
  const a = Date.parse(localSynced);
  const b = Date.parse(remoteUpdated);
  if (Number.isNaN(a) || Number.isNaN(b)) return remoteUpdated > localSynced;
  return b > a + 1500;
}

function normalizeFmValue(value: unknown): unknown {
  if (value === undefined || value === "") return null;
  if (Array.isArray(value)) {
    if (value.length === 0) return null;
    return value.map(normalizeFmValue);
  }
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    let any = false;
    for (const k of Object.keys(o).sort()) {
      const n = normalizeFmValue(o[k]);
      if (n === null) continue;
      out[k] = n;
      any = true;
    }
    return any ? out : null;
  }
  return value;
}

/** Stable snapshot of user-facing note content (body + non-volatile frontmatter). */
export function noteFingerprint(content: string): string {
  const { data, body } = splitFrontmatter(content);
  const norm: Record<string, unknown> = {};
  for (const k of Object.keys(data).sort()) {
    if (VOLATILE_FM.has(k)) continue;
    const n = normalizeFmValue(data[k]);
    if (n === null) continue;
    norm[k] = n;
  }
  const bodyNorm = normalizeNewlines(body)
    .replace(/[ \t]+$/gm, "")
    .replace(/\s+$/, "");
  return `${JSON.stringify(norm)}\n${bodyNorm}`;
}

export function hashNoteForSync(content: string): string {
  return hashContent(noteFingerprint(content));
}

/** Body only, so a frontmatter rewrite can be told apart from an edit. */
export function noteBodyFingerprint(content: string): string {
  const { body } = splitFrontmatter(content);
  return normalizeNewlines(body)
    .replace(/[ \t]+$/gm, "")
    .replace(/\s+$/, "");
}

export function hashNoteBodyForSync(content: string): string {
  return hashContent(noteBodyFingerprint(content));
}

/**
 * True when the file was not saved again after the sync that wrote `localSyncedAt`.
 * The settle window covers Obsidian normalizing YAML a few seconds later.
 */
export function localUnchangedSinceSync(
  mtimeMs: number | undefined,
  localSyncedAt: string,
  settleMs: number = SYNC_WRITE_SETTLE_MS
): boolean {
  if (mtimeMs == null || !Number.isFinite(mtimeMs) || !localSyncedAt) return false;
  const synced = Date.parse(localSyncedAt);
  if (Number.isNaN(synced)) return false;
  return mtimeMs <= synced + settleMs;
}

export function notesSemanticallyEqual(localContent: string, remoteContent: string): boolean {
  return noteFingerprint(localContent) === noteFingerprint(remoteContent);
}

export function noteBodiesEqual(localContent: string, remoteContent: string): boolean {
  return noteBodyFingerprint(localContent) === noteBodyFingerprint(remoteContent);
}

/**
 * True when `stored` is the current note hash or a legacy full-file hash.
 * CRLF vs LF and volatile timestamp fields do not count as local edits.
 */
export function contentMatchesStoredHash(content: string, stored?: string): boolean {
  if (!stored) return false;
  if (stored === hashNoteForSync(content)) return true;
  if (stored === hashContent(content)) return true;
  if (stored === hashContentRaw(content)) return true;
  return false;
}

/** True when the article body still matches the last pull/publish body baseline. */
export function bodyMatchesStoredHash(content: string, storedBodyHash?: string): boolean {
  if (!storedBodyHash) return false;
  return storedBodyHash === hashNoteBodyForSync(content);
}

export type PullDecision =
  | { action: "overwrite" }
  | { action: "skip-unchanged"; rehash: boolean }
  | { action: "skip-dirty" }
  | { action: "conflict" }
  | { action: "stamp" };

/**
 * 3-way pull: last-synced hash is the base. Remote is source of truth when it is newer.
 *
 * - Local == remote (semantic) → stamp / skip-unchanged
 * - Bodies equal (FM-only drift) → same — never a conflict
 * - Local == base (hash/mtime/body baseline), remote differs → overwrite
 * - Local edited, remote unchanged → keep local (skip-dirty)
 * - Local edited, remote newer → overwrite (prefer remote; no conflict UX on pull)
 */
export function decidePullAction(opts: {
  localContent: string;
  storedHash?: string;
  /** Body-only hash from last successful pull/publish (persisted). */
  storedBodyHash?: string;
  localSyncedAt: string;
  remoteUpdatedAt: string;
  remoteContent: string;
  /** Vault file mtime. When set, a stale hash is not a local edit. */
  localMtimeMs?: number;
}): PullDecision {
  const hashClean = contentMatchesStoredHash(opts.localContent, opts.storedHash);
  const bodyClean = bodyMatchesStoredHash(opts.localContent, opts.storedBodyHash);
  const settledClean = localUnchangedSinceSync(opts.localMtimeMs, opts.localSyncedAt);
  const same = notesSemanticallyEqual(opts.localContent, opts.remoteContent);
  const bodiesSame = same || noteBodiesEqual(opts.localContent, opts.remoteContent);
  const remoteChanged = remoteIsNewer(opts.localSyncedAt, opts.remoteUpdatedAt);

  // No real content divergence — never conflict.
  if (same || bodiesSame) {
    if (remoteChanged) return { action: "stamp" };
    const current = hashNoteForSync(opts.localContent);
    return { action: "skip-unchanged", rehash: opts.storedHash !== current };
  }

  // Local looks unchanged since last sync (hash, mtime settle, or body baseline).
  if (hashClean || settledClean || bodyClean) {
    return { action: "overwrite" };
  }

  // Dual-edit or ambiguous: BackDrop (remote) wins when it is newer.
  if (remoteChanged) {
    return { action: "overwrite" };
  }

  // Local edits only — keep vault draft until the user pushes.
  return { action: "skip-dirty" };
}
