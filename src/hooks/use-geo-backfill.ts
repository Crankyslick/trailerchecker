import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { geocode } from "@/lib/geocode.functions";

/** Geocode addresses one by one (the free geocoder allows about one lookup a second). */
export function useGeoBackfill() {
  const run = useServerFn(geocode);
  const [busy, setBusy] = useState<{ done: number; total: number } | null>(null);
  async function backfill(
    jobs: { address: string; save: (lat: number, lng: number) => PromiseLike<unknown> }[],
  ): Promise<{ found: number; missed: number }> {
    let found = 0;
    let missed = 0;
    setBusy({ done: 0, total: jobs.length });
    for (const [i, j] of jobs.entries()) {
      try {
        const r = await run({ data: { address: j.address } });
        if (r.ok) {
          await j.save(r.lat, r.lng);
          found++;
        } else missed++;
      } catch {
        missed++;
      }
      setBusy({ done: i + 1, total: jobs.length });
      if (i < jobs.length - 1) await new Promise((res) => setTimeout(res, 1100));
    }
    setBusy(null);
    return { found, missed };
  }
  return { backfill, busy };
}
