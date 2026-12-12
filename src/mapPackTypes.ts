export const MAP_PACK_FORMAT = "backdrop_map_pack_v1" as const;
export const MEDIA_SCHEME = "media://";

export interface MapPackAtlasPage {
  slug: string;
  name?: string;
  sort_order?: number;
  parent_slug?: string | null;
}

export interface MapPackRegionLayer {
  key: string;
  name?: string;
  sort_order?: number;
  is_active?: boolean;
  always_show_outlines?: boolean;
}

export interface MapPackMapLayer {
  atlas_slug: string;
  name: string;
  layer_order: number;
  layer_kind?: "image" | "labels";
  image_url?: string | null;
  labels?: unknown[];
  opacity?: number;
  is_visible?: boolean;
  frame_x_min?: number;
  frame_x_max?: number;
  frame_y_min?: number;
  frame_y_max?: number;
  region_layer_key?: string | null;
}

export interface MapPackPin {
  atlas_slug: string;
  name: string;
  x_percent: number;
  y_percent: number;
  lore_text?: string | null;
  icon_url?: string | null;
  hover_thumbnail_url?: string | null;
  pin_color?: string | null;
  linked_atlas_slug?: string | null;
  icon_emoji?: string | null;
  extra_marker?: unknown;
  pin_category?: string | null;
}

/** World default pin appearance (site viewer_pin_color / default_pin_*). */
export interface MapPackPinStyle {
  viewer_pin_color?: string | null;
  icon_url?: string | null;
  icon_emoji?: string | null;
  extra_marker?: unknown;
  pin_category_styles?: Record<string, unknown> | null;
}

export interface MapPackRegionPoint {
  x_percent: number;
  y_percent: number;
}

export interface MapPackRegion {
  atlas_slug: string;
  name: string;
  points: MapPackRegionPoint[];
  region_color?: string;
  region_layer?: string;
  region_layer_key?: string | null;
  lore_text?: string | null;
}

export interface MapPackJson {
  format: typeof MAP_PACK_FORMAT;
  world_slug?: string;
  exported_at?: string;
  atlas_page?: string;
  pin_style?: MapPackPinStyle | null;
  atlas_pages?: MapPackAtlasPage[];
  region_layers?: MapPackRegionLayer[];
  maps?: MapPackMapLayer[];
  pins?: MapPackPin[];
  regions?: MapPackRegion[];
}

export function isMapPackJson(value: unknown): value is MapPackJson {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (value as MapPackJson).format === MAP_PACK_FORMAT
  );
}

/** Vault path: `{vaultRoot}/{worldSlug}/map` */
export function mapPackFolder(vaultRoot: string, worldSlug: string): string {
  const root = String(vaultRoot || "BackDrop").replace(/\/+$/, "");
  return `${root}/${worldSlug}/map`;
}

export function mapPackJsonPath(vaultRoot: string, worldSlug: string): string {
  return `${mapPackFolder(vaultRoot, worldSlug)}/pack.json`;
}
