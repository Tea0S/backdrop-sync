import { App, TFile, TFolder, normalizePath } from "obsidian";
import JSZip from "jszip";
import {
  MAP_PACK_FORMAT,
  MEDIA_SCHEME,
  isMapPackJson,
  mapPackFolder,
  mapPackJsonPath,
  type MapPackJson,
} from "./mapPackTypes";

export async function ensureFolder(app: App, folderPath: string): Promise<void> {
  const parts = normalizePath(folderPath).split("/").filter(Boolean);
  let cur = "";
  for (const part of parts) {
    cur = cur ? `${cur}/${part}` : part;
    const existing = app.vault.getAbstractFileByPath(cur);
    if (!existing) {
      await app.vault.createFolder(cur);
    }
  }
}

/**
 * Extract a map-pack ZIP into `{vaultRoot}/{worldSlug}/map/`.
 */
export async function writeMapPackFromZip(
  app: App,
  vaultRoot: string,
  worldSlug: string,
  zipBuffer: ArrayBuffer
): Promise<{ packPath: string; mediaCount: number }> {
  const zip = await JSZip.loadAsync(zipBuffer);
  const packEntry = zip.file("pack.json");
  if (!packEntry) {
    throw new Error("ZIP is missing pack.json");
  }
  const packText = await packEntry.async("string");
  let pack: unknown;
  try {
    pack = JSON.parse(packText);
  } catch {
    throw new Error("pack.json is not valid JSON");
  }
  if (!isMapPackJson(pack)) {
    throw new Error(`Expected format ${MAP_PACK_FORMAT}`);
  }

  const folder = mapPackFolder(vaultRoot, worldSlug);
  await ensureFolder(app, `${folder}/media`);

  const packPath = mapPackJsonPath(vaultRoot, worldSlug);
  const existingPack = app.vault.getAbstractFileByPath(packPath);
  if (existingPack instanceof TFile) {
    await app.vault.modify(existingPack, JSON.stringify(pack, null, 2));
  } else {
    await app.vault.create(packPath, JSON.stringify(pack, null, 2));
  }

  let mediaCount = 0;
  const mediaFiles = Object.keys(zip.files).filter(
    (n) => n.startsWith("media/") && !n.endsWith("/") && n !== "media/index.json"
  );
  for (const name of mediaFiles) {
    const file = zip.file(name);
    if (!file) continue;
    const data = await file.async("uint8array");
    const base = name.split("/").pop() || name;
    const dest = normalizePath(`${folder}/media/${base}`);
    const existing = app.vault.getAbstractFileByPath(dest);
    const ab = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
    if (existing instanceof TFile) {
      await app.vault.modifyBinary(existing, ab);
    } else {
      await app.vault.createBinary(dest, ab);
    }
    mediaCount += 1;
  }

  const indexEntry = zip.file("media/index.json");
  if (indexEntry) {
    const indexText = await indexEntry.async("string");
    const dest = normalizePath(`${folder}/media/index.json`);
    const existing = app.vault.getAbstractFileByPath(dest);
    if (existing instanceof TFile) {
      await app.vault.modify(existing, indexText);
    } else {
      await app.vault.create(dest, indexText);
    }
  }

  return { packPath, mediaCount };
}

export async function readMapPack(
  app: App,
  vaultRoot: string,
  worldSlug: string
): Promise<MapPackJson | null> {
  const path = mapPackJsonPath(vaultRoot, worldSlug);
  const file = app.vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) return null;
  try {
    const text = await app.vault.read(file);
    const parsed = JSON.parse(text) as unknown;
    return isMapPackJson(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Resolve media://asset_… or vault-relative paths to a blob URL / resource path for Leaflet.
 */
export async function resolveMediaUrl(
  app: App,
  vaultRoot: string,
  worldSlug: string,
  raw: string | null | undefined
): Promise<string | null> {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) return s;
  if (s.startsWith(MEDIA_SCHEME)) {
    const id = s.slice(MEDIA_SCHEME.length).replace(/[^a-zA-Z0-9_-]/g, "");
    if (!id) return null;
    const folder = mapPackFolder(vaultRoot, worldSlug);
    const mediaFolder = app.vault.getAbstractFileByPath(`${folder}/media`);
    if (mediaFolder instanceof TFolder) {
      const match = mediaFolder.children.find(
        (c) => c instanceof TFile && c.name.startsWith(id)
      );
      if (match instanceof TFile) {
        return app.vault.getResourcePath(match);
      }
    }
    // Fallback: try common extensions
    for (const ext of ["png", "jpg", "jpeg", "webp", "gif", "svg", "bin"]) {
      const path = normalizePath(`${folder}/media/${id}.${ext}`);
      const tfile = app.vault.getAbstractFileByPath(path);
      if (tfile instanceof TFile) return app.vault.getResourcePath(tfile);
    }
    return null;
  }
  return s;
}

