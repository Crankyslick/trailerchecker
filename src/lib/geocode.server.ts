/** Address → coordinates via OpenStreetMap Nominatim (free, ~1 req/s policy; called only on save). */
export type GeoPoint = { lat: number; lng: number; label: string };

export async function geocodeAddress(q: string): Promise<GeoPoint | null> {
  const query = q.replace(/\s+/g, " ").trim();
  if (query.length < 3) return null;
  const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=us&q=${encodeURIComponent(query)}`;
  const res = await fetch(url, {
    headers: { "User-Agent": "MeDoLogistics-TMS/1.0 (trailerchecker.lovable.app)", Accept: "application/json" },
  });
  if (!res.ok) {
    console.error("[geocode]", res.status, await res.text());
    return null;
  }
  const rows = (await res.json()) as { lat: string; lon: string; display_name: string }[];
  const r = rows[0];
  if (!r) return null;
  const lat = Number(r.lat);
  const lng = Number(r.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { lat, lng, label: r.display_name };
}
