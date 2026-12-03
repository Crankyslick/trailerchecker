/** Geometry, ETA and automatic arrival/departure detection. Pure functions. */

export type LatLng = { lat: number; lng: number };
const R_MI = 3958.7613;
const rad = (d: number) => (d * Math.PI) / 180;

export function haversineMiles(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat),
    dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R_MI * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Straight-line distance is shorter than the road; typical US circuity ~1.25. */
export const ROAD_FACTOR = 1.25;

/**
 * ETA from current position. Speed: recent average moving speed if known, else
 * `fallbackMph`. Returns null when position or destination is missing. With `hos`
 * the ETA includes mandatory rest if drive time exceeds what the driver has left.
 */
export function estimateEta(input: {
  from: LatLng | null;
  to: LatLng | null;
  now: string;
  avgMph?: number | null;
  fallbackMph?: number;
  hosDriveRemainingMin?: number | null;
}): { eta: string; roadMiles: number; driveMinutes: number; includesRest: boolean } | null {
  if (!input.from || !input.to) return null;
  const roadMiles = haversineMiles(input.from, input.to) * ROAD_FACTOR;
  const mph =
    input.avgMph && input.avgMph >= 15 ? Math.min(input.avgMph, 65) : (input.fallbackMph ?? 50);
  const driveMinutes = (roadMiles / mph) * 60;
  let total = driveMinutes;
  let rest = false;
  const left = input.hosDriveRemainingMin;
  if (left !== null && left !== undefined && driveMinutes > left) {
    // Each further 11h of driving needs a 10h reset.
    const over = driveMinutes - Math.max(0, left);
    total += 600 * Math.ceil(over / 660);
    rest = true;
  }
  return {
    eta: new Date(new Date(input.now).getTime() + total * 60_000).toISOString(),
    roadMiles: Math.round(roadMiles * 10) / 10,
    driveMinutes: Math.round(driveMinutes),
    includesRest: rest,
  };
}

export type Fence = { id: string; center: LatLng; radiusM: number };
export type OpenVisit = { id: string; geofence_id: string; arrived_at: string };
export type Ping = { at: string; position: LatLng; speedMph: number | null };

export function insideFence(p: LatLng, f: Fence): boolean {
  return haversineMiles(p, f.center) * 1609.344 <= f.radiusM;
}

/**
 * Compare one new ping with the visits currently open for this asset and decide
 * which to open or close. Departure needs the asset to be OUTSIDE the fence plus a
 * 10% hysteresis margin so GPS jitter on the boundary doesn't flap.
 */
export function detectTransitions(
  ping: Ping,
  fences: Fence[],
  open: OpenVisit[],
): {
  arrivals: { geofence_id: string; at: string }[];
  departures: { visit_id: string; at: string }[];
} {
  const arrivals: { geofence_id: string; at: string }[] = [];
  const departures: { visit_id: string; at: string }[] = [];
  for (const f of fences) {
    const dM = haversineMiles(ping.position, f.center) * 1609.344;
    const visit = open.find((v) => v.geofence_id === f.id);
    if (!visit && dM <= f.radiusM) arrivals.push({ geofence_id: f.id, at: ping.at });
    if (visit && dM > f.radiusM * 1.1) departures.push({ visit_id: visit.id, at: ping.at });
  }
  return { arrivals, departures };
}
