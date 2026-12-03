/**
 * Hours-of-Service clocks from duty-status segments (49 CFR 395.3, property-carrying).
 *
 *  - 11-hour driving limit after 10 consecutive hours off duty
 *  - 14-hour window, starts at first on-duty time after that 10-hour break; it does not pause
 *  - 30-minute break required after 8 cumulative driving hours without a 30-min non-driving interruption
 *  - 60 h / 7 day or 70 h / 8 day cycle, restarted by 34 consecutive hours off duty
 *
 * NOT modelled: split-sleeper (7/3, 8/2), adverse-driving and short-haul exceptions,
 * personal conveyance limits. When a provider (Motive/Samsara/Geotab) supplies certified
 * clocks, prefer those; this calculator is for manually entered or raw duty logs and as a
 * cross-check.
 */

export type DutyStatus =
  "OFF_DUTY" | "SLEEPER" | "DRIVING" | "ON_DUTY" | "PERSONAL_CONVEYANCE" | "YARD_MOVE";

export type DutySegment = { status: DutyStatus; started_at: string; ended_at: string | null };
export type CycleRule = "60_7" | "70_8";

const MIN = 60_000;
const HOUR = 60 * MIN;

const isRest = (s: DutyStatus) =>
  s === "OFF_DUTY" || s === "SLEEPER" || s === "PERSONAL_CONVEYANCE";
const isOnDutyWork = (s: DutyStatus) => s === "DRIVING" || s === "ON_DUTY" || s === "YARD_MOVE";

export type HosClocks = {
  duty_status: DutyStatus;
  drive_remaining_min: number;
  shift_remaining_min: number;
  cycle_remaining_min: number;
  /** Minutes of driving left before a 30-min break is required (0 = break needed now). */
  break_due_in_min: number;
  time_in_current_status_min: number;
  shift_started_at: string | null;
  violations: string[];
};

type Seg = { status: DutyStatus; s: number; e: number };

function normalize(segments: DutySegment[], now: number): Seg[] {
  return segments
    .map((x) => ({
      status: x.status,
      s: new Date(x.started_at).getTime(),
      e: x.ended_at ? new Date(x.ended_at).getTime() : now,
    }))
    .filter((x) => Number.isFinite(x.s) && Number.isFinite(x.e) && x.s < now)
    .map((x) => ({ ...x, e: Math.min(x.e, now) }))
    .filter((x) => x.e > x.s)
    .sort((a, b) => a.s - b.s);
}

/** Merge adjacent rest segments so 4h OFF + 6h SLEEPER reads as one 10h break. */
function mergeRest(segs: Seg[]): Seg[] {
  const out: Seg[] = [];
  for (const g of segs) {
    const last = out[out.length - 1];
    if (last && isRest(last.status) && isRest(g.status) && g.s <= last.e) {
      last.e = Math.max(last.e, g.e);
    } else out.push({ ...g });
  }
  return out;
}

export function computeHos(
  segments: DutySegment[],
  nowIso: string,
  cycle: CycleRule = "70_8",
): HosClocks {
  const now = new Date(nowIso).getTime();
  const segs = mergeRest(normalize(segments, now));
  const cur = segs[segs.length - 1];
  const status: DutyStatus = cur ? cur.status : "OFF_DUTY";
  const inStatusMin = cur ? Math.floor((now - cur.s) / MIN) : 0;

  // --- Last qualifying 10h break ------------------------------------------
  let resetIdx = -1;
  for (let i = segs.length - 1; i >= 0; i--) {
    const g = segs[i]!;
    if (isRest(g.status) && g.e - g.s >= 10 * HOUR) {
      resetIdx = i;
      break;
    }
  }
  const afterReset = segs.slice(resetIdx + 1);
  const shiftSeg = afterReset.find((g) => isOnDutyWork(g.status));
  const shiftStart = shiftSeg ? shiftSeg.s : null;

  const violations: string[] = [];

  // --- 14-hour window ------------------------------------------------------
  let shiftRemaining = 14 * 60;
  if (shiftStart !== null) shiftRemaining = Math.floor((shiftStart + 14 * HOUR - now) / MIN);
  if (shiftRemaining < 0) {
    if (status === "DRIVING") violations.push("Driving past the 14-hour window");
    shiftRemaining = 0;
  }

  // --- 11-hour driving ------------------------------------------------------
  const drivenMs = afterReset
    .filter((g) => g.status === "DRIVING")
    .reduce((a, g) => a + (g.e - g.s), 0);
  let driveRemaining = Math.floor((11 * HOUR - drivenMs) / MIN);
  if (driveRemaining < 0) {
    if (status === "DRIVING") violations.push("Driving past the 11-hour limit");
    driveRemaining = 0;
  }

  // --- 30-minute break ------------------------------------------------------
  // Cumulative driving since the last >=30 min non-driving interruption.
  let sinceBreakMs = 0;
  let nonDrivingRun = 0;
  for (const g of afterReset) {
    if (g.status === "DRIVING") {
      sinceBreakMs += g.e - g.s;
      nonDrivingRun = 0;
    } else {
      nonDrivingRun += g.e - g.s;
      if (nonDrivingRun >= 30 * MIN) sinceBreakMs = 0;
    }
  }
  let breakDue = Math.floor((8 * HOUR - sinceBreakMs) / MIN);
  if (breakDue < 0) {
    if (status === "DRIVING") violations.push("30-minute break overdue");
    breakDue = 0;
  }

  // --- Cycle ---------------------------------------------------------------
  const days = cycle === "70_8" ? 8 : 7;
  const limit = (cycle === "70_8" ? 70 : 60) * 60;
  const windowStart = now - days * 24 * HOUR;
  let restartEnd = -Infinity;
  for (const g of segs) {
    if (isRest(g.status) && g.e - g.s >= 34 * HOUR) restartEnd = Math.max(restartEnd, g.e);
  }
  const from = Math.max(windowStart, restartEnd);
  let usedMs = 0;
  for (const g of segs) {
    if (!isOnDutyWork(g.status)) continue;
    const s = Math.max(g.s, from);
    if (g.e > s) usedMs += g.e - s;
  }
  let cycleRemaining = Math.floor((limit * MIN - usedMs) / MIN);
  if (cycleRemaining < 0) {
    violations.push(`Over the ${cycle === "70_8" ? "70/8" : "60/7"} hour cycle limit`);
    cycleRemaining = 0;
  }

  return {
    duty_status: status,
    drive_remaining_min: Math.min(driveRemaining, shiftRemaining, cycleRemaining),
    shift_remaining_min: shiftRemaining,
    cycle_remaining_min: cycleRemaining,
    break_due_in_min: breakDue,
    time_in_current_status_min: inStatusMin,
    shift_started_at: shiftStart === null ? null : new Date(shiftStart).toISOString(),
    violations,
  };
}

export type HosAvailability = "AVAILABLE" | "LIMITED" | "NOT_AVAILABLE";

/** Can this driver take a trip needing `neededDriveMin` of driving? */
export function hosAvailability(
  c: Pick<HosClocks, "drive_remaining_min" | "shift_remaining_min" | "cycle_remaining_min">,
  neededDriveMin = 0,
): HosAvailability {
  const avail = Math.min(c.drive_remaining_min, c.shift_remaining_min, c.cycle_remaining_min);
  if (avail <= 0) return "NOT_AVAILABLE";
  if (avail < Math.max(neededDriveMin, 60)) return "LIMITED";
  return "AVAILABLE";
}

export function fmtMinutes(min: number | null | undefined): string {
  if (min === null || min === undefined) return "—";
  const m = Math.max(0, Math.round(min));
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
}
