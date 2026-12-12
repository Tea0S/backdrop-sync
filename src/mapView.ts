import { ItemView, Notice, WorkspaceLeaf, setIcon } from "obsidian";
import L from "leaflet";
import type BackdropPlugin from "../main";
import { imageOverlayBounds, percentToLatLng } from "./mapCoords";
import { frameToLeafletBounds, getLayerFrame } from "./mapLayerFrame";
import { readMapPack, resolveMediaUrl } from "./mapPackVault";
import type {
  MapPackAtlasPage,
  MapPackJson,
  MapPackMapLayer,
  MapPackPin,
  MapPackRegion,
  MapPackRegionLayer,
} from "./mapPackTypes";
import { mergePackPinStyle, normalizeHexColor, resolvePinIcon } from "./mapPinIcons";
import { parseRegionRings, regionBelongsToLayer, sortRegionsForMapStack } from "./mapRegionGeom";

export const BACKDROP_MAP_VIEW_TYPE = "backdrop-map-view";

// esbuild loads CSS as text (see esbuild.config.mjs)
import leafletCss from "leaflet/dist/leaflet.css";

let leafletCssInjected = false;
function ensureLeafletCss(): void {
  if (leafletCssInjected) return;
  leafletCssInjected = true;
  const style = document.createElement("style");
  style.setAttribute("data-backdrop-leaflet", "1");
  style.textContent = String(leafletCss || "");
  document.head.appendChild(style);
}

function escapeHtml(s: string): string {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function finitePercent(n: unknown): number | null {
  const v = Number(n);
  return Number.isFinite(v) ? v : null;
}

export class BackdropMapView extends ItemView {
  plugin: BackdropPlugin;
  private map: L.Map | null = null;
  private layerGroup: L.LayerGroup | null = null;
  private pinGroup: L.LayerGroup | null = null;
  private regionGroup: L.LayerGroup | null = null;
  private worldSlug = "";
  private atlasSlug = "";
  private regionLayerKey = "";
  private pack: MapPackJson | null = null;
  private toolbarEl: HTMLElement | null = null;
  private stageEl: HTMLElement | null = null;
  private mapHostEl: HTMLElement | null = null;
  private loreEl: HTMLElement | null = null;
  private atlasMenuEl: HTMLElement | null = null;
  private worldMenuEl: HTMLElement | null = null;
  private regionMenuEl: HTMLElement | null = null;
  private layersMenuEl: HTMLElement | null = null;
  private menuOutsideCloser: ((e: MouseEvent) => void) | null = null;
  private aspect = 1;
  private worldBounds: [[number, number], [number, number]] | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private alwaysShowOutlines = false;
  private pinHoverActive = false;
  /** Once the user pans/zooms, stop auto-refitting on resize. */
  private userAdjustedView = false;
  private fitRetryTimer: number | null = null;
  private lastFitSize = { x: 0, y: 0 };
  /** Keys of non-base image layers the user turned off (session). */
  private layerHidden = new Set<string>();
  private atlasImageLayers: MapPackMapLayer[] = [];
  private regionRenderer: L.SVG | null = null;

  constructor(leaf: WorkspaceLeaf, plugin: BackdropPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return BACKDROP_MAP_VIEW_TYPE;
  }

  getDisplayText(): string {
    return this.worldSlug ? `Map · ${this.worldSlug}` : "BackDrop Map";
  }

  getIcon(): string {
    return "map";
  }

  async onOpen(): Promise<void> {
    ensureLeafletCss();
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("bd-map-view");

    this.toolbarEl = contentEl.createDiv({ cls: "bd-map-toolbar" });
    this.stageEl = contentEl.createDiv({ cls: "bd-map-stage" });
    this.mapHostEl = this.stageEl.createDiv({ cls: "bd-map-host" });
    this.loreEl = this.stageEl.createDiv({ cls: "bd-map-lore is-collapsed" });

    if (!this.worldSlug) {
      const synced = (this.plugin.settings.syncWorlds || []).map((w) => w.slug).filter(Boolean);
      const fallback = this.plugin.settings.lastWorldSlug || synced[0] || "";
      if (fallback) {
        await this.loadWorld(fallback);
      } else {
        this.showNeedDownloadPanel("");
      }
    } else {
      await this.loadWorld(this.worldSlug, this.atlasSlug || undefined);
    }
  }

  async onClose(): Promise<void> {
    this.teardownObserver();
    this.destroyMap();
    this.closeMenus();
  }

  async loadWorld(worldSlug: string, atlasSlug?: string): Promise<void> {
    const prevWorld = this.worldSlug;
    const prevAtlas = this.atlasSlug;
    const atlasRequested = atlasSlug != null && String(atlasSlug).trim() !== "";

    this.worldSlug = worldSlug;
    this.pack = await readMapPack(this.app, this.plugin.settings.vaultRoot, worldSlug);
    if (!this.pack) {
      this.showNeedDownloadPanel(worldSlug);
      return;
    }
    const pages = this.pack.atlas_pages || [];
    const requested = atlasRequested ? String(atlasSlug).trim() : "";
    const defaultAtlas =
      (requested && (pages.some((p) => p.slug === requested) || (this.pack.maps || []).some((m) => m.atlas_slug === requested))
        ? requested
        : "") ||
      this.pack.atlas_page ||
      pages[0]?.slug ||
      this.pack.maps?.[0]?.atlas_slug ||
      "";
    this.atlasSlug = defaultAtlas;

    if (prevWorld !== worldSlug) {
      this.regionLayerKey = "";
      this.layerHidden.clear();
      this.plugin.settings.lastWorldSlug = worldSlug;
      void this.plugin.saveSettings();
    } else if (atlasRequested && defaultAtlas !== prevAtlas) {
      this.regionLayerKey = "";
    }

    const tiers = this.activeRegionLayers();
    if (!this.regionLayerKey || !tiers.some((t) => t.key === this.regionLayerKey)) {
      // Prefer district (site default), else the densest tier, else first.
      const atlasRegions = (this.pack.regions || []).filter((r) => r.atlas_slug === this.atlasSlug);
      const withCounts = tiers.map((t) => ({
        key: t.key,
        n: atlasRegions.filter((r) => regionBelongsToLayer(r, t.key)).length,
      }));
      const district = withCounts.find((t) => t.key === "district" && t.n > 0);
      const densest = withCounts.slice().sort((a, b) => b.n - a.n)[0];
      this.regionLayerKey = district?.key || (densest && densest.n > 0 ? densest.key : tiers[0]?.key) || "";
    }
    const activeTier = tiers.find((t) => t.key === this.regionLayerKey);
    this.alwaysShowOutlines = Boolean(activeTier?.always_show_outlines);

    this.renderToolbar();
    this.clearLore();
    await this.renderMap();
  }

  private activeRegionLayers(): MapPackRegionLayer[] {
    const raw = this.pack?.region_layers || [];
    return raw
      .filter((t) => t && t.key && t.is_active !== false)
      .slice()
      .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
  }

  private showNeedDownloadPanel(worldSlug: string): void {
    if (this.toolbarEl) this.toolbarEl.empty();
    if (!this.mapHostEl) return;
    this.destroyMap();
    this.mapHostEl.empty();
    this.clearLore();
    const panel = this.mapHostEl.createDiv({ cls: "bd-map-empty-panel" });
    panel.createEl("h3", { text: "Map not downloaded yet" });
    panel.createEl("p", {
      text: worldSlug
        ? `Save an offline copy of “${worldSlug}” from BackDrop, then you can pan, zoom, and browse pins here without the internet.`
        : "Choose Open map from the ribbon — BackDrop will download the map the first time.",
    });
    if (worldSlug) {
      const btn = panel.createEl("button", {
        text: "Download map",
        cls: "mod-cta",
        attr: { type: "button" },
      });
      btn.addEventListener("click", () => {
        void this.plugin.downloadAndOpenMap(worldSlug);
      });
    }
  }

  private closeMenus(): void {
    if (this.menuOutsideCloser) {
      document.removeEventListener("mousedown", this.menuOutsideCloser, true);
      this.menuOutsideCloser = null;
    }
    this.atlasMenuEl?.remove();
    this.atlasMenuEl = null;
    this.worldMenuEl?.remove();
    this.worldMenuEl = null;
    this.regionMenuEl?.remove();
    this.regionMenuEl = null;
    this.layersMenuEl?.remove();
    this.layersMenuEl = null;
  }

  private bindMenuOutsideClose(menu: HTMLElement, anchor: HTMLElement): void {
    if (this.menuOutsideCloser) {
      document.removeEventListener("mousedown", this.menuOutsideCloser, true);
    }
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (!t) return;
      if (menu.contains(t) || anchor.contains(t)) return;
      this.closeMenus();
    };
    this.menuOutsideCloser = onDoc;
    // Next tick so the opening click doesn't immediately close.
    window.setTimeout(() => {
      if (this.menuOutsideCloser === onDoc) {
        document.addEventListener("mousedown", onDoc, true);
      }
    }, 0);
  }

  private layerKey(m: MapPackMapLayer): string {
    return `${m.atlas_slug}::${m.layer_order}::${m.name}::${m.image_url || ""}`;
  }

  /** Unbound layers always show; tier-linked layers only when District/Nation/… matches. */
  private layerMatchesRegionTier(m: MapPackMapLayer): boolean {
    const bound = String(m.region_layer_key || "").trim().toLowerCase();
    if (!bound) return true;
    const active = String(this.regionLayerKey || "").trim().toLowerCase();
    return Boolean(active) && bound === active;
  }

  private listAtlasImageLayers(): MapPackMapLayer[] {
    if (!this.pack) return [];
    return (this.pack.maps || [])
      .filter((m) => m.atlas_slug === this.atlasSlug && m.is_visible !== false)
      .filter((m) => (m.layer_kind || "image") === "image" && m.image_url)
      .filter((m) => this.layerMatchesRegionTier(m))
      .sort((a, b) => (a.layer_order || 0) - (b.layer_order || 0));
  }

  private visibleImageLayers(): MapPackMapLayer[] {
    const all = this.listAtlasImageLayers();
    return all.filter((m, i) => i === 0 || !this.layerHidden.has(this.layerKey(m)));
  }

  private async onRegionTierChanged(): Promise<void> {
    this.atlasImageLayers = this.listAtlasImageLayers();
    this.renderToolbar();
    await this.refreshImageLayers();
    await this.redrawRegionsAndPins();
  }

  private renderToolbar(): void {
    if (!this.toolbarEl) return;
    this.toolbarEl.empty();
    this.closeMenus();

    const pages = this.pack?.atlas_pages || [];
    const currentPage = pages.find((p) => p.slug === this.atlasSlug);
    const atlasLabel = currentPage?.name || this.atlasSlug || "Map";

    const title = this.toolbarEl.createDiv({ cls: "bd-map-toolbar-title" });
    title.setText(this.worldSlug || "BackDrop Map");

    const hint = this.toolbarEl.createDiv({ cls: "bd-map-toolbar-hint" });
    hint.setText("Pan & zoom · hover pins");

    const worldBtn = this.toolbarEl.createEl("button", {
      cls: "bd-map-toolbar-chip",
      attr: { type: "button", "aria-label": "Switch world map", "aria-haspopup": "listbox" },
    });
    setIcon(worldBtn.createSpan({ cls: "bd-map-toolbar-chip-icon" }), "globe");
    worldBtn.createSpan({ text: "World" });
    setIcon(worldBtn.createSpan({ cls: "bd-map-toolbar-chip-caret" }), "chevron-down");
    worldBtn.addEventListener("click", (evt) => {
      evt.preventDefault();
      evt.stopPropagation();
      void this.toggleWorldMenu(worldBtn);
    });

    if (pages.length > 1) {
      const atlasBtn = this.toolbarEl.createEl("button", {
        cls: "bd-map-toolbar-chip",
        attr: { type: "button", "aria-label": "Switch atlas page", "aria-haspopup": "listbox" },
      });
      setIcon(atlasBtn.createSpan({ cls: "bd-map-toolbar-chip-icon" }), "layers");
      atlasBtn.createSpan({ text: atlasLabel });
      setIcon(atlasBtn.createSpan({ cls: "bd-map-toolbar-chip-caret" }), "chevron-down");
      atlasBtn.addEventListener("click", (evt) => {
        evt.preventDefault();
        evt.stopPropagation();
        this.toggleAtlasMenu(atlasBtn, pages);
      });
    } else if (atlasLabel) {
      this.toolbarEl.createDiv({ cls: "bd-map-toolbar-chip bd-map-toolbar-chip--static", text: atlasLabel });
    }

    const imageLayers = this.listAtlasImageLayers();
    if (imageLayers.length > 1) {
      const layersBtn = this.toolbarEl.createEl("button", {
        cls: "bd-map-toolbar-chip",
        attr: { type: "button", "aria-label": "Map layers" },
      });
      setIcon(layersBtn.createSpan({ cls: "bd-map-toolbar-chip-icon" }), "image");
      layersBtn.createSpan({ text: "Layers" });
      setIcon(layersBtn.createSpan({ cls: "bd-map-toolbar-chip-caret" }), "chevron-down");
      layersBtn.addEventListener("click", (evt) => {
        evt.stopPropagation();
        this.toggleLayersMenu(layersBtn, imageLayers);
      });
    }

    const tiers = this.activeRegionLayers();
    if (tiers.length > 1) {
      const tier = tiers.find((t) => t.key === this.regionLayerKey) || tiers[0];
      const regionBtn = this.toolbarEl.createEl("button", {
        cls: "bd-map-toolbar-chip",
        attr: { type: "button", "aria-label": "Region outlines" },
      });
      setIcon(regionBtn.createSpan({ cls: "bd-map-toolbar-chip-icon" }), "map");
      regionBtn.createSpan({ text: tier?.name || tier?.key || "Regions" });
      setIcon(regionBtn.createSpan({ cls: "bd-map-toolbar-chip-caret" }), "chevron-down");
      regionBtn.addEventListener("click", (evt) => {
        evt.stopPropagation();
        this.toggleRegionMenu(regionBtn, tiers);
      });
    }

    const refreshBtn = this.toolbarEl.createEl("button", {
      cls: "bd-map-toolbar-btn",
      attr: { type: "button", "aria-label": "Refresh map from BackDrop" },
    });
    setIcon(refreshBtn, "download");
    refreshBtn.addEventListener("click", () => {
      void this.plugin.downloadAndOpenMap(this.worldSlug);
    });
  }

  private async toggleWorldMenu(anchor: HTMLElement): Promise<void> {
    if (this.worldMenuEl) {
      this.closeMenus();
      return;
    }
    this.closeMenus();
    const { listMapWorldOptions } = await import("./mapUi");
    const options = listMapWorldOptions(this.plugin);
    const menu = document.body.createDiv({ cls: "bd-map-floating-menu" });
    this.worldMenuEl = menu;
    menu.createDiv({ cls: "bd-map-floating-menu-title", text: "World maps" });
    if (!options.length) {
      menu.createEl("p", {
        cls: "bd-map-floating-menu-hint",
        text: "No worlds yet. Pull with Map enabled, or use Refresh map.",
      });
    }
    for (const o of options) {
      const row = menu.createEl("button", {
        cls: "bd-map-floating-menu-item" + (o.slug === this.worldSlug ? " is-active" : ""),
        attr: { type: "button" },
        text: o.label,
      });
      row.addEventListener("click", (evt) => {
        evt.preventDefault();
        evt.stopPropagation();
        this.closeMenus();
        void this.switchToWorld(o.slug);
      });
    }
    this.placeMenu(menu, anchor);
    this.bindMenuOutsideClose(menu, anchor);
  }

  private async switchToWorld(worldSlug: string): Promise<void> {
    const pack = await readMapPack(this.app, this.plugin.settings.vaultRoot, worldSlug);
    if (!pack) {
      if (!this.plugin.getApiKey()) {
        new Notice("BackDrop: set an API key in settings before downloading a map.");
        return;
      }
      try {
        await this.plugin.downloadAndOpenMap(worldSlug);
      } catch (e) {
        new Notice(`BackDrop: could not download map for ${worldSlug}`);
        console.error(e);
      }
      return;
    }
    await this.loadWorld(worldSlug);
  }

  private toggleAtlasMenu(anchor: HTMLElement, pages: MapPackAtlasPage[]): void {
    if (this.atlasMenuEl) {
      this.closeMenus();
      return;
    }
    this.closeMenus();
    const menu = document.body.createDiv({ cls: "bd-map-floating-menu" });
    this.atlasMenuEl = menu;
    menu.createDiv({ cls: "bd-map-floating-menu-title", text: "Atlas pages" });
    for (const p of pages) {
      const row = menu.createEl("button", {
        cls: "bd-map-floating-menu-item" + (p.slug === this.atlasSlug ? " is-active" : ""),
        attr: { type: "button" },
        text: p.name || p.slug,
      });
      row.addEventListener("click", (evt) => {
        evt.preventDefault();
        evt.stopPropagation();
        const slug = p.slug;
        this.closeMenus();
        void this.loadWorld(this.worldSlug, slug);
      });
    }
    this.placeMenu(menu, anchor);
    this.bindMenuOutsideClose(menu, anchor);
  }

  private toggleLayersMenu(anchor: HTMLElement, layers: MapPackMapLayer[]): void {
    if (this.layersMenuEl) {
      this.closeMenus();
      return;
    }
    this.closeMenus();
    const menu = document.body.createDiv({ cls: "bd-map-floating-menu bd-map-floating-menu--layers" });
    this.layersMenuEl = menu;
    menu.createDiv({
      cls: "bd-map-floating-menu-title",
      text: "Map layers",
    });
    menu.createEl("p", {
      cls: "bd-map-floating-menu-hint",
      text: "Base stays on. Layers linked to a region tier only appear when that tier is selected (District, Nation, …).",
    });
    for (let i = 0; i < layers.length; i++) {
      const layer = layers[i];
      const key = this.layerKey(layer);
      const isBase = i === 0;
      const row = menu.createEl("label", { cls: "bd-map-layer-toggle" });
      const cb = row.createEl("input", { attr: { type: "checkbox" } });
      cb.checked = isBase || !this.layerHidden.has(key);
      cb.disabled = isBase;
      if (isBase) cb.title = "Base layer — sets map size";
      row.createSpan({ text: `${layer.name || "Layer"}${isBase ? " (base)" : ""}` });
      cb.addEventListener("change", () => {
        if (isBase) {
          cb.checked = true;
          return;
        }
        if (cb.checked) this.layerHidden.delete(key);
        else this.layerHidden.add(key);
        void this.refreshImageLayers();
      });
    }
    if (layers.length > 1) {
      const showAll = menu.createEl("button", {
        cls: "bd-map-floating-menu-item",
        attr: { type: "button" },
        text: "Show all layers",
      });
      showAll.addEventListener("click", () => {
        this.layerHidden.clear();
        this.closeMenus();
        void this.refreshImageLayers();
      });
    }
    this.placeMenu(menu, anchor);
    this.bindMenuOutsideClose(menu, anchor);
  }

  private toggleRegionMenu(anchor: HTMLElement, tiers: MapPackRegionLayer[]): void {
    if (this.regionMenuEl) {
      this.closeMenus();
      return;
    }
    this.closeMenus();
    const menu = document.body.createDiv({ cls: "bd-map-floating-menu" });
    this.regionMenuEl = menu;
    menu.createDiv({ cls: "bd-map-floating-menu-title", text: "Region outlines" });
    for (const t of tiers) {
      const row = menu.createEl("button", {
        cls: "bd-map-floating-menu-item" + (t.key === this.regionLayerKey ? " is-active" : ""),
        attr: { type: "button" },
        text: t.name || t.key,
      });
      row.addEventListener("click", (evt) => {
        evt.preventDefault();
        evt.stopPropagation();
        this.regionLayerKey = t.key;
        this.alwaysShowOutlines = Boolean(t.always_show_outlines);
        this.closeMenus();
        void this.onRegionTierChanged();
      });
    }
    const outline = menu.createEl("button", {
      cls: "bd-map-floating-menu-item",
      attr: { type: "button" },
      text: this.alwaysShowOutlines ? "✓ Leave all outlines on" : "Leave all outlines on",
    });
    outline.addEventListener("click", (evt) => {
      evt.preventDefault();
      evt.stopPropagation();
      this.alwaysShowOutlines = !this.alwaysShowOutlines;
      this.closeMenus();
      void this.redrawRegionsAndPins();
    });
    this.placeMenu(menu, anchor);
    this.bindMenuOutsideClose(menu, anchor);
  }

  private placeMenu(menu: HTMLElement, anchor: HTMLElement): void {
    const rect = anchor.getBoundingClientRect();
    menu.style.top = `${Math.round(rect.bottom + 6)}px`;
    menu.style.left = `${Math.round(rect.left)}px`;
  }

  private teardownObserver(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }

  private destroyMap(): void {
    this.teardownObserver();
    if (this.fitRetryTimer != null) {
      window.clearTimeout(this.fitRetryTimer);
      this.fitRetryTimer = null;
    }
    if (this.map) {
      this.map.remove();
      this.map = null;
    }
    this.layerGroup = null;
    this.pinGroup = null;
    this.regionGroup = null;
    this.regionRenderer = null;
    this.worldBounds = null;
    this.lastFitSize = { x: 0, y: 0 };
  }

  private async renderMap(): Promise<void> {
    if (!this.mapHostEl || !this.pack) return;
    this.destroyMap();
    this.mapHostEl.empty();

    this.atlasImageLayers = this.listAtlasImageLayers();
    const layers = this.visibleImageLayers();

    if (!layers.length) {
      this.mapHostEl.createEl("p", {
        text: "No visible image layers for this atlas page.",
        cls: "bd-map-empty",
      });
      return;
    }

    // Aspect always from the base (lowest stack) layer — same as the site.
    const base = this.atlasImageLayers[0] || layers[0];
    this.aspect = await this.inferAspect(base);
    if (!Number.isFinite(this.aspect) || this.aspect <= 0) this.aspect = 1;
    const bounds = imageOverlayBounds(this.aspect);
    this.worldBounds = bounds;

    this.map = L.map(this.mapHostEl, {
      crs: L.CRS.Simple,
      minZoom: -4,
      maxZoom: 8,
      zoomSnap: 0.25,
      zoomDelta: 0.5,
      zoomControl: true,
      attributionControl: false,
      preferCanvas: true,
      zoomAnimation: false,
      fadeAnimation: false,
      markerZoomAnimation: false,
      trackResize: false,
    });

    this.map.createPane("bdRegions");
    const regionPane = this.map.getPane("bdRegions");
    if (regionPane) {
      regionPane.style.zIndex = "450";
      regionPane.style.pointerEvents = "auto";
    }
    this.regionRenderer = L.svg({ pane: "bdRegions" });

    this.layerGroup = L.layerGroup().addTo(this.map);
    this.regionGroup = L.layerGroup().addTo(this.map);
    this.pinGroup = L.layerGroup().addTo(this.map);

    await this.refreshImageLayers();
    await this.addRegions();
    await this.addPins();

    this.userAdjustedView = false;
    this.lastFitSize = { x: 0, y: 0 };
    this.map.once("dragstart", () => {
      this.userAdjustedView = true;
    });
    this.map.once("zoomstart", () => {
      this.userAdjustedView = true;
    });

    this.scheduleFitWorld(true);
    window.setTimeout(() => this.scheduleFitWorld(true), 50);
    window.setTimeout(() => this.scheduleFitWorld(true), 200);
    window.setTimeout(() => this.scheduleFitWorld(true), 500);

    if (typeof ResizeObserver !== "undefined" && this.mapHostEl) {
      this.resizeObserver = new ResizeObserver(() => {
        this.scheduleFitWorld(false);
      });
      this.resizeObserver.observe(this.mapHostEl);
    }
  }

  private scheduleFitWorld(force: boolean): void {
    if (this.fitRetryTimer != null) window.clearTimeout(this.fitRetryTimer);
    this.fitRetryTimer = window.setTimeout(() => {
      this.fitRetryTimer = null;
      this.fitWorld(force);
    }, force ? 0 : 80);
  }

  /**
   * Fit the base image into the leaf. Skips when the host still has no real size
   * (Obsidian layout), and re-runs on resize until the user pans/zooms.
   */
  private fitWorld(force = false): void {
    if (!this.map || !this.worldBounds || !this.mapHostEl) return;
    this.map.invalidateSize({ animate: false });
    const size = this.map.getSize();
    if (size.x < 64 || size.y < 64) return;

    const grew =
      Math.abs(size.x - this.lastFitSize.x) > 24 || Math.abs(size.y - this.lastFitSize.y) > 24;
    if (!force && this.userAdjustedView) {
      return;
    }
    if (!force && !grew && this.lastFitSize.x > 0) return;

    this.map.fitBounds(this.worldBounds, {
      padding: [10, 10],
      animate: false,
      maxZoom: 8,
    });
    this.lastFitSize = { x: size.x, y: size.y };
    // Soft clamp so you can pan a little past the art, not endless void.
    try {
      this.map.setMaxBounds(L.latLngBounds(this.worldBounds).pad(0.2));
    } catch {
      /* ignore */
    }
  }

  private async refreshImageLayers(): Promise<void> {
    if (!this.map || !this.layerGroup) return;
    this.layerGroup.clearLayers();
    const layers = this.visibleImageLayers();
    for (let i = 0; i < layers.length; i++) {
      await this.addImageLayer(layers[i], i);
    }
  }

  private async redrawRegionsAndPins(): Promise<void> {
    if (!this.map || !this.regionGroup || !this.pinGroup) return;
    this.regionGroup.clearLayers();
    this.pinGroup.clearLayers();
    await this.addRegions();
    await this.addPins();
  }

  private async inferAspect(layer: MapPackMapLayer): Promise<number> {
    const url = await resolveMediaUrl(
      this.app,
      this.plugin.settings.vaultRoot,
      this.worldSlug,
      layer.image_url
    );
    if (!url) return 1;
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const w = img.naturalWidth || 1;
        const h = img.naturalHeight || 1;
        resolve(w / h);
      };
      img.onerror = () => resolve(1);
      img.src = url;
    });
  }

  private async addImageLayer(layer: MapPackMapLayer, stackIndex: number): Promise<void> {
    if (!this.map || !this.layerGroup) return;
    const url = await resolveMediaUrl(
      this.app,
      this.plugin.settings.vaultRoot,
      this.worldSlug,
      layer.image_url
    );
    if (!url) return;
    // Frames are in base-map percent space (site mapLayerFrame) — never use the overlay's own aspect.
    const frame = getLayerFrame(layer);
    const bounds = frameToLeafletBounds(frame, this.aspect);
    const opacity = layer.opacity != null && Number.isFinite(Number(layer.opacity)) ? Number(layer.opacity) : 1;
    const overlay = L.imageOverlay(url, bounds, {
      opacity,
      interactive: false,
      className: "bd-map-layer-img",
    });
    overlay.setZIndex(100 + stackIndex + Number(layer.layer_order || 0));
    this.layerGroup.addLayer(overlay);
  }

  private regionsForView(): MapPackRegion[] {
    if (!this.pack) return [];
    const filtered = (this.pack.regions || []).filter((r) => {
      if (r.atlas_slug !== this.atlasSlug) return false;
      if (!this.regionLayerKey) return true;
      return regionBelongsToLayer(r, this.regionLayerKey);
    });
    return sortRegionsForMapStack(filtered);
  }

  private idleRegionStyle(color: string): L.PathOptions {
    if (this.alwaysShowOutlines) {
      return {
        color,
        weight: 2,
        opacity: 1,
        fillColor: color,
        fillOpacity: 0,
        className: "bd-map-region-polygon bd-map-region-polygon--outline",
      };
    }
    // Tiny fill so SVG/canvas hit-testing still works while looking idle.
    return {
      color,
      weight: 0,
      opacity: 0,
      fillColor: color,
      fillOpacity: 0.01,
      className: "bd-map-region-polygon bd-map-region-polygon--idle",
    };
  }

  private litRegionStyle(color: string): L.PathOptions {
    return {
      color,
      weight: 2,
      opacity: 1,
      fillColor: color,
      fillOpacity: 0.14,
      className: "bd-map-region-polygon bd-map-region-polygon--lit",
    };
  }

  private async addRegions(): Promise<void> {
    if (!this.map || !this.regionGroup || !this.pack) return;
    const regions = this.regionsForView();
    const renderer = this.regionRenderer || undefined;
    for (const r of regions) {
      const rings = parseRegionRings(r);
      if (!rings.length) continue;
      const color = r.region_color || "#6b7c99";
      const polys: L.Polygon[] = [];
      rings.forEach((ring, ringIdx) => {
        const pts = ring.map((p) => percentToLatLng(p.x_percent, p.y_percent, this.aspect));
        const poly = L.polygon(pts, {
          ...this.idleRegionStyle(color),
          interactive: true,
          bubblingMouseEvents: false,
          renderer,
        });
        if (ringIdx === 0) {
          poly.bindTooltip(this.regionTipHtml(r), {
            direction: "top",
            offset: [0, -8],
            opacity: 1,
            sticky: true,
            className: "backdrop-pin-tip backdrop-pin-tip--rich",
          });
        }
        poly.on("mouseover", () => {
          if (this.pinHoverActive) return;
          for (const p of polys) p.setStyle(this.litRegionStyle(color));
          if (ringIdx === 0) poly.openTooltip();
        });
        poly.on("mouseout", () => {
          for (const p of polys) p.setStyle(this.idleRegionStyle(color));
        });
        poly.on("click", (e) => {
          L.DomEvent.stopPropagation(e);
          this.showLore({ kind: "region", name: r.name, lore: r.lore_text || "" });
        });
        polys.push(poly);
        this.regionGroup!.addLayer(poly);
      });
    }
  }

  private regionTipHtml(r: MapPackRegion): string {
    return `<div class="bd-map-tip"><div class="bd-map-tip-name">${escapeHtml(r.name || "Region")}</div></div>`;
  }

  private pinTipHtml(pin: MapPackPin, thumbUrl: string | null): string {
    const thumb = thumbUrl
      ? `<img class="bd-map-tip-thumb" src="${escapeHtml(thumbUrl)}" alt="" />`
      : "";
    return `<div class="bd-map-tip">${thumb}<div class="bd-map-tip-body"><div class="bd-map-tip-name">${escapeHtml(
      pin.name || "Pin"
    )}</div></div></div>`;
  }

  private async addPins(): Promise<void> {
    if (!this.map || !this.pinGroup || !this.pack) return;
    const pins = (this.pack.pins || []).filter((p) => p.atlas_slug === this.atlasSlug);
    for (const pin of pins) {
      await this.addPin(pin);
    }
  }

  private async addPin(rawPin: MapPackPin): Promise<void> {
    if (!this.pinGroup || !this.pack) return;
    const pin = mergePackPinStyle(rawPin, this.pack.pin_style);
    const x = finitePercent(pin.x_percent);
    const y = finitePercent(pin.y_percent);
    if (x == null || y == null) return;

    const latlng = percentToLatLng(x, y, this.aspect);
    const color = normalizeHexColor(pin.pin_color, "#C8A84B");

    let iconUrl: string | null = null;
    if (pin.icon_url) {
      iconUrl = await resolveMediaUrl(
        this.app,
        this.plugin.settings.vaultRoot,
        this.worldSlug,
        pin.icon_url
      );
    }

    const icon = resolvePinIcon({
      color,
      iconUrl,
      emoji: pin.icon_emoji,
      extraMarker: pin.extra_marker,
    });

    let hoverUrl: string | null = null;
    if (pin.hover_thumbnail_url) {
      hoverUrl = await resolveMediaUrl(
        this.app,
        this.plugin.settings.vaultRoot,
        this.worldSlug,
        pin.hover_thumbnail_url
      );
      if (!hoverUrl && /^https?:\/\//i.test(String(pin.hover_thumbnail_url))) {
        hoverUrl = String(pin.hover_thumbnail_url);
      }
    }

    const marker = L.marker(latlng, { icon, title: pin.name, riseOnHover: true });
    marker.bindTooltip(this.pinTipHtml(pin, hoverUrl), {
      direction: "top",
      offset: [0, -12],
      opacity: 1,
      sticky: true,
      className: "backdrop-pin-tip backdrop-pin-tip--rich",
    });
    marker.on("mouseover", () => {
      this.pinHoverActive = true;
    });
    marker.on("mouseout", () => {
      this.pinHoverActive = false;
    });
    marker.on("click", (e) => {
      L.DomEvent.stopPropagation(e);
      if (pin.linked_atlas_slug && pin.linked_atlas_slug !== this.atlasSlug) {
        void this.loadWorld(this.worldSlug, pin.linked_atlas_slug);
        return;
      }
      // Info pane only — wiki note opens from the pane button.
      void this.showLore({
        kind: "pin",
        name: pin.name,
        lore: pin.lore_text || "",
        pin,
        thumbUrl: hoverUrl,
      });
    });
    this.pinGroup.addLayer(marker);
  }

  private clearLore(): void {
    if (!this.loreEl) return;
    this.loreEl.empty();
    this.loreEl.addClass("is-collapsed");
  }

  private async resolvePinThumb(pin: MapPackPin, cached?: string | null): Promise<string | null> {
    if (cached) return cached;
    const raw = pin.hover_thumbnail_url;
    if (!raw) return null;
    const local = await resolveMediaUrl(
      this.app,
      this.plugin.settings.vaultRoot,
      this.worldSlug,
      raw
    );
    if (local) return local;
    if (/^https?:\/\//i.test(String(raw))) return String(raw);
    return null;
  }

  private async showLore(opts: {
    kind: "pin" | "region";
    name: string;
    lore: string;
    pin?: MapPackPin;
    thumbUrl?: string | null;
  }): Promise<void> {
    if (!this.loreEl) return;
    this.loreEl.empty();
    this.loreEl.removeClass("is-collapsed");

    const head = this.loreEl.createDiv({ cls: "bd-map-lore-head" });
    head.createDiv({
      cls: "bd-map-lore-kicker",
      text: opts.kind === "pin" ? "Pin" : "Region",
    });
    const close = head.createEl("button", {
      cls: "bd-map-lore-close",
      attr: { type: "button", "aria-label": "Close" },
      text: "×",
    });
    close.addEventListener("click", (evt) => {
      evt.preventDefault();
      evt.stopPropagation();
      this.clearLore();
    });

    const thumb =
      opts.kind === "pin" && opts.pin
        ? await this.resolvePinThumb(opts.pin, opts.thumbUrl)
        : null;
    if (thumb) {
      const media = this.loreEl.createDiv({ cls: "bd-map-lore-media" });
      media.createEl("img", {
        cls: "bd-map-lore-thumb",
        attr: { src: thumb, alt: "" },
      });
    }

    this.loreEl.createEl("h3", { text: opts.name || "Untitled", cls: "bd-map-lore-title" });
    if (opts.lore) {
      this.loreEl.createEl("p", { text: opts.lore, cls: "bd-map-lore-body" });
    } else {
      this.loreEl.createEl("p", {
        text: "No lore text in this offline pack.",
        cls: "bd-map-lore-body bd-map-lore-body--muted",
      });
    }

    if (opts.pin) {
      const actions = this.loreEl.createDiv({ cls: "bd-map-lore-actions" });
      const wikiBtn = actions.createEl("button", {
        text: "Open linked wiki note",
        cls: "mod-cta",
        attr: { type: "button" },
      });
      wikiBtn.addEventListener("click", () => {
        void this.openLinkedWikiNote(opts.pin!);
      });
    }
  }

  private async openLinkedWikiNote(pin: MapPackPin): Promise<void> {
    const root = this.plugin.settings.vaultRoot.replace(/\/+$/, "");
    const prefix = `${root}/${this.worldSlug}/`;
    const files = this.app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(prefix));
    const pinName = pin.name.trim().toLowerCase();
    for (const file of files) {
      const cache = this.app.metadataCache.getFileCache(file);
      const fm = cache?.frontmatter;
      if (!fm || fm.backdrop_type !== "wiki") continue;
      const title = String(fm.title || file.basename).trim().toLowerCase();
      if (title === pinName) {
        await this.app.workspace.getLeaf(false).openFile(file);
        return;
      }
    }
    new Notice(`BackDrop: no wiki note named “${pin.name}” in this world.`);
  }
}

/** Mount a compact map into a markdown code block host. */
export async function renderMapIntoEl(
  plugin: BackdropPlugin,
  el: HTMLElement,
  worldSlug: string,
  atlasSlug?: string
): Promise<() => void> {
  ensureLeafletCss();
  el.empty();
  el.addClass("bd-map-embed");
  const openBtn = el.createEl("button", {
    text: "Open full map",
    cls: "mod-cta bd-map-embed-open",
    attr: { type: "button" },
  });
  openBtn.addEventListener("click", () => {
    void openBackdropMapView(plugin, worldSlug, atlasSlug);
  });
  const host = el.createDiv({ cls: "bd-map-host bd-map-host--embed" });

  const pack = await readMapPack(plugin.app, plugin.settings.vaultRoot, worldSlug);
  if (!pack) {
    host.createEl("p", { text: `No local map pack for ${worldSlug}.`, cls: "bd-map-empty" });
    return () => undefined;
  }

  const atlas =
    atlasSlug ||
    pack.atlas_page ||
    pack.atlas_pages?.[0]?.slug ||
    pack.maps?.[0]?.atlas_slug ||
    "";

  const layers = (pack.maps || [])
    .filter((m) => m.atlas_slug === atlas && m.is_visible !== false)
    .filter((m) => (m.layer_kind || "image") === "image" && m.image_url)
    .sort((a, b) => (a.layer_order || 0) - (b.layer_order || 0));

  if (!layers.length) {
    host.createEl("p", { text: "No layers.", cls: "bd-map-empty" });
    return () => undefined;
  }

  const firstUrl = await resolveMediaUrl(plugin.app, plugin.settings.vaultRoot, worldSlug, layers[0].image_url);
  const aspect = await new Promise<number>((resolve) => {
    if (!firstUrl) {
      resolve(1);
      return;
    }
    const img = new Image();
    img.onload = () => resolve((img.naturalWidth || 1) / (img.naturalHeight || 1));
    img.onerror = () => resolve(1);
    img.src = firstUrl;
  });

  const bounds = imageOverlayBounds(aspect);
  const map = L.map(host, {
    crs: L.CRS.Simple,
    minZoom: -3,
    maxZoom: 3,
    zoomControl: true,
    attributionControl: false,
    preferCanvas: true,
    zoomAnimation: false,
  });

  for (const layer of layers) {
    const url = await resolveMediaUrl(plugin.app, plugin.settings.vaultRoot, worldSlug, layer.image_url);
    if (!url) continue;
    const frame = getLayerFrame(layer);
    L.imageOverlay(url, frameToLeafletBounds(frame, aspect), {
      opacity: layer.opacity != null ? Number(layer.opacity) : 1,
      interactive: false,
    }).addTo(map);
  }

  for (const pin of pack.pins || []) {
    if (pin.atlas_slug !== atlas) continue;
    const x = finitePercent(pin.x_percent);
    const y = finitePercent(pin.y_percent);
    if (x == null || y == null) continue;
    const latlng = percentToLatLng(x, y, aspect);
    const marker = L.circleMarker(latlng, {
      radius: 6,
      color: pin.pin_color || "#c9a227",
      fillOpacity: 0.9,
    });
    marker.bindTooltip(escapeHtml(pin.name), {
      direction: "top",
      opacity: 1,
      className: "backdrop-pin-tip",
    });
    marker.addTo(map);
  }

  map.fitBounds(bounds, { padding: [8, 8] });
  window.setTimeout(() => map.invalidateSize(), 50);

  return () => {
    map.remove();
  };
}

export async function openBackdropMapView(
  plugin: BackdropPlugin,
  worldSlug: string,
  atlasSlug?: string
): Promise<void> {
  const { workspace } = plugin.app;
  let leaf = workspace.getLeavesOfType(BACKDROP_MAP_VIEW_TYPE)[0];
  if (!leaf) {
    leaf = workspace.getLeaf("tab");
    await leaf.setViewState({ type: BACKDROP_MAP_VIEW_TYPE, active: true });
  } else {
    workspace.revealLeaf(leaf);
  }
  const view = leaf.view;
  if (view instanceof BackdropMapView) {
    await view.loadWorld(worldSlug, atlasSlug);
  }
}

/** `{vaultRoot}/{worldSlug}/map/Map.md` → world slug, else null. */
export function worldSlugFromMapGuidePath(filePath: string, vaultRoot: string): string | null {
  const root = String(vaultRoot || "BackDrop").replace(/\\/g, "/").replace(/\/+$/, "");
  const path = String(filePath || "").replace(/\\/g, "/");
  const prefix = `${root}/`;
  if (!path.startsWith(prefix)) return null;
  const rest = path.slice(prefix.length);
  const m = rest.match(/^([^/]+)\/map\/Map\.md$/i);
  return m ? m[1] : null;
}

/**
 * Open Map.md as the full-screen map leaf (replace the markdown tab).
 */
export async function openMapGuideAsView(
  plugin: BackdropPlugin,
  filePath: string,
  leaf?: WorkspaceLeaf | null
): Promise<boolean> {
  const world = worldSlugFromMapGuidePath(filePath, plugin.settings.vaultRoot);
  if (!world) return false;
  const target = leaf || plugin.app.workspace.getMostRecentLeaf();
  if (!target) {
    await openBackdropMapView(plugin, world);
    return true;
  }
  await target.setViewState({ type: BACKDROP_MAP_VIEW_TYPE, active: true });
  const view = target.view;
  if (view instanceof BackdropMapView) {
    await view.loadWorld(world);
  }
  return true;
}
