/** Port of BackDrop client parseRegionRings — flat or multi-ring percent geometry. */

export interface RegionPoint {
  x_percent: number;
  y_percent: number;
}

export function isRegionMultiRingPoints(raw: unknown): boolean {
  if (!Array.isArray(raw) || raw.length === 0) return false;
  return Array.isArray(raw[0]);
}

/**
 * Normalize stored region geometry into exterior rings.
 * Accepts legacy flat `[{x,y},…]` or multi `[[{x,y},…], [{x,y},…]]`.
 */
export function parseRegionRings(region: {
  points?: unknown;
} | null | undefined): RegionPoint[][] {
  const raw = region?.points;
  let arr: unknown[] = [];
  if (Array.isArray(raw)) arr = raw;
  else if (typeof raw === "string") {
    try {
      const p = JSON.parse(raw);
      arr = Array.isArray(p) ? p : [];
    } catch {
      arr = [];
    }
  }
  if (!arr.length) return [];

  const asRing = (pts: unknown): RegionPoint[] =>
    (Array.isArray(pts) ? pts : [])
      .map((p) => {
        const o = p as { x_percent?: unknown; y_percent?: unknown } | null;
        return {
          x_percent: Number(o?.x_percent),
          y_percent: Number(o?.y_percent),
        };
      })
      .filter((p) => Number.isFinite(p.x_percent) && Number.isFinite(p.y_percent));

  if (isRegionMultiRingPoints(arr)) {
    return arr.map(asRing).filter((ring) => ring.length >= 3);
  }
  const single = asRing(arr);
  return single.length >= 3 ? [single] : [];
}

export function regionBelongsToLayer(
  region: { region_layer?: string | null; region_layer_key?: string | null },
  layerKey: string
): boolean {
  const want = String(layerKey || "").trim().toLowerCase();
  if (!want) return true;
  const got = String(region.region_layer_key || region.region_layer || "")
    .trim()
    .toLowerCase();
  // Unassigned regions stay off the tiered outline list (match site filter).
  if (!got) return false;
  return got === want;
}

function polygonRingAreaPercentSq(ring: RegionPoint[]): number {
  if (!ring || ring.length < 3) return 0;
  let sum = 0;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    sum += ring[i].x_percent * ring[j].y_percent - ring[j].x_percent * ring[i].y_percent;
  }
  return Math.abs(sum / 2);
}

/** Largest first (below), smallest last (on top) — nested region hover. */
export function sortRegionsForMapStack<T extends { points?: unknown; name?: string }>(
  regions: T[]
): T[] {
  if (!Array.isArray(regions) || regions.length < 2) return Array.isArray(regions) ? [...regions] : [];
  return [...regions].sort((a, b) => {
    const aa = parseRegionRings(a).reduce((s, ring) => s + polygonRingAreaPercentSq(ring), 0);
    const bb = parseRegionRings(b).reduce((s, ring) => s + polygonRingAreaPercentSq(ring), 0);
    if (bb !== aa) return bb - aa;
    return String(a.name || "").localeCompare(String(b.name || ""));
  });
}
