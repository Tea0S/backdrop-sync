import { App, Modal, Notice, Setting, TFile, TFolder } from "obsidian";
import type BackdropPlugin from "../main";
import { noticeError } from "./api";
import { parseWorldSlugs } from "./frontmatter";
import { downloadMapPackToVault } from "./mapDownload";
import { mapPackJsonPath } from "./mapPackTypes";
import { readMapPack } from "./mapPackVault";
import { openBackdropMapView } from "./mapView";
import { listSyncedWorlds, pickDefaultSyncedWorld, syncedWorldLabel } from "./syncSelection";

/** Worlds the user already syncs, plus any with a local map folder. */
export function listMapWorldOptions(plugin: BackdropPlugin): Array<{ slug: string; label: string }> {
  const seen = new Set<string>();
  const out: Array<{ slug: string; label: string }> = [];

  for (const w of listSyncedWorlds(plugin.settings)) {
    if (seen.has(w.slug)) continue;
    seen.add(w.slug);
    out.push({ slug: w.slug, label: syncedWorldLabel(w.slug, w.name) });
  }
  for (const slug of parseWorldSlugs(plugin.settings.worldSlugs)) {
    if (seen.has(slug)) continue;
    seen.add(slug);
    out.push({ slug, label: slug });
  }

  const root = plugin.settings.vaultRoot.replace(/\/+$/, "");
  const folder = plugin.app.vault.getAbstractFileByPath(root);
  if (folder instanceof TFolder) {
    for (const child of folder.children) {
      if (!(child instanceof TFolder)) continue;
      const slug = child.name;
      if (!slug || seen.has(slug)) continue;
      const pack = plugin.app.vault.getAbstractFileByPath(mapPackJsonPath(plugin.settings.vaultRoot, slug));
      if (pack instanceof TFile) {
        seen.add(slug);
        out.push({ slug, label: slug });
      }
    }
  }

  return out;
}

/** Prefer last world / single synced world so we can skip the picker. */
export function resolveMapWorldSlug(plugin: BackdropPlugin): string {
  const options = listMapWorldOptions(plugin);
  if (options.length === 1) return options[0].slug;
  const last = String(plugin.settings.lastWorldSlug || "").trim();
  if (last && options.some((o) => o.slug === last)) return last;
  const synced = listSyncedWorlds(plugin.settings);
  return pickDefaultSyncedWorld(synced, plugin.settings, last) || options[0]?.slug || "";
}

export async function hasLocalMapPack(plugin: BackdropPlugin, worldSlug: string): Promise<boolean> {
  const pack = await readMapPack(plugin.app, plugin.settings.vaultRoot, worldSlug);
  return Boolean(pack);
}

/**
 * Download (or refresh) the offline map for a world, then remember last world.
 */
export async function downloadMapForWorld(
  plugin: BackdropPlugin,
  worldSlug: string
): Promise<{ packPath: string; mediaCount: number }> {
  const result = await downloadMapPackToVault(
    plugin.app,
    plugin.client,
    plugin.settings.vaultRoot,
    worldSlug
  );
  plugin.settings.lastWorldSlug = worldSlug;
  await plugin.saveSettings();
  return result;
}

/** Pick a world when more than one is available. */
export function pickMapWorldModal(
  app: App,
  plugin: BackdropPlugin,
  title: string,
  hint: string
): Promise<string | null> {
  const options = listMapWorldOptions(plugin);
  const current = resolveMapWorldSlug(plugin);

  return new Promise((resolve) => {
    const modal = new Modal(app);
    modal.titleEl.setText(title);
    modal.contentEl.createEl("p", {
      text: hint,
      cls: "bd-map-modal-hint",
    });

    let value = current || options[0]?.slug || "";

    if (options.length) {
      new Setting(modal.contentEl).setName("World").addDropdown((d) => {
        for (const o of options) d.addOption(o.slug, o.label);
        if (value) d.setValue(value);
        d.onChange((v) => {
          value = v;
        });
      });
    } else {
      new Setting(modal.contentEl)
        .setName("World slug")
        .setDesc("No synced worlds yet — type the slug from your BackDrop URL.")
        .addText((t) => {
          t.setPlaceholder("my-world");
          t.setValue(value);
          t.onChange((v) => {
            value = v.trim();
          });
        });
    }

    new Setting(modal.contentEl)
      .addButton((b) =>
        b.setButtonText("Cancel").onClick(() => {
          modal.close();
          resolve(null);
        })
      )
      .addButton((b) =>
        b
          .setButtonText("Continue")
          .setCta()
          .onClick(() => {
            modal.close();
            resolve(value || null);
          })
      );
    modal.open();
  });
}

/**
 * Primary UX: open the map. Downloads automatically if missing.
 * Skips the world picker when only one world (or last world) is obvious.
 */
export async function openMapSimple(
  plugin: BackdropPlugin,
  opts: { forcePick?: boolean; forceDownload?: boolean } = {}
): Promise<void> {
  const options = listMapWorldOptions(plugin);
  let slug = resolveMapWorldSlug(plugin);

  const ambiguous = options.length > 1 && !String(plugin.settings.lastWorldSlug || "").trim();
  if (opts.forcePick || !slug || ambiguous) {
    const picked = await pickMapWorldModal(
      plugin.app,
      plugin,
      opts.forceDownload ? "Refresh map from BackDrop" : "Open map",
      opts.forceDownload
        ? "Downloads a fresh offline copy of layers and pins for this world."
        : "Opens the offline map. If you have not downloaded one yet, BackDrop will fetch it first."
    );
    if (!picked) return;
    slug = picked;
  }
  if (!slug) return;

  try {
    const local = await hasLocalMapPack(plugin, slug);
    if (!local || opts.forceDownload) {
      if (!plugin.getApiKey()) {
        new Notice("BackDrop: set an API key in settings before downloading a map.");
        return;
      }
      await downloadMapForWorld(plugin, slug);
    } else {
      plugin.settings.lastWorldSlug = slug;
      await plugin.saveSettings();
    }
    await openBackdropMapView(plugin, slug);
  } catch (e) {
    noticeError(e);
  }
}
