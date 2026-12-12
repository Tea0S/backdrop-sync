declare module "leaflet-extra-markers" {
  import type { Icon as LeafletIcon, IconOptions } from "leaflet";

  export interface ExtraMarkerOptions extends Partial<IconOptions> {
    svg?: unknown;
    accentColor?: string;
    color?: string;
    contentColor?: string;
    content?: string | number | HTMLElement | SVGElement | Node;
    contentStyle?: Record<string, string>;
    origin?: "bottom" | "center" | string;
    rootStyle?: Record<string, string>;
    rootClass?: string;
    scale?: number;
    shadow?: "cast" | "drop" | "ellipse" | "none" | string;
    shadowStyle?: Record<string, string>;
    svgStyle?: Record<string, string>;
  }

  export class Icon extends LeafletIcon {
    constructor(options?: ExtraMarkerOptions);
  }

  /** Marker SVG shapes are also named exports (e.g. ChipStarBorder2). */
  const _shapes: { [key: string]: unknown };
  export default _shapes;
}
