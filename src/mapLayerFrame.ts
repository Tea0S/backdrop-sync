import { percentToLatLng } from "./mapCoords";

export interface LayerFrame {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

export function getLayerFrame(layer: {
  frame_x_min?: number | null;
  frame_x_max?: number | null;
  frame_y_min?: number | null;
  frame_y_max?: number | null;
}): LayerFrame {
  return {
    xMin: layer?.frame_x_min != null ? Number(layer.frame_x_min) : 0,
    xMax: layer?.frame_x_max != null ? Number(layer.frame_x_max) : 100,
    yMin: layer?.frame_y_min != null ? Number(layer.frame_y_min) : 0,
    yMax: layer?.frame_y_max != null ? Number(layer.frame_y_max) : 100,
  };
}

/** Leaflet CRS.Simple bounds [[southWest], [northEast]] for an ImageOverlay frame. */
export function frameToLeafletBounds(
  frame: LayerFrame,
  widthOverHeight: number
): [[number, number], [number, number]] {
  const pBL = percentToLatLng(frame.xMin, frame.yMin, widthOverHeight);
  const pTR = percentToLatLng(frame.xMax, frame.yMax, widthOverHeight);
  const lats = [pBL[0], pTR[0]];
  const lngs = [pBL[1], pTR[1]];
  return [
    [Math.min(...lats), Math.min(...lngs)],
    [Math.max(...lats), Math.max(...lngs)],
  ];
}
