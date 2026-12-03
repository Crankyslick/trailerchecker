import { describe, expect, it } from "vitest";
import { parseRecord, parseTerminalPayload } from "./terminal-ingest";

describe("parseRecord", () => {
  it("normalises an availability record", () => {
    const r = parseRecord({
      type: "availability",
      container_number: "csqu 305438-3",
      terminal_code: "apm",
      available: "yes",
      last_free_day: "2026-12-07T05:00:00Z",
      holds: [{ type: "customs", active: false }, { type: "freight" }],
    });
    expect(r.ok && r.record).toMatchObject({
      container_number: "CSQU3054383",
      terminal_code: "APM",
      available: true,
      last_free_day: "2026-12-07",
    });
    expect(r.ok && r.record.type === "availability" && r.record.holds).toEqual([
      { type: "CUSTOMS", active: false },
      { type: "FREIGHT", active: true },
    ]);
  });
  it("rejects bad containers and times", () => {
    expect(
      parseRecord({
        type: "outgate",
        container_number: "BAD",
        occurred_at: "2026-12-01T00:00:00Z",
      }),
    ).toEqual({ ok: false, reason: "invalid container_number" });
    expect(
      parseRecord({ type: "ingate", container_number: "CSQU3054383", occurred_at: "nope" }),
    ).toEqual({ ok: false, reason: "invalid occurred_at" });
    expect(parseRecord({ type: "wat" }).ok).toBe(false);
  });
  it("validates restrictions, EIR and appointments", () => {
    expect(
      parseRecord({
        type: "restriction",
        kind: "closure",
        title: "Closed",
        starts_at: "2026-12-25T00:00:00Z",
        ends_at: "2026-12-24T00:00:00Z",
      }).ok,
    ).toBe(false);
    expect(
      parseRecord({
        type: "restriction",
        kind: "holiday",
        title: "Xmas",
        starts_at: "2026-12-25T00:00:00Z",
        severity: "blocking",
      }),
    ).toMatchObject({ ok: true, record: { severity: "BLOCKING", affects: ["PICKUP", "RETURN"] } });
    expect(
      parseRecord({ type: "eir", container_number: "CSQU3054383", interchange_type: "x" }).ok,
    ).toBe(false);
    expect(
      parseRecord({
        type: "eir",
        container_number: "CSQU3054383",
        interchange_type: "out",
        condition: "damaged",
      }),
    ).toMatchObject({ ok: true, record: { interchange_type: "OUT", condition: "DAMAGED" } });
    expect(
      parseRecord({
        type: "appointment",
        container_number: "CSQU3054383",
        terminal_code: "T1",
        move_type: "PICKUP_FULL",
        window_start: "2026-12-02T10:00:00Z",
        window_end: "2026-12-02T09:00:00Z",
      }).ok,
    ).toBe(false);
  });
});
describe("parseTerminalPayload", () => {
  it("accepts {records}, arrays and single objects; reports rejects", () => {
    const good = {
      type: "outgate",
      container_number: "CSQU3054383",
      occurred_at: "2026-12-01T10:00:00Z",
    };
    expect(parseTerminalPayload({ records: [good, { type: "zzz" }] })).toMatchObject({
      records: [{ type: "outgate" }],
      rejected: [{ index: 1 }],
    });
    expect(parseTerminalPayload([good]).records).toHaveLength(1);
    expect(parseTerminalPayload(good).records).toHaveLength(1);
  });
});
