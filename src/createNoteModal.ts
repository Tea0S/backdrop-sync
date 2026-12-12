import { App, Modal, TFile } from "obsidian";
import { normalizeSlugInput, slugify } from "./frontmatter";
import { defaultCategorySlug, listWorldCategoryOptions } from "./sync";
import { listSyncedWorlds, pickDefaultSyncedWorld, syncedWorldLabel } from "./syncSelection";
import type { BackdropSettings } from "./types";

const NEW_CATEGORY = "__new__";

export type CreateNoteKind = "wiki" | "timeline";

export interface CreateNoteResult {
  kind: CreateNoteKind;
  world: string;
  title: string;
  slug: string;
  category: string;
}

export interface CreateNoteModalOptions {
  app: App;
  settings: BackdropSettings;
  initialKind: CreateNoteKind;
  activeFile: TFile | null;
}

export function openCreateNoteModal(opts: CreateNoteModalOptions): Promise<CreateNoteResult | null> {
  return new Promise((resolve) => {
    new CreateNoteModal(opts, resolve).open();
  });
}

class CreateNoteModal extends Modal {
  private readonly opts: CreateNoteModalOptions;
  private readonly finish: (result: CreateNoteResult | null) => void;
  private settled = false;
  private kind: CreateNoteKind;
  private world = "";
  private title = "";
  private slug = "";
  private slugTouched = false;
  private category = "";
  private customCategory = "";
  private categoryQuery = "";
  private titleInput!: HTMLInputElement;
  private slugInput: HTMLInputElement | null = null;
  private kindHost!: HTMLElement;
  private worldHost!: HTMLElement;
  private worldLabel!: HTMLElement;
  private wikiHost!: HTMLElement;
  private submitBtn!: HTMLButtonElement;

  constructor(opts: CreateNoteModalOptions, finish: (result: CreateNoteResult | null) => void) {
    super(opts.app);
    this.opts = opts;
    this.finish = finish;
    this.kind = opts.initialKind;
    this.world = this.defaultWorld();
    this.category = this.defaultCategory();
  }

  onOpen(): void {
    this.modalEl.addClass("bd-create-modal");
    this.setTitle("New article");
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("bd-create");

    this.titleInput = this.addField(contentEl, "Title", "text");
    this.titleInput.placeholder = "Article title";
    this.titleInput.addEventListener("input", () => {
      this.title = this.titleInput.value;
      this.syncSlugFromTitle();
      this.refreshSubmit();
    });

    contentEl.createDiv({ cls: "bd-create__heading", text: "What are you creating?" });
    this.kindHost = contentEl.createDiv({ cls: "bd-create__grid" });

    this.worldLabel = contentEl.createDiv({ cls: "bd-create__world" });
    contentEl.createDiv({ cls: "bd-create__heading", text: "World" });
    this.worldHost = contentEl.createDiv({ cls: "bd-create__grid" });

    this.wikiHost = contentEl.createDiv();

    const actions = contentEl.createDiv({ cls: "bd-create__actions" });
    const cancel = actions.createEl("button", { text: "Cancel", type: "button" });
    cancel.addEventListener("click", () => this.close());
    this.submitBtn = actions.createEl("button", { text: "Create", type: "button", cls: "mod-cta" });
    this.submitBtn.addEventListener("click", () => this.trySubmit());

    this.renderKind();
    this.renderWorlds();
    this.renderWikiFields();
    this.refreshSubmit();
    window.requestAnimationFrame(() => this.titleInput.focus());
  }

  onClose(): void {
    if (!this.settled) {
      this.settled = true;
      this.finish(null);
    }
  }

  private worlds() {
    return listSyncedWorlds(this.opts.settings, this.kind);
  }

  private defaultWorld(): string {
    const worlds = listSyncedWorlds(this.opts.settings, this.kind);
    const active = worldFromActive(this.opts.activeFile, this.opts.settings);
    return pickDefaultSyncedWorld(worlds, this.opts.settings, this.world || active);
  }

  private categories() {
    return listWorldCategoryOptions(this.app, this.opts.settings, this.world);
  }

  private defaultCategory(): string {
    return defaultCategorySlug(this.categories());
  }

  private addField(parent: HTMLElement, label: string, type: string): HTMLInputElement {
    const row = parent.createDiv({ cls: "bd-create__field" });
    row.createEl("label", { text: label, cls: "bd-create__label" });
    return row.createEl("input", { type, cls: "bd-create__input" });
  }

  private renderKind(): void {
    this.kindHost.empty();
    this.choiceCard(this.kindHost, "Wiki article", "A page in the world wiki.", this.kind === "wiki", () => {
      this.setKind("wiki");
    });
    this.choiceCard(this.kindHost, "Timeline event", "A point on the world timeline.", this.kind === "timeline", () => {
      this.setKind("timeline");
    });
  }

  private setKind(kind: CreateNoteKind): void {
    if (this.kind === kind) return;
    this.kind = kind;
    const worlds = this.worlds();
    if (!worlds.some((world) => world.slug === this.world)) {
      this.world = this.defaultWorld();
      this.category = this.defaultCategory();
      this.customCategory = "";
    }
    this.renderKind();
    this.renderWorlds();
    this.renderWikiFields();
    this.refreshSubmit();
  }

  private renderWorlds(): void {
    const worlds = this.worlds();
    this.worldLabel.empty();
    this.worldHost.empty();
    const heading = this.worldHost.previousElementSibling;
    if (heading instanceof HTMLElement) heading.toggle(worlds.length > 1);
    this.worldHost.toggle(worlds.length > 1);

    if (!worlds.length) {
      this.worldLabel.toggle(true);
      this.worldLabel.setText("Enable a world in Settings → BackDrop.");
      return;
    }
    if (worlds.length === 1) {
      const only = worlds[0];
      this.world = only.slug;
      this.worldLabel.toggle(true);
      const row = this.worldLabel.createDiv({ cls: "bd-create__field" });
      row.createEl("div", { text: "World", cls: "bd-create__label" });
      row.createEl("div", { text: syncedWorldLabel(only.slug, only.name), cls: "bd-create__value" });
      return;
    }
    this.worldLabel.toggle(false);
    for (const world of worlds) {
      const showSlug = !!world.name && world.name.toLowerCase() !== world.slug.toLowerCase();
      this.choiceCard(this.worldHost, world.name || world.slug, showSlug ? world.slug : "", this.world === world.slug, () => {
        this.world = world.slug;
        this.category = this.defaultCategory();
        this.customCategory = "";
        this.categoryQuery = "";
        this.renderWorlds();
        this.renderWikiFields();
        this.refreshSubmit();
      });
    }
  }

  private renderWikiFields(): void {
    this.wikiHost.empty();
    this.slugInput = null;
    if (this.kind !== "wiki") return;

    const slugRow = this.addField(this.wikiHost, "Slug", "text");
    this.slugInput = slugRow;
    slugRow.placeholder = "auto from title";
    slugRow.value = this.slug;
    slugRow.addEventListener("input", () => {
      this.slugTouched = true;
      const normalized = normalizeSlugInput(slugRow.value);
      this.slug = normalized;
      if (normalized !== slugRow.value) slugRow.value = normalized;
      this.refreshSubmit();
    });

    this.wikiHost.createDiv({ cls: "bd-create__heading", text: "Category" });
    const searchHost = this.wikiHost.createDiv();
    const cats = this.categories();
    if (cats.length > 8) {
      const search = this.addField(searchHost, "Find", "text");
      search.value = this.categoryQuery;
      search.placeholder = "Filter categories";
      search.addEventListener("input", () => {
        this.categoryQuery = search.value;
        this.renderCategoryCards(false);
      });
    }
    this.categoryGrid = this.wikiHost.createDiv({ cls: "bd-create__grid" });
    this.categoryCustomHost = this.wikiHost.createDiv();
    this.renderCategoryCards(false);
  }

  private categoryGrid!: HTMLElement;
  private categoryCustomHost!: HTMLElement;

  private renderCategoryCards(focusCustom: boolean): void {
    if (!this.categoryGrid || !this.categoryCustomHost) return;
    this.categoryGrid.empty();
    this.categoryCustomHost.empty();
    const cats = this.categories();
    if (!cats.length) this.category = NEW_CATEGORY;
    const query = this.categoryQuery.trim().toLowerCase();
    const visible = cats.filter((cat) => {
      if (!query) return true;
      return cat.name.toLowerCase().includes(query) || cat.slug.toLowerCase().includes(query);
    });
    let shown = query ? visible.slice(0, 24) : visible.slice(0, 8);
    if (!query && this.category !== NEW_CATEGORY && !shown.some((cat) => cat.slug === this.category)) {
      const selected = cats.find((cat) => cat.slug === this.category);
      if (selected) shown = [selected, ...shown].slice(0, 8);
    }
    for (const cat of shown) {
      const desc = cat.name !== cat.slug ? cat.slug : "";
      this.choiceCard(this.categoryGrid, cat.name, desc, this.category === cat.slug, () => {
        this.category = cat.slug;
        this.customCategory = "";
        this.renderCategoryCards(false);
        this.refreshSubmit();
      });
    }
    this.choiceCard(this.categoryGrid, "New category", "Type a name or slug", this.category === NEW_CATEGORY, () => {
      this.category = NEW_CATEGORY;
      this.renderCategoryCards(true);
      this.refreshSubmit();
    });
    if (this.category === NEW_CATEGORY) {
      const input = this.addField(this.categoryCustomHost, "Category", "text");
      input.value = this.customCategory;
      input.placeholder = "New category";
      input.addEventListener("input", () => {
        this.customCategory = input.value;
        this.refreshSubmit();
      });
      if (focusCustom) window.requestAnimationFrame(() => input.focus());
    }
  }

  private syncSlugFromTitle(): void {
    if (this.slugTouched || !this.slugInput) return;
    const next = this.title.trim() ? slugify(this.title) : "";
    this.slug = next;
    this.slugInput.value = next;
  }

  private choiceCard(parent: HTMLElement, title: string, desc: string, selected: boolean, onClick: () => void): void {
    const button = parent.createEl("button", { type: "button", cls: "bd-choice" });
    button.setAttr("aria-pressed", selected ? "true" : "false");
    if (selected) button.addClass("is-selected");
    button.createDiv({ cls: "bd-choice__title", text: title });
    if (desc) button.createDiv({ cls: "bd-choice__desc", text: desc });
    button.addEventListener("click", onClick);
  }

  private resolvedCategory(): string {
    if (this.kind !== "wiki") return "";
    if (this.category === NEW_CATEGORY) return this.customCategory.trim();
    return this.category.trim();
  }

  private validationError(): string | null {
    if (!this.title.trim()) return "Enter a title.";
    if (!this.worlds().some((world) => world.slug === this.world)) return "Choose a world.";
    if (this.kind === "wiki" && !this.resolvedCategory()) return "Choose a category.";
    return null;
  }

  private refreshSubmit(): void {
    const error = this.validationError();
    this.submitBtn.disabled = !!error;
    this.submitBtn.setText(this.kind === "wiki" ? "Create article" : "Create event");
    this.submitBtn.title = error || "";
  }

  private trySubmit(): void {
    if (this.validationError()) {
      this.refreshSubmit();
      return;
    }
    this.settled = true;
    this.finish({
      kind: this.kind,
      world: this.world,
      title: this.title.trim(),
      slug: this.kind === "wiki" ? (this.slug.trim() || slugify(this.title)) : "",
      category: this.resolvedCategory(),
    });
    this.close();
  }
}

function worldFromActive(file: TFile | null, settings: BackdropSettings): string {
  if (!file) return "";
  const root = settings.vaultRoot.replace(/\/+$/, "");
  if (file.path.startsWith(`${root}/`)) {
    return file.path.slice(root.length + 1).split("/")[0] || "";
  }
  return "";
}
