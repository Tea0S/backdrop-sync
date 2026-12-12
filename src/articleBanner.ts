import type { App, MarkdownPostProcessorContext } from "obsidian";
import { MarkdownView, TFile } from "obsidian";
import { frontmatterRecord } from "./frontmatter";

const BANNER_CLASS = "bd-article-banner";

function bannerUrlFromFm(fm: Record<string, unknown> | undefined): string {
  if (!fm) return "";
  const type = String(fm.backdrop_type || "");
  if (type === "wiki") return String(fm.thumbnail_url || "").trim();
  if (type === "timeline") return String(fm.header_image_url || "").trim();
  return "";
}

function resolveImgSrc(app: App, raw: string): string | null {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s) || /^app:\/\//i.test(s) || s.startsWith("data:")) return s;
  const file = app.vault.getAbstractFileByPath(s);
  if (file instanceof TFile) return app.vault.getResourcePath(file);
  const norm = s.replace(/^\/+/, "");
  const t2 = app.vault.getAbstractFileByPath(norm);
  if (t2 instanceof TFile) return app.vault.getResourcePath(t2);
  return null;
}

function injectBanner(container: HTMLElement, src: string): void {
  container.querySelectorAll(`.${BANNER_CLASS}`).forEach((n) => n.remove());
  const wrap = document.createElement("div");
  wrap.className = BANNER_CLASS;
  const img = document.createElement("img");
  img.src = src;
  img.alt = "";
  img.loading = "lazy";
  wrap.appendChild(img);
  container.prepend(wrap);
}

/**
 * Reading view: show wiki thumbnail / timeline header as a top banner.
 */
export function registerArticleBannerProcessor(plugin: {
  app: App;
  registerMarkdownPostProcessor: (
    processor: (el: HTMLElement, ctx: MarkdownPostProcessorContext) => void
  ) => void;
  registerEvent: (e: unknown) => void;
}): void {
  plugin.registerMarkdownPostProcessor((el, ctx) => {
    const info = ctx.getSectionInfo(el);
    if (info && info.lineStart > 0) return;

    const path = ctx.sourcePath;
    if (!path) return;
    const cache = plugin.app.metadataCache.getCache(path);
    const fm = frontmatterRecord(cache);
    if (!fm || !fm.backdrop_type) return;
    const raw = bannerUrlFromFm(fm);
    if (!raw) return;
    const src = resolveImgSrc(plugin.app, raw);
    if (!src) return;

    const root =
      (el.closest(".markdown-preview-section") as HTMLElement | null) ||
      (el.closest(".markdown-preview-view") as HTMLElement | null) ||
      el;
    injectBanner(root, src);
  });

  plugin.registerEvent(
    plugin.app.workspace.on("file-open", (file) => {
      if (!(file instanceof TFile)) return;
      window.setTimeout(() => refreshBannerInActiveLeaf(plugin.app, file), 50);
    })
  );
}

function refreshBannerInActiveLeaf(app: App, file: TFile): void {
  const cache = app.metadataCache.getCache(file.path);
  const fm = frontmatterRecord(cache);
  const raw = bannerUrlFromFm(fm);
  if (!raw) return;
  const src = resolveImgSrc(app, raw);
  if (!src) return;

  for (const leaf of app.workspace.getLeavesOfType("markdown")) {
    const view = leaf.view;
    if (!(view instanceof MarkdownView)) continue;
    if (view.file?.path !== file.path) continue;
    const preview =
      view.containerEl.querySelector(".markdown-preview-section") ||
      view.containerEl.querySelector(".markdown-preview-view");
    if (preview instanceof HTMLElement) injectBanner(preview, src);
  }
}
