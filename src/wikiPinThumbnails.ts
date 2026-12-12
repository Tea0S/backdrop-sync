import { App, TFile, TFolder, normalizePath } from "obsidian";
import type { BackdropClient } from "./api";
import { MEDIA_SCHEME, mapPackFolder } from "./mapPackTypes";
import { readMapPack } from "./mapPackVault";
import { buildNoteFile, splitFrontmatter, worldWikiRoot } from "./frontmatter";

/**
 * Resolve media://asset_… to a vault-relative path under `{world}/map/media/`.
 */
export function mediaRefToVaultPath(
  app: App,
  vaultRoot: string,
  worldSlug: string,
  raw: string | null | undefined
): string | null {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) return s;
  if (!s.startsWith(MEDIA_SCHEME)) return s.startsWith(vaultRoot) ? s : null;

  const id = s.slice(MEDIA_SCHEME.length).replace(/[^a-zA-Z0-9_-]/g, "");
  if (!id) return null;
  const folder = mapPackFolder(vaultRoot, worldSlug);
  const mediaFolder = app.vault.getAbstractFileByPath(`${folder}/media`);
  if (mediaFolder instanceof TFolder) {
    const match = mediaFolder.children.find(
      (c) => c instanceof TFile && c.name.startsWith(id)
    );
    if (match instanceof TFile) return match.path;
  }
  for (const ext of ["png", "jpg", "jpeg", "webp", "gif", "svg", "bin"]) {
    const path = normalizePath(`${folder}/media/${id}.${ext}`);
    if (app.vault.getAbstractFileByPath(path) instanceof TFile) return path;
  }
  return null;
}

function listWikiMarkdownFiles(app: App, folderPath: string, out: TFile[] = []): TFile[] {
  const abs = app.vault.getAbstractFileByPath(normalizePath(folderPath));
  if (!(abs instanceof TFolder)) return out;
  for (const child of abs.children) {
    if (child instanceof TFolder) listWikiMarkdownFiles(app, child.path, out);
    else if (child instanceof TFile && child.extension === "md") out.push(child);
  }
  return out;
}

/**
 * Look up the original HTTPS URL for a vault map-media path via media/index.json.
 */
export async function lookupMapMediaOriginalUrl(
  app: App,
  vaultRoot: string,
  worldSlug: string,
  vaultPath: string
): Promise<string | null> {
  const norm = normalizePath(String(vaultPath || "").replace(/^\/+/, ""));
  const base = norm.split("/").pop() || "";
  const idMatch = base.match(/^(asset_[a-zA-Z0-9_-]+)/);
  if (!idMatch) return null;
  const indexPath = normalizePath(`${mapPackFolder(vaultRoot, worldSlug)}/media/index.json`);
  const indexFile = app.vault.getAbstractFileByPath(indexPath);
  if (!(indexFile instanceof TFile)) return null;
  try {
    const parsed = JSON.parse(await app.vault.read(indexFile)) as Record<
      string,
      { original_url?: string }
    >;
    const entry = parsed[idMatch[1]];
    const url = entry?.original_url != null ? String(entry.original_url).trim() : "";
    return /^https:\/\//i.test(url) ? url : null;
  } catch {
    return null;
  }
}

/**
 * Resolve note `thumbnail_url` to an HTTPS URL for API publish (pin hover / wiki cover).
 * Vault map-media paths reuse index original_url when possible; otherwise upload.
 */
export async function resolveThumbnailUrlForPublish(
  app: App,
  client: BackdropClient,
  vaultRoot: string,
  worldSlug: string,
  raw: string | null | undefined
): Promise<string | null> {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (/^https:\/\//i.test(s)) return s.slice(0, 2048);
  if (/^http:\/\//i.test(s)) return null;

  const fromIndex = await lookupMapMediaOriginalUrl(app, vaultRoot, worldSlug, s);
  if (fromIndex) return fromIndex;

  const file = app.vault.getAbstractFileByPath(normalizePath(s.replace(/^\/+/, "")));
  if (!(file instanceof TFile)) return null;
  const data = await app.vault.readBinary(file);
  const ext = file.extension.toLowerCase();
  const mime =
    ext === "png"
      ? "image/png"
      : ext === "jpg" || ext === "jpeg"
        ? "image/jpeg"
        : ext === "gif"
          ? "image/gif"
          : ext === "webp"
            ? "image/webp"
            : "application/octet-stream";
  try {
    const publicUrl = await client.uploadAsset(worldSlug, file.name, mime, data);
    return publicUrl && /^https:\/\//i.test(publicUrl) ? String(publicUrl).slice(0, 2048) : null;
  } catch {
    return null;
  }
}

/**
 * Copy map-pack pin hover images onto matching wiki notes as `thumbnail_url`
 * (site: pin hover is the cover for source=pin articles).
 */
export async function applyMapPinThumbnailsToWikiNotes(
  app: App,
  vaultRoot: string,
  worldSlug: string
): Promise<number> {
  const pack = await readMapPack(app, vaultRoot, worldSlug);
  if (!pack) return 0;

  const byTitle = new Map<string, string>();
  for (const pin of pack.pins || []) {
    const title = String(pin.name || "").trim().toLowerCase();
    const hover = String(pin.hover_thumbnail_url || "").trim();
    if (!title || !hover) continue;
    const resolved = mediaRefToVaultPath(app, vaultRoot, worldSlug, hover);
    if (resolved) byTitle.set(title, resolved);
  }
  if (!byTitle.size) return 0;

  const wikiRoot = worldWikiRoot(vaultRoot, worldSlug);
  const files = listWikiMarkdownFiles(app, wikiRoot);
  let updated = 0;

  for (const file of files) {
    const text = await app.vault.read(file);
    const { body, data } = splitFrontmatter(text);
    if (String(data.backdrop_type || "") !== "wiki") continue;
    if (String(data.backdrop_world || "") !== worldSlug) continue;

    const title = String(data.title || file.basename || "")
      .trim()
      .toLowerCase();
    const thumb = byTitle.get(title);
    if (!thumb) continue;

    const current = String(data.thumbnail_url || "").trim();
    const isPin = String(data.backdrop_source || "") === "pin";
    // Pin covers always follow the map hover image; other articles only fill when empty.
    if (!isPin && current) continue;
    if (current === thumb) continue;

    const nextFm = { ...data, thumbnail_url: thumb };
    const next = buildNoteFile(nextFm, body);
    if (next !== text) {
      await app.vault.modify(file, next);
      updated += 1;
    }
  }
  return updated;
}
