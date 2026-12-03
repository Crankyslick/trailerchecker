import { describe, expect, it } from "vitest";
import {
  accruedCharge,
  addDays,
  chargeAlerts,
  dayDiff,
  diffAvailability,
  isValidContainerNumber,
  lfdStatus,
  perDiemFreeThrough,
  validateAppointment,
  type Availability,
  type Restriction,
} from "./terminal";

const avail = (o: Partial<Availability> = {}): Availability => ({
  container_number: "MSKU0000000",
  available: true,
  holds: [],
  vessel_arrived_at: null,
  discharged_at: null,
  last_free_day: null,
  vessel_eta: null,
  ...o,
});

describe("lfdStatus", () => {
  it("grades days left", () => {
    expect(lfdStatus("2026-12-10", "2026-12-01", false).level).toBe("OK");
    expect(lfdStatus("2026-12-03", "2026-12-01", false).level).toBe("WARNING");
    expect(lfdStatus("2026-12-02", "2026-12-01", false).level).toBe("URGENT");
    expect(lfdStatus("2026-12-01", "2026-12-01", false).level).toBe("TODAY");
    expect(lfdStatus("2026-11-30", "2026-12-01", false).level).toBe("OVERDUE");
    expect(lfdStatus("2026-11-30", "2026-12-01", true).level).toBe("NONE");
  });
  it("handles month/year rollover", () => {
    expect(dayDiff("2026-12-30", "2027-01-02")).toBe(3);
    expect(addDays("2026-02-27", 2)).toBe("2026-03-01");
  });
});

describe("accruedCharge", () => {
  const tiers = [
    { from_day: 1, to_day: 3, rate: 100 },
    { from_day: 4, to_day: null, rate: 200 },
  ];
  it("is zero while still free", () => {
    expect(accruedCharge({ freeThrough: "2026-12-05", endDay: "2026-12-05", tiers }).amount).toBe(
      0,
    );
    expect(accruedCharge({ freeThrough: "2026-12-05", endDay: "2026-12-01", tiers }).days).toBe(0);
  });
  it("applies escalating tiers", () => {
    const r = accruedCharge({ freeThrough: "2026-12-01", endDay: "2026-12-06", tiers }); // 5 days
    expect(r.days).toBe(5);
    expect(r.amount).toBe(3 * 100 + 2 * 200);
    expect(r.breakdown).toEqual([
      { from_day: 1, days: 3, rate: 100 },
      { from_day: 4, days: 2, rate: 200 },
    ]);
  });
  it("skips weekends on a working-day basis", () => {
    // free through Fri 2026-12-04; Sat/Sun skipped, Mon 12-07 and Tue 12-08 charged
    const r = accruedCharge({
      freeThrough: "2026-12-04",
      endDay: "2026-12-08",
      tiers: [{ from_day: 1, to_day: null, rate: 150 }],
      basis: "WORKING",
    });
    expect(r.days).toBe(2);
    expect(r.amount).toBe(300);
  });
});

describe("perDiemFreeThrough", () => {
  it("counts from the day after out-gate by default", () => {
    expect(perDiemFreeThrough("2026-12-01", 4)).toBe("2026-12-05");
    expect(perDiemFreeThrough("2026-12-01", 4, true)).toBe("2026-12-04");
  });
});

describe("chargeAlerts", () => {
  const base = {
    containerNumber: "C1",
    today: "2026-12-10",
    pickedUpDay: null,
    perDiemFreeThroughDay: null,
    returnedDay: null,
    demurrageTiers: [{ from_day: 1, to_day: null, rate: 100 }],
    perDiemTiers: [{ from_day: 1, to_day: null, rate: 50 }],
  };
  it("warns before LFD and accrues after", () => {
    expect(chargeAlerts({ ...base, lastFreeDay: "2026-12-11" })[0]?.level).toBe("WARNING");
    const a = chargeAlerts({ ...base, lastFreeDay: "2026-12-08" })[0]!;
    expect(a.level).toBe("ACCRUING");
    expect(a.amountToDate).toBe(200);
  });
  it("stops once picked up / returned", () => {
    expect(
      chargeAlerts({ ...base, lastFreeDay: "2026-12-01", pickedUpDay: "2026-12-02" }),
    ).toHaveLength(0);
    expect(
      chargeAlerts({
        ...base,
        lastFreeDay: null,
        perDiemFreeThroughDay: "2026-12-01",
        returnedDay: "2026-12-09",
      }),
    ).toHaveLength(0);
  });
  it("raises per-diem accrual for an empty still out", () => {
    const a = chargeAlerts({ ...base, lastFreeDay: null, perDiemFreeThroughDay: "2026-12-07" });
    expect(a[0]).toMatchObject({ kind: "PER_DIEM", level: "ACCRUING", amountToDate: 150 });
  });
});

describe("validateAppointment", () => {
  const closure: Restriction = {
    id: "r1",
    terminal_id: "T1",
    kind: "CLOSURE",
    title: "Terminal closed",
    starts_at: "2026-12-25T00:00:00Z",
    ends_at: "2026-12-26T00:00:00Z",
    affects: ["PICKUP", "RETURN"],
    severity: "BLOCKING",
  };
  const input = {
    terminalId: "T1",
    containerNumber: "MSKU0000000",
    move: "PICKUP_FULL" as const,
    windowStart: "2026-12-25T10:00:00Z",
    windowEnd: "2026-12-25T11:00:00Z",
    now: "2026-12-01T00:00:00Z",
    availability: avail(),
    restrictions: [closure],
    existing: [],
  };
  it("blocks on overlapping blocking closure", () => {
    const i = validateAppointment(input);
    expect(i.some((x) => x.level === "error" && x.code === "RESTRICTION_CLOSURE")).toBe(true);
  });
  it("ignores closures at other terminals or other move directions", () => {
    expect(validateAppointment({ ...input, terminalId: "T2" })).toHaveLength(0);
    expect(
      validateAppointment({ ...input, restrictions: [{ ...closure, affects: ["RETURN"] }] }),
    ).toHaveLength(0);
  });
  it("blocks pickup with an active hold; warns when not yet available", () => {
    const held = validateAppointment({
      ...input,
      restrictions: [],
      availability: avail({ holds: [{ type: "CUSTOMS", active: true }] }),
    });
    expect(held.find((x) => x.code === "HOLD")?.level).toBe("error");
    const na = validateAppointment({
      ...input,
      restrictions: [],
      availability: avail({ available: false }),
    });
    expect(na.find((x) => x.code === "NOT_AVAILABLE")?.level).toBe("warning");
  });
  it("rejects bad windows and duplicates", () => {
    expect(validateAppointment({ ...input, windowEnd: input.windowStart })[0]?.code).toBe(
      "BAD_WINDOW",
    );
    const dup = validateAppointment({
      ...input,
      restrictions: [],
      existing: [
        {
          id: "a",
          container_number: "MSKU0000000",
          terminal_id: "T1",
          move_type: "PICKUP_FULL",
          window_start: "",
          window_end: "",
          status: "CONFIRMED",
        },
      ],
    });
    expect(dup.some((x) => x.code === "DUPLICATE")).toBe(true);
    const own = validateAppointment({
      ...input,
      restrictions: [],
      ignoreAppointmentId: "a",
      existing: [
        {
          id: "a",
          container_number: "MSKU0000000",
          terminal_id: "T1",
          move_type: "PICKUP_FULL",
          window_start: "",
          window_end: "",
          status: "CONFIRMED",
        },
      ],
    });
    expect(own.some((x) => x.code === "DUPLICATE")).toBe(false);
  });
});

describe("diffAvailability", () => {
  it("reports vessel, discharge, availability, hold and LFD changes", () => {
    const prev = avail({
      available: false,
      holds: [{ type: "CUSTOMS", active: true }],
      last_free_day: "2026-12-05",
    });
    const next = avail({
      available: true,
      vessel_arrived_at: "x",
      discharged_at: "y",
      holds: [
        { type: "CUSTOMS", active: false },
        { type: "FREIGHT", active: true },
      ],
      last_free_day: "2026-12-07",
    });
    expect(
      diffAvailability(prev, next)
        .map((c) => c.event_type)
        .sort(),
    ).toEqual([
      "AVAILABLE",
      "DISCHARGED",
      "HOLD_ADDED",
      "HOLD_RELEASED",
      "LFD_CHANGED",
      "VESSEL_ARRIVED",
    ]);
  });
  it("reports nothing when unchanged", () => {
    expect(diffAvailability(avail(), avail())).toEqual([]);
  });
});

describe("isValidContainerNumber", () => {
  it("validates the ISO 6346 check digit", () => {
    expect(isValidContainerNumber("CSQU3054383")).toBe(true);
    expect(isValidContainerNumber("CSQU3054384")).toBe(false);
    expect(isValidContainerNumber("csqu 305438-3")).toBe(true);
    expect(isValidContainerNumber("ABC123")).toBe(false);
  });
});
