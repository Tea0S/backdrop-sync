import {
  App,
  ButtonComponent,
  PluginSettingTab,
  SecretComponent,
  Setting,
  ToggleComponent,
  type SettingDefinitionItem,
} from "obsidian";
import type BackdropPlugin from "../main";
import { noticeError } from "./api";
import type { ObsidianWorldSummary } from "./types";
import {
  applyWorldChecklist,
  mergeDiscoveredWorlds,
  selectionForWorld,
} from "./syncSelection";

export class BackdropSettingTab extends PluginSettingTab {
  plugin: BackdropPlugin;
  private worlds: ObsidianWorldSummary[] | null = null;
  private worldsLoading = false;
  private worldsError = "";
  private checklistState: Record<
    string,
    { syncWiki: boolean; syncTimeline: boolean; syncMap: boolean }
  > = {};

  constructor(app: App, plugin: BackdropPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      {
        name: "API base URL",
        desc: "Usually https://api.backdrop.quest",
        aliases: ["endpoint", "server"],
        control: {
          type: "text",
          key: "apiBaseUrl",
          placeholder: "https://api.backdrop.quest",
        },
      },
      {
        name: "API key",
        desc: "Saved in the Obsidian keychain. Create a bd_… key on the BackDrop dashboard (Obsidian API keys), or pick a secret you already saved.",
        aliases: ["token", "auth", "password", "keychain", "secret"],
        render: (setting) => {
          this.mountApiKeySetting(setting);
        },
      },
      {
        name: "Vault folder",
        desc: "Root folder for synced notes",
        aliases: ["path", "directory"],
        control: {
          type: "text",
          key: "vaultRoot",
          placeholder: "BackDrop",
        },
      },
      {
        type: "group",
        heading: "Worlds to sync",
        items: [
          {
            name: "Select worlds",
            desc: this.plugin.settings.syncWorldsConfigured
              ? "Pull uses the worlds and facets enabled below. Map downloads into the vault file tree (world/map/)."
              : "Refresh loads editable worlds (wiki + timeline on by default; Map is opt-in). Toggle any option to lock an explicit list for pull.",
            aliases: ["wiki", "timeline", "map", "checklist", "worlds"],
            render: (setting) => {
              this.renderWorldsSection(setting);
            },
          },
        ],
      },
      {
        name: "Pull on startup",
        desc: "Automatically pull when the app loads (requires API key).",
        aliases: ["autoload", "auto pull"],
        control: {
          type: "toggle",
          key: "pullOnStartup",
        },
      },
      {
        type: "group",
        heading: "Offline map",
        items: [
          {
            name: "World map in Obsidian",
            desc: "Turn on Map for a world above so Pull downloads layers and pins into BackDrop/<world>/map/ (visible in the file tree). Open map still works anytime. Restore a vault backup on the website (World Builder → Access).",
            aliases: ["map", "leaflet", "pins", "layers", "offline"],
            render: (setting) => {
              this.renderMapHelp(setting);
            },
          },
        ],
      },
    ];
  }

  private renderMapHelp(setting: Setting): void {
    setting.controlEl.empty();
    const host = setting.controlEl.createDiv({ cls: "bd-map-settings-actions" });
    new ButtonComponent(host)
      .setButtonText("Open map")
      .setCta()
      .onClick(() => {
        void import("./mapUi").then(({ openMapSimple }) => openMapSimple(this.plugin));
      });
    new ButtonComponent(host)
      .setButtonText("Refresh from BackDrop")
      .onClick(() => {
        void import("./mapUi").then(({ openMapSimple }) =>
          openMapSimple(this.plugin, { forceDownload: true, forcePick: true })
        );
      });
  }

  private mountApiKeySetting(setting: Setting): void {
    setting.addComponent((el) => {
      const field = new SecretComponent(this.app, el);
      const current = this.plugin.settings.apiKey || "";
      if (current) field.setValue(current);
      field.onChange((value) => {
        void this.onApiKeySecretChanged(value ?? "");
      });
      return field;
    });
  }

  private async onApiKeySecretChanged(secretId: string): Promise<void> {
    const nextId = secretId.trim();
    if (nextId === (this.plugin.settings.apiKey || "").trim()) return;
    this.plugin.settings.apiKey = nextId;
    await this.plugin.saveSettings();
    this.worlds = null;
    this.worldsError = "";
    this.update();
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    let next: unknown = value;
    if (typeof value === "string") {
      if (key === "apiBaseUrl") next = value.trim();
      else if (key === "vaultRoot") next = value.trim() || "BackDrop";
    }
    await Promise.resolve(super.setControlValue(key, next));
  }

  private renderWorldsSection(setting: Setting): void {
    // update() re-invokes custom render without clearing prior DOM — replace, don't append.
    setting.setClass("bd-world-settings");
    setting.controlEl.empty();
    setting.settingEl.querySelectorAll(".bd-world-settings-host").forEach((el) => el.remove());

    const host = setting.controlEl.createDiv({ cls: "bd-world-settings-host" });

    const hasKey = Boolean(this.plugin.getApiKey());
    if (!hasKey) {
      host.createEl("p", {
        text: "Set an API key above to load editable worlds.",
        cls: "setting-item-description",
      });
      return;
    }

    const toolbar = host.createDiv({ cls: "bd-world-settings-toolbar" });
    new ButtonComponent(toolbar)
      .setButtonText(this.worldsLoading ? "Loading…" : "Refresh")
      .setDisabled(this.worldsLoading)
      .onClick(() => {
        void this.loadWorlds(true);
      });

    if (this.worldsLoading && !this.worlds) {
      host.createEl("p", {
        text: "Loading worlds…",
        cls: "setting-item-description",
      });
      return;
    }

    if (this.worldsError) {
      host.createEl("p", {
        text: this.worldsError,
        cls: "bd-settings-error",
      });
      return;
    }

    if (!this.worlds) {
      void this.loadWorlds(false);
      host.createEl("p", {
        text: "Loading worlds…",
        cls: "setting-item-description",
      });
      return;
    }

    if (!this.worlds.length) {
      host.createEl("p", {
        text: "No editable worlds for this API key.",
        cls: "setting-item-description",
      });
      return;
    }

    const list = host.createDiv({ cls: "bd-world-checklist" });
    const header = list.createDiv({ cls: "bd-world-checklist__header" });
    header.createSpan({ text: "World", cls: "bd-world-checklist__col-world" });
    header.createSpan({ text: "Wiki", cls: "bd-world-checklist__col-facet" });
    header.createSpan({ text: "Timeline", cls: "bd-world-checklist__col-facet" });
    header.createSpan({ text: "Map", cls: "bd-world-checklist__col-facet" });

    for (const world of this.worlds) {
      this.renderWorldRow(list, world);
    }
  }

  private renderWorldRow(parent: HTMLElement, world: ObsidianWorldSummary): void {
    const state = this.checklistState[world.slug] || selectionForWorld(this.plugin.settings, world);
    this.checklistState[world.slug] = {
      syncWiki: state.syncWiki,
      syncTimeline: state.syncTimeline,
      syncMap: Boolean(state.syncMap),
    };

    const row = parent.createDiv({ cls: "bd-world-row" });
    const info = row.createDiv({ cls: "bd-world-row__info" });
    info.createDiv({
      text: world.name,
      cls: "bd-world-row__title",
    });
    info.createDiv({
      text: world.slug,
      cls: "bd-world-row__slug",
    });

    this.addFacetToggle(row, "Wiki", world.can_edit_wiki, state.syncWiki && world.can_edit_wiki, async (value) => {
      this.checklistState[world.slug] = {
        ...this.checklistState[world.slug],
        syncWiki: value,
      };
      await this.persistChecklist();
    });

    this.addFacetToggle(
      row,
      "Timeline",
      world.can_edit_timeline,
      state.syncTimeline && world.can_edit_timeline,
      async (value) => {
        this.checklistState[world.slug] = {
          ...this.checklistState[world.slug],
          syncTimeline: value,
        };
        await this.persistChecklist();
      }
    );

    this.addFacetToggle(row, "Map", true, Boolean(state.syncMap), async (value) => {
      this.checklistState[world.slug] = {
        ...this.checklistState[world.slug],
        syncMap: value,
      };
      await this.persistChecklist();
    });
  }

  private addFacetToggle(
    parent: HTMLElement,
    label: string,
    canEdit: boolean,
    checked: boolean,
    onChange: (value: boolean) => void | Promise<void>
  ): void {
    const cell = parent.createDiv({ cls: "bd-world-facet" });
    cell.setAttr("aria-label", label);
    if (!canEdit) cell.addClass("is-disabled");
    const toggle = new ToggleComponent(cell);
    toggle.setValue(checked);
    toggle.setDisabled(!canEdit);
    toggle.setTooltip(canEdit ? label : `No ${label.toLowerCase()} edit access`);
    toggle.onChange((value) => {
      void onChange(value);
    });
  }

  private async persistChecklist(): Promise<void> {
    if (!this.worlds) return;
    const wasConfigured = this.plugin.settings.syncWorldsConfigured;
    applyWorldChecklist(this.plugin.settings, this.worlds, this.checklistState);
    await this.plugin.saveSettings();
    // Refresh once when switching from implicit-all to explicit list (updates header desc).
    if (!wasConfigured) this.update();
  }

  private async loadWorlds(force: boolean): Promise<void> {
    if (this.worldsLoading) return;
    if (this.worlds && !force) return;
    this.worldsLoading = true;
    this.worldsError = "";
    this.update();
    try {
      const res = await this.plugin.client.worlds();
      this.worlds = res.worlds || [];
      if (mergeDiscoveredWorlds(this.plugin.settings, this.worlds)) {
        await this.plugin.saveSettings();
      }
      this.checklistState = {};
      for (const world of this.worlds) {
        this.checklistState[world.slug] = selectionForWorld(this.plugin.settings, world);
      }
    } catch (e) {
      this.worlds = null;
      this.worldsError = e instanceof Error ? e.message : String(e);
      noticeError(e, "Load worlds");
    } finally {
      this.worldsLoading = false;
      this.update();
    }
  }
}
