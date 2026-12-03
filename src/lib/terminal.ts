/**
 * Terminal operations logic — pure functions, no I/O.
 *
 * Covers: appointment validation against closures/holds/availability, Last Free
 * Day (LFD) alert levels, demurrage (terminal) and per-diem (steamship line)
 * charge calculation, and detecting what changed between two availability
 * snapshots so the app can raise vessel / discharge / availability notices.
 *
 * Dates that represent a calendar day (LFD) are plain "YYYY-MM-DD" strings and
 * are compared as days — never as instants — so time zones can't shift them.
 */

export type MoveType = "PICKUP_FULL" | "RETURN_EMPTY" | "PICKUP_EMPTY" | "DROP_FULL";
export type RestrictionKind =
  "CLOSURE" | "HOLIDAY" | "WEATHER" | "GATE_RESTRICTION" | "EQUIPMENT_RESTRICTION" | "OTHER";
export type Severity = "INFO" | "WARNING" | "BLOCKING";

export type Restriction = {
  id: string;
  terminal_id: string | null; // null = applies to every terminal
  kind: RestrictionKind;
  title: string;
  starts_at: string;
  ends_at: string | null; // null = open-ended
  affects: string[]; // "PICKUP" | "RETURN"
  severity: Severity;
};

export type Hold = { type: string; active: boolean; note?: string };

export type Availability = {
  container_number: string;
  available: boolean;
  holds: Hold[];
  vessel_arrived_at: string | null;
  discharged_at: string | null;
  last_free_day: string | null;
  vessel_eta: string | null;
};

export type ExistingAppointment = {
  id: string;
  container_number: string;
  terminal_id: string;
  move_type: MoveType;
  window_start: string;
  window_end: string;
  status: string;
};

export const ACTIVE_APPT_STATUSES = ["REQUESTED", "CONFIRMED"] as const;

export function moveDirection(move: MoveType): "PICKUP" | "RETURN" {
  return move === "PICKUP_FULL" || move === "PICKUP_EMPTY" ? "PICKUP" : "RETURN";
}

const ms = (iso: string) => new Date(iso).getTime();

export function restrictionsFor(
  restrictions: Restriction[],
  terminalId: string,
  move: MoveType,
  windowStart: string,
  windowEnd: string,
): Restriction[] {
  const dir = moveDirection(move);
  const s = ms(windowStart);
  const e = ms(windowEnd);
  return restrictions.filter((r) => {
    if (r.terminal_id !== null && r.terminal_id !== terminalId) return false;
    if (!r.affects.includes(dir)) return false;
    const rs = ms(r.starts_at);
    const re = r.ends_at ? ms(r.ends_at) : Number.POSITIVE_INFINITY;
    return s < re && e > rs; // intervals overlap
  });
}

export type ValidationIssue = { level: "error" | "warning"; code: string; message: string };

export function validateAppointment(input: {
  terminalId: string;
  containerNumber: string;
  move: MoveType;
  windowStart: string;
  windowEnd: string;
  now: string;
  availability: Availability | null;
  restrictions: Restriction[];
  existing: ExistingAppointment[];
  /** Appointment being edited (excluded from the double-booking check). */
  ignoreAppointmentId?: string;
}): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const { windowStart, windowEnd } = input;

  if (!(ms(windowEnd) > ms(windowStart))) {
    issues.push({ level: "error", code: "BAD_WINDOW", message: "Window end must be after start." });
    return issues;
  }
  if (ms(windowStart) < ms(input.now)) {
    issues.push({
      level: "warning",
      code: "IN_PAST",
      message: "Appointment window starts in the past.",
    });
  }

  for (const r of restrictionsFor(
    input.restrictions,
    input.terminalId,
    input.move,
    windowStart,
    windowEnd,
  )) {
    issues.push({
      level: r.severity === "BLOCKING" ? "error" : "warning",
      code: `RESTRICTION_${r.kind}`,
      message: `${r.title} overlaps this window.`,
    });
  }

  if (moveDirection(input.move) === "PICKUP" && input.move === "PICKUP_FULL") {
    const a = input.availability;
    if (a) {
      if (!a.available) {
        issues.push({
          level: "warning",
          code: "NOT_AVAILABLE",
          message: a.discharged_at
            ? "Terminal does not show this container as available yet."
            : "Container has not been discharged yet.",
        });
      }
      for (const h of a.holds.filter((x) => x.active)) {
        issues.push({
          level: "error",
          code: "HOLD",
          message: `Active ${h.type} hold${h.note ? ` — ${h.note}` : ""}.`,
        });
      }
    }
  }

  const clash = input.existing.find(
    (x) =>
      x.id !== input.ignoreAppointmentId &&
      x.container_number === input.containerNumber &&
      x.move_type === input.move &&
      (ACTIVE_APPT_STATUSES as readonly string[]).includes(x.status),
  );
  if (clash) {
    issues.push({
      level: "error",
      code: "DUPLICATE",
      message: "This container already has an active appointment for the same move.",
    });
  }
  return issues;
}

// ---------------------------------------------------------------------------
// Last Free Day
// ---------------------------------------------------------------------------

export type LfdLevel = "NONE" | "OK" | "WARNING" | "URGENT" | "TODAY" | "OVERDUE";

/** Whole calendar days from `fromDay` to `toDay` (both YYYY-MM-DD). Negative if toDay is earlier. */
export function dayDiff(fromDay: string, toDay: string): number {
  const a = Date.UTC(+fromDay.slice(0, 4), +fromDay.slice(5, 7) - 1, +fromDay.slice(8, 10));
  const b = Date.UTC(+toDay.slice(0, 4), +toDay.slice(5, 7) - 1, +toDay.slice(8, 10));
  return Math.round((b - a) / 86_400_000);
}

export function addDays(day: string, n: number): string {
  const d = new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10) + n));
  return d.toISOString().slice(0, 10);
}

export function lfdStatus(
  lastFreeDay: string | null,
  today: string,
  pickedUp: boolean,
): { level: LfdLevel; daysLeft: number | null } {
  if (!lastFreeDay || pickedUp) return { level: "NONE", daysLeft: null };
  const daysLeft = dayDiff(today, lastFreeDay);
  if (daysLeft < 0) return { level: "OVERDUE", daysLeft };
  if (daysLeft === 0) return { level: "TODAY", daysLeft };
  if (daysLeft <= 1) return { level: "URGENT", daysLeft };
  if (daysLeft <= 3) return { level: "WARNING", daysLeft };
  return { level: "OK", daysLeft };
}

// ---------------------------------------------------------------------------
// Demurrage & per-diem
// ---------------------------------------------------------------------------

export type Tier = { from_day: number; to_day: number | null; rate: number };
export type DayBasis = "CALENDAR" | "WORKING";

const isWeekday = (day: string) => {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
  return dow !== 0 && dow !== 6;
};

/**
 * Charge accrued after free time ends.
 *
 * `freeThrough` is the last day that is still free (inclusive) — for demurrage
 * that is the LFD. Day 1 of charges is the day after. `endDay` is the day the
 * container was picked up / returned, or today while it is still out.
 * Tiers are keyed by chargeable-day number; the last tier may be open-ended.
 */
export function accruedCharge(input: {
  freeThrough: string;
  endDay: string;
  tiers: Tier[];
  basis?: DayBasis;
}): {
  days: number;
  amount: number;
  breakdown: { from_day: number; days: number; rate: number }[];
} {
  const basis = input.basis ?? "CALENDAR";
  const total = Math.max(0, dayDiff(input.freeThrough, input.endDay));
  const tiers = [...input.tiers].sort((a, b) => a.from_day - b.from_day);
  const breakdown: { from_day: number; days: number; rate: number }[] = [];
  let amount = 0;
  let chargeable = 0;

  for (let i = 1; i <= total; i++) {
    const day = addDays(input.freeThrough, i);
    if (basis === "WORKING" && !isWeekday(day)) continue;
    chargeable++;
    const tier =
      [...tiers].reverse().find((t) => chargeable >= t.from_day) ?? tiers[0] ?? undefined;
    const rate =
      tier && (tier.to_day === null || chargeable <= tier.to_day) ? tier.rate : (tier?.rate ?? 0);
    amount += rate;
    const last = breakdown[breakdown.length - 1];
    if (last && last.rate === rate) last.days++;
    else breakdown.push({ from_day: chargeable, days: 1, rate });
  }
  return { days: chargeable, amount: Math.round(amount * 100) / 100, breakdown };
}

/**
 * Per-diem free time counts from the day AFTER the container leaves the
 * terminal (out-gate day is day 0). Some lines count the out-gate day — pass
 * `countOutgateDay: true` for those.
 */
export function perDiemFreeThrough(
  outgateDay: string,
  freeDays: number,
  countOutgateDay = false,
): string {
  return addDays(outgateDay, countOutgateDay ? freeDays - 1 : freeDays);
}

export type ChargeAlert = {
  key: string;
  kind: "DEMURRAGE" | "PER_DIEM";
  level: "WARNING" | "ACCRUING";
  message: string;
  amountToDate: number;
};

/** Alerts for a container still on terminal (demurrage) or still out (per diem). */
export function chargeAlerts(input: {
  containerNumber: string;
  today: string;
  lastFreeDay: string | null;
  pickedUpDay: string | null;
  perDiemFreeThroughDay: string | null;
  returnedDay: string | null;
  demurrageTiers: Tier[];
  perDiemTiers: Tier[];
  warnDays?: number;
}): ChargeAlert[] {
  const warn = input.warnDays ?? 2;
  const out: ChargeAlert[] = [];

  if (input.lastFreeDay && !input.pickedUpDay) {
    const left = dayDiff(input.today, input.lastFreeDay);
    if (left < 0) {
      const c = accruedCharge({
        freeThrough: input.lastFreeDay,
        endDay: input.today,
        tiers: input.demurrageTiers,
      });
      out.push({
        key: `${input.containerNumber}:DEM:ACCRUING`,
        kind: "DEMURRAGE",
        level: "ACCRUING",
        message: `Demurrage accruing — ${c.days} day(s) past LFD, $${c.amount.toFixed(2)} to date.`,
        amountToDate: c.amount,
      });
    } else if (left <= warn) {
      out.push({
        key: `${input.containerNumber}:DEM:WARN`,
        kind: "DEMURRAGE",
        level: "WARNING",
        message:
          left === 0
            ? "Last Free Day is today — demurrage starts tomorrow."
            : `Last Free Day in ${left} day(s).`,
        amountToDate: 0,
      });
    }
  }

  if (input.perDiemFreeThroughDay && !input.returnedDay) {
    const left = dayDiff(input.today, input.perDiemFreeThroughDay);
    if (left < 0) {
      const c = accruedCharge({
        freeThrough: input.perDiemFreeThroughDay,
        endDay: input.today,
        tiers: input.perDiemTiers,
      });
      out.push({
        key: `${input.containerNumber}:PD:ACCRUING`,
        kind: "PER_DIEM",
        level: "ACCRUING",
        message: `Per diem accruing — ${c.days} day(s) over, $${c.amount.toFixed(2)} to date. Return the empty.`,
        amountToDate: c.amount,
      });
    } else if (left <= warn) {
      out.push({
        key: `${input.containerNumber}:PD:WARN`,
        kind: "PER_DIEM",
        level: "WARNING",
        message: `Per-diem free time ends in ${left} day(s) — plan the empty return.`,
        amountToDate: 0,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// What changed between two availability snapshots
// ---------------------------------------------------------------------------

export type AvailabilityChange = {
  event_type:
    | "VESSEL_ARRIVED"
    | "DISCHARGED"
    | "AVAILABLE"
    | "UNAVAILABLE"
    | "HOLD_ADDED"
    | "HOLD_RELEASED"
    | "LFD_CHANGED";
  old_value: string | null;
  new_value: string | null;
};

export function diffAvailability(
  prev: Availability | null,
  next: Availability,
): AvailabilityChange[] {
  const out: AvailabilityChange[] = [];
  if (!prev?.vessel_arrived_at && next.vessel_arrived_at)
    out.push({ event_type: "VESSEL_ARRIVED", old_value: null, new_value: next.vessel_arrived_at });
  if (!prev?.discharged_at && next.discharged_at)
    out.push({ event_type: "DISCHARGED", old_value: null, new_value: next.discharged_at });
  if (prev && prev.available !== next.available)
    out.push({
      event_type: next.available ? "AVAILABLE" : "UNAVAILABLE",
      old_value: String(prev.available),
      new_value: String(next.available),
    });
  if (!prev && next.available)
    out.push({ event_type: "AVAILABLE", old_value: null, new_value: "true" });

  const prevActive = new Set((prev?.holds ?? []).filter((h) => h.active).map((h) => h.type));
  const nextActive = new Set(next.holds.filter((h) => h.active).map((h) => h.type));
  for (const t of nextActive)
    if (!prevActive.has(t)) out.push({ event_type: "HOLD_ADDED", old_value: null, new_value: t });
  for (const t of prevActive)
    if (!nextActive.has(t))
      out.push({ event_type: "HOLD_RELEASED", old_value: t, new_value: null });

  if ((prev?.last_free_day ?? null) !== next.last_free_day && next.last_free_day !== null)
    out.push({
      event_type: "LFD_CHANGED",
      old_value: prev?.last_free_day ?? null,
      new_value: next.last_free_day,
    });
  return out;
}

export function changeMessage(c: AvailabilityChange, containerNumber: string): string {
  switch (c.event_type) {
    case "VESSEL_ARRIVED":
      return `${containerNumber}: vessel has arrived.`;
    case "DISCHARGED":
      return `${containerNumber}: discharged from vessel.`;
    case "AVAILABLE":
      return `${containerNumber}: now AVAILABLE for pickup.`;
    case "UNAVAILABLE":
      return `${containerNumber}: no longer available for pickup.`;
    case "HOLD_ADDED":
      return `${containerNumber}: ${c.new_value} hold placed.`;
    case "HOLD_RELEASED":
      return `${containerNumber}: ${c.old_value} hold released.`;
    case "LFD_CHANGED":
      return `${containerNumber}: Last Free Day ${c.old_value ? `changed ${c.old_value} → ` : "set to "}${c.new_value}.`;
  }
}

// ---------------------------------------------------------------------------
// ISO 6346 container number check digit
// ---------------------------------------------------------------------------

export function isValidContainerNumber(raw: string): boolean {
  const n = raw.replace(/[\s-]/g, "").toUpperCase();
  if (!/^[A-Z]{3}[UJZR]\d{7}$/.test(n)) return false;
  const values: Record<string, number> = {};
  let v = 10;
  for (const ch of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
    if (v % 11 === 0) v++;
    values[ch] = v++;
  }
  let sum = 0;
  for (let i = 0; i < 10; i++) {
    const c = n[i]!;
    const val = i < 4 ? values[c]! : Number(c);
    sum += val * 2 ** i;
  }
  return (sum % 11) % 10 === Number(n[10]);
}

export const normalizeContainerNumber = (raw: string) => raw.replace(/[\s-]/g, "").toUpperCase();
