/** Match BackDrop client CRS.Simple mapping (percent → lat/lng). */

export const MAP_HEIGHT = 100;

export function percentToLatLng(
  xPercent: number,
  yPercent: number,
  widthOverHeight = 1
): [number, number] {
  const lngSpan = MAP_HEIGHT * widthOverHeight;
  return [MAP_HEIGHT - yPercent, (xPercent / 100) * lngSpan];
}

export function imageOverlayBounds(widthOverHeight = 1): [[number, number], [number, number]] {
  const lngSpan = MAP_HEIGHT * widthOverHeight;
  // southWest, northEast in CRS.Simple (lat = y inverted)
  return [
    [0, 0],
    [MAP_HEIGHT, lngSpan],
  ];
}
