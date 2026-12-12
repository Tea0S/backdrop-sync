import { App, Notice, normalizePath, TFile } from "obsidian";
import type { BackdropClient } from "./api";
import { mapPackFolder } from "./mapPackTypes";
import { writeMapPackFromZip } from "./mapPackVault";
import { applyMapPinThumbnailsToWikiNotes } from "./wikiPinThumbnails";

/**
 * Download a world's map pack into the vault file tree.
 * Used by Pull (syncMap) and the Open/Refresh map commands.
 */
export async function downloadMapPackToVault(
  app: App,
  client: BackdropClient,
  vaultRoot: string,
  worldSlug: string,
  opts: { quiet?: boolean } = {}
): Promise<{ packPath: string; mediaCount: number }> {
  if (!opts.quiet) {
    new Notice(`BackDrop: fetching map for ${worldSlug}…`);
  }
  const buf = await client.downloadMapPack(worldSlug);
  const result = await writeMapPackFromZip(app, vaultRoot, worldSlug, buf);
  await ensureMapGuideNote(app, vaultRoot, worldSlug);
  try {
    await applyMapPinThumbnailsToWikiNotes(app, vaultRoot, worldSlug);
  } catch {
    /* wiki notes optional */
  }
  if (!opts.quiet) {
    new Notice(
      `BackDrop: map saved (${result.mediaCount} image${result.mediaCount === 1 ? "" : "s"}) → ${result.packPath}`
    );
  }
  return result;
}

/** Guide note in the file tree — opening it launches the full-screen map view. */
export async function ensureMapGuideNote(
  app: App,
  vaultRoot: string,
  worldSlug: string
): Promise<void> {
  const folder = mapPackFolder(vaultRoot, worldSlug);
  const notePath = normalizePath(`${folder}/Map.md`);
  const body = [
    `---`,
    `backdrop_type: map`,
    `backdrop_world: ${worldSlug}`,
    `---`,
    ``,
    `# Map`,
    ``,
    `Offline copy of **${worldSlug}**. Opening this note opens the full-screen map.`,
    ``,
    `- Ribbon **map** icon or command **BackDrop: Open map**`,
    `- Refresh with **BackDrop: Refresh map from BackDrop**, or Pull with **Map** enabled`,
    ``,
  ].join("\n");

  const existing = app.vault.getAbstractFileByPath(notePath);
  if (existing instanceof TFile) {
    const cur = await app.vault.read(existing);
    if (cur.includes("backdrop_type: map") && cur.includes(`backdrop_world: ${worldSlug}`)) {
      return;
    }
    await app.vault.modify(existing, body);
    return;
  }
  const parent = notePath.includes("/") ? notePath.slice(0, notePath.lastIndexOf("/")) : "";
  if (parent && !app.vault.getAbstractFileByPath(parent)) {
    const parts = parent.split("/").filter(Boolean);
    let cur = "";
    for (const part of parts) {
      cur = cur ? `${cur}/${part}` : part;
      if (!app.vault.getAbstractFileByPath(cur)) await app.vault.createFolder(cur);
    }
  }
  await app.vault.create(notePath, body);
}
