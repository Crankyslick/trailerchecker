import { describe, expect, it } from "vitest";
import { detectTransitions, estimateEta, haversineMiles, insideFence } from "./eta";

const NYC = { lat: 40.7128, lng: -74.006 },
  PHL = { lat: 39.9526, lng: -75.1652 };
describe("haversine", () => {
  it("NYC–Philadelphia ≈ 80 mi", () => {
    const d = haversineMiles(NYC, PHL);
    expect(d).toBeGreaterThan(75);
    expect(d).toBeLessThan(85);
  });
});
describe("estimateEta", () => {
  it("returns null without coordinates", () =>
    expect(estimateEta({ from: null, to: PHL, now: "2026-12-01T00:00:00Z" })).toBeNull());
  it("uses speed and road factor", () => {
    const e = estimateEta({ from: NYC, to: PHL, now: "2026-12-01T00:00:00Z", avgMph: 50 })!;
    expect(e.roadMiles).toBeGreaterThan(95);
    expect(e.driveMinutes).toBeGreaterThan(110);
    expect(e.includesRest).toBe(false);
  });
  it("adds a 10h reset when HOS drive time is short", () => {
    const a = estimateEta({ from: NYC, to: PHL, now: "2026-12-01T00:00:00Z", avgMph: 50 })!;
    const b = estimateEta({
      from: NYC,
      to: PHL,
      now: "2026-12-01T00:00:00Z",
      avgMph: 50,
      hosDriveRemainingMin: 30,
    })!;
    expect(b.includesRest).toBe(true);
    expect(new Date(b.eta).getTime() - new Date(a.eta).getTime()).toBe(600 * 60_000);
  });
});
describe("detectTransitions", () => {
  const fence = { id: "F", center: NYC, radiusM: 500 };
  it("arrives, ignores jitter on the edge, departs beyond 110%", () => {
    expect(insideFence(NYC, fence)).toBe(true);
    const arrive = detectTransitions({ at: "t1", position: NYC, speedMph: 3 }, [fence], []);
    expect(arrive.arrivals).toHaveLength(1);
    const open = [{ id: "V", geofence_id: "F", arrived_at: "t1" }];
    const edge = { lat: NYC.lat + 0.0047, lng: NYC.lng }; // ~520 m, inside the hysteresis band
    expect(
      detectTransitions({ at: "t2", position: edge, speedMph: 5 }, [fence], open).departures,
    ).toHaveLength(0);
    const far = { lat: NYC.lat + 0.02, lng: NYC.lng };
    expect(
      detectTransitions({ at: "t3", position: far, speedMph: 30 }, [fence], open).departures,
    ).toEqual([{ visit_id: "V", at: "t3" }]);
  });
  it("does not re-arrive while a visit is open", () => {
    expect(
      detectTransitions(
        { at: "t", position: NYC, speedMph: 0 },
        [fence],
        [{ id: "V", geofence_id: "F", arrived_at: "t0" }],
      ).arrivals,
    ).toHaveLength(0);
  });
});
