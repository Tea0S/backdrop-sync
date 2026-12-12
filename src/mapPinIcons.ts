import L from "leaflet";
import { Icon as ExtraMarkerIcon } from "leaflet-extra-markers";
import * as ExtraMarkersPkg from "leaflet-extra-markers";
import type { MapPackPin, MapPackPinStyle } from "./mapPackTypes";

function escapeHtml(s: string): string {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

export function normalizeHexColor(hex: unknown, fallback = "#C8A84B"): string {
  if (hex == null || typeof hex !== "string" || !String(hex).trim()) return fallback;
  const h = hex.startsWith("#") ? hex : `#${hex}`;
  return /^#[0-9A-Fa-f]{6}$/.test(h) ? h : fallback;
}

export function makeDotIcon(color: string): L.DivIcon {
  const safe = escapeHtml(color || "#c9a227");
  return L.divIcon({
    className: "bd-map-pin",
    html: `<span class="bd-map-pin-dot" style="background:${safe}"></span>`,
    iconSize: [18, 18],
    iconAnchor: [9, 9],
    popupAnchor: [0, -10],
  });
}

export function emojiPinDivIcon(emoji: string, _colorHex: string): L.DivIcon {
  const size = 28;
  const half = size / 2;
  const safe = escapeHtml(emoji);
  const fontPx = Math.max(16, Math.floor(size * 0.78));
  const html = `<div class="bd-pin-emoji-inner" style="width:${size}px;height:${size}px;display:flex;align-items:center;justify-content:center;font-size:${fontPx}px;line-height:1;box-sizing:border-box;text-shadow:0 0 2px #fffcf7,0 0 5px #fffcf7,0 1px 2px rgba(10,14,26,0.5);">${safe}</div>`;
  return L.divIcon({
    className: "bd-map-pin bd-map-pin--emoji",
    html,
    iconSize: [size, size],
    iconAnchor: [half, half],
    popupAnchor: [0, -14],
  });
}

export function rawCustomPinIcon(imageUrl: string): L.Icon {
  return L.icon({
    iconUrl: imageUrl,
    iconSize: [28, 28],
    iconAnchor: [14, 28],
    popupAnchor: [0, -22],
    className: "bd-map-pin-img",
  });
}

type ExtraMarkerShape = {
  svgKey: string;
  accentColor?: string | null;
  contentColor?: string | null;
  scale?: number;
  shadow?: string;
  origin?: string | null;
  innerContent?: string | null;
};

type CategoryStyle = {
  pin_color?: string | null;
  mode?: string;
  icon_url?: string | null;
  icon_emoji?: string | null;
  extra_marker?: unknown;
};

function markerSvg(svgKey: string): unknown {
  const pkg = ExtraMarkersPkg as Record<string, unknown>;
  if (pkg[svgKey] != null) return pkg[svgKey];
  const def = pkg.default as Record<string, unknown> | undefined;
  if (def && def[svgKey] != null) return def[svgKey];
  return null;
}

export function normalizeExtraMarker(raw: unknown): ExtraMarkerShape | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const svgKey = typeof o.svgKey === "string" ? o.svgKey.trim() : "";
  if (!svgKey || !markerSvg(svgKey)) return null;
  let scale = 1;
  if (typeof o.scale === "number" && Number.isFinite(o.scale)) scale = clamp(o.scale, 0.35, 2.5);
  else if (typeof o.scale === "string" && Number.isFinite(Number(o.scale))) {
    scale = clamp(Number(o.scale), 0.35, 2.5);
  }
  const shadow =
    o.shadow === "cast" || o.shadow === "drop" || o.shadow === "ellipse" || o.shadow === "none"
      ? o.shadow
      : "cast";
  const origin = o.origin === "bottom" || o.origin === "center" ? o.origin : null;
  let innerContent: string | null = null;
  if (typeof o.innerContent === "string" && o.innerContent.trim() && !/[<>]/.test(o.innerContent)) {
    innerContent = o.innerContent.trim().slice(0, 8);
  }
  return {
    svgKey,
    accentColor: typeof o.accentColor === "string" ? o.accentColor : null,
    contentColor: typeof o.contentColor === "string" ? o.contentColor : null,
    scale,
    shadow,
    origin,
    innerContent,
  };
}

export function buildExtraMarkerIcon(
  em: ExtraMarkerShape,
  pin: { icon_emoji?: string | null },
  colorHex: string
): L.Icon | null {
  const Svg = markerSvg(em.svgKey);
  if (!Svg) return null;
  let content: string | undefined;
  if (em.innerContent) content = em.innerContent;
  else if (pin.icon_emoji && String(pin.icon_emoji).trim()) content = String(pin.icon_emoji).trim();

  const autoOrigin = String(em.svgKey).startsWith("Point") ? "center" : "bottom";
  const origin = em.origin === "bottom" || em.origin === "center" ? em.origin : autoOrigin;

  try {
    return new ExtraMarkerIcon({
      svg: Svg as never,
      color: colorHex || "#C8A84B",
      accentColor: em.accentColor || "#f0ead6",
      contentColor: em.contentColor || "#ffffff",
      content,
      scale: em.scale ?? 1,
      shadow: (em.shadow as "cast") || "cast",
      origin,
      rootClass: "backdrop-extra-marker",
    });
  } catch {
    return null;
  }
}

function pinHasCustomAppearance(pin: MapPackPin): boolean {
  if (pin.icon_url && String(pin.icon_url).trim()) return true;
  if (normalizeExtraMarker(pin.extra_marker)) return true;
  if (pin.icon_emoji && String(pin.icon_emoji).trim()) return true;
  return false;
}

function lookupCategoryStyle(
  styles: Record<string, unknown> | null | undefined,
  category: string | null | undefined
): CategoryStyle | null {
  const want = String(category || "")
    .trim()
    .toLowerCase();
  if (!want || !styles || typeof styles !== "object") return null;
  for (const [k, v] of Object.entries(styles)) {
    if (String(k).trim().toLowerCase() === want && v && typeof v === "object" && !Array.isArray(v)) {
      return v as CategoryStyle;
    }
  }
  return null;
}

/**
 * Apply pack `pin_style` (world + category defaults) like the site's mergeWorldDefaultPinAppearance.
 */
export function mergePackPinStyle(pin: MapPackPin, style?: MapPackPinStyle | null): MapPackPin {
  if (!pin) return pin;
  if (!style) return pin;

  const catStyle = lookupCategoryStyle(style.pin_category_styles || undefined, pin.pin_category);

  let pin_color = pin.pin_color;
  if ((pin_color == null || String(pin_color).trim() === "") && catStyle?.pin_color) {
    pin_color = catStyle.pin_color;
  }
  if ((pin_color == null || String(pin_color).trim() === "") && style.viewer_pin_color) {
    pin_color = style.viewer_pin_color;
  }

  if (pinHasCustomAppearance(pin)) {
    return pin_color !== pin.pin_color ? { ...pin, pin_color } : pin;
  }

  const catMode = String(catStyle?.mode || "inherit").toLowerCase();
  if (catMode === "dot") {
    return {
      ...pin,
      pin_color,
      icon_url: null,
      icon_emoji: null,
      extra_marker: null,
    };
  }
  if (catMode === "emoji" || catMode === "image" || catMode === "vector") {
    const cUrl = catStyle?.icon_url && String(catStyle.icon_url).trim();
    const cEm = catStyle?.icon_emoji && String(catStyle.icon_emoji).trim();
    const cExtra = normalizeExtraMarker(catStyle?.extra_marker);
    return {
      ...pin,
      pin_color,
      icon_url: catMode === "image" ? cUrl || null : null,
      icon_emoji: catMode === "emoji" || catMode === "vector" ? cEm || null : null,
      extra_marker: catMode === "vector" && cExtra ? catStyle?.extra_marker : null,
    };
  }

  const wUrl = style.icon_url && String(style.icon_url).trim();
  const wEm = style.icon_emoji && String(style.icon_emoji).trim();
  const wExtra = normalizeExtraMarker(style.extra_marker);

  if (!wUrl && !wEm && !wExtra) {
    return pin_color !== pin.pin_color ? { ...pin, pin_color } : pin;
  }

  return {
    ...pin,
    pin_color,
    icon_url: wUrl || null,
    icon_emoji: wEm || null,
    extra_marker: wExtra ? style.extra_marker : null,
  };
}

/** Match site pin icon precedence: icon_url → extra_marker → emoji → dot. */
export function resolvePinIcon(opts: {
  color: string;
  iconUrl?: string | null;
  emoji?: string | null;
  extraMarker?: unknown;
}): L.Icon | L.DivIcon {
  const { color, iconUrl, emoji, extraMarker } = opts;
  if (iconUrl) return rawCustomPinIcon(iconUrl);
  const em = normalizeExtraMarker(extraMarker);
  if (em) {
    const built = buildExtraMarkerIcon(em, { icon_emoji: emoji }, color);
    if (built) return built;
  }
  if (emoji && String(emoji).trim()) return emojiPinDivIcon(String(emoji).trim(), color);
  return makeDotIcon(color);
}
