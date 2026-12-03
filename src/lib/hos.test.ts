import { describe, expect, it } from "vitest";
import { computeHos, hosAvailability, fmtMinutes, type DutySegment } from "./hos";

const t = (h: number) => new Date(Date.UTC(2026, 11, 1, 0, 0) + h * 3_600_000).toISOString();
const seg = (status: DutySegment["status"], a: number, b: number | null): DutySegment => ({
  status,
  started_at: t(a),
  ended_at: b === null ? null : t(b),
});

describe("computeHos", () => {
  it("fresh driver after 10h off has full clocks", () => {
    const c = computeHos([seg("OFF_DUTY", -12, null)], t(0));
    expect(c).toMatchObject({
      drive_remaining_min: 660,
      shift_remaining_min: 840,
      break_due_in_min: 480,
      violations: [],
    });
  });
  it("tracks drive, shift and break after 5h driving", () => {
    const c = computeHos(
      [seg("OFF_DUTY", -12, 0), seg("ON_DUTY", 0, 1), seg("DRIVING", 1, null)],
      t(6),
    );
    expect(c.duty_status).toBe("DRIVING");
    expect(c.drive_remaining_min).toBe(660 - 300);
    expect(c.shift_remaining_min).toBe(840 - 360);
    expect(c.break_due_in_min).toBe(480 - 300);
  });
  it("a 30-minute non-driving break resets the 8h break clock but not the 11h", () => {
    const segs = [
      seg("OFF_DUTY", -12, 0),
      seg("DRIVING", 0, 4),
      seg("ON_DUTY", 4, 4.5),
      seg("DRIVING", 4.5, null),
    ];
    const c = computeHos(segs, t(6.5));
    expect(c.break_due_in_min).toBe(480 - 120);
    expect(c.drive_remaining_min).toBe(660 - 360);
  });
  it("14h window does not pause during off-duty inside the shift", () => {
    const c = computeHos(
      [seg("OFF_DUTY", -12, 0), seg("DRIVING", 0, 4), seg("OFF_DUTY", 4, 9)],
      t(9),
    );
    expect(c.shift_remaining_min).toBe(5 * 60);
    expect(c.drive_remaining_min).toBe(300); // limited by the window, not the 7h of driving left
  });
  it("10h off (split across off+sleeper) resets", () => {
    const c = computeHos(
      [seg("DRIVING", -20, -9), seg("OFF_DUTY", -9, -4), seg("SLEEPER", -4, 1)],
      t(1),
    );
    expect(c.drive_remaining_min).toBe(660);
    expect(c.shift_started_at).toBeNull();
  });
  it("flags driving past 11h and past the break", () => {
    const c = computeHos([seg("OFF_DUTY", -12, 0), seg("DRIVING", 0, null)], t(11.5));
    expect(c.violations).toEqual(
      expect.arrayContaining(["Driving past the 11-hour limit", "30-minute break overdue"]),
    );
    expect(c.drive_remaining_min).toBe(0);
  });
  it("70/8 cycle counts rolling on-duty hours and 34h restart clears it", () => {
    const work = [] as DutySegment[];
    for (let d = 8; d >= 1; d--)
      work.push(seg("OFF_DUTY", -24 * d - 12, -24 * d), seg("ON_DUTY", -24 * d, -24 * d + 9));
    const c = computeHos([...work, seg("OFF_DUTY", -12, null)], t(0));
    expect(c.cycle_remaining_min).toBeLessThan(70 * 60);
    const restarted = computeHos(
      [seg("ON_DUTY", -100, -60), seg("OFF_DUTY", -60, null)],
      t(0),
      "70_8",
    );
    expect(restarted.cycle_remaining_min).toBe(70 * 60);
  });
  it("60/7 has a smaller limit", () => {
    expect(computeHos([seg("OFF_DUTY", -12, null)], t(0), "60_7").cycle_remaining_min).toBe(3600);
  });
  it("empty log means available, off duty", () => {
    expect(computeHos([], t(0)).duty_status).toBe("OFF_DUTY");
  });
});

describe("hosAvailability", () => {
  it("grades by the tightest clock", () => {
    expect(
      hosAvailability(
        { drive_remaining_min: 600, shift_remaining_min: 700, cycle_remaining_min: 3000 },
        300,
      ),
    ).toBe("AVAILABLE");
    expect(
      hosAvailability(
        { drive_remaining_min: 600, shift_remaining_min: 120, cycle_remaining_min: 3000 },
        300,
      ),
    ).toBe("LIMITED");
    expect(
      hosAvailability({
        drive_remaining_min: 0,
        shift_remaining_min: 120,
        cycle_remaining_min: 3000,
      }),
    ).toBe("NOT_AVAILABLE");
  });
  it("formats minutes", () => {
    expect(fmtMinutes(125)).toBe("2:05");
    expect(fmtMinutes(null)).toBe("—");
  });
});
