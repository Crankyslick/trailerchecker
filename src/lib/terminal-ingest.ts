/**
 * Validates and normalises inbound terminal records. Pure — no I/O.
 *
 * Accepted record shapes (all keys snake_case, `type` required):
 *  availability: container_number, terminal_code?, steamship_line?, size?, vessel_name?, voyage?, vessel_eta?,
 *                vessel_arrived_at?, discharged_at?, available?, holds?[{type,active,note?}], last_free_day?
 *  ingate|outgate: container_number, occurred_at, terminal_code?, truck_plate?, chassis_number?, event_id?
 *  eir:          container_number, interchange_type OUT|IN, issued_at?, eir_number?, seal_number?, chassis_number?,
 *                truck_plate?, condition?, damage_notes?, terminal_code?
 *  restriction:  kind, title, starts_at, ends_at?, affects?[], severity?, terminal_code?
 *  appointment:  container_number, terminal_code, move_type, window_start, window_end, status?, confirmation_number?
 */
import {
  isValidContainerNumber,
  normalizeContainerNumber,
  type Hold,
  type MoveType,
  type RestrictionKind,
  type Severity,
} from "./terminal";

export type TerminalRecord =
  | {
      type: "availability";
      container_number: string;
      terminal_code: string | null;
      steamship_line: string | null;
      size: string | null;
      vessel_name: string | null;
      voyage: string | null;
      vessel_eta: string | null;
      vessel_arrived_at: string | null;
      discharged_at: string | null;
      available: boolean | null;
      holds: Hold[] | null;
      last_free_day: string | null;
    }
  | {
      type: "ingate" | "outgate";
      container_number: string;
      terminal_code: string | null;
      occurred_at: string;
      truck_plate: string | null;
      chassis_number: string | null;
      event_id: string | null;
    }
  | {
      type: "eir";
      container_number: string;
      terminal_code: string | null;
      interchange_type: "OUT" | "IN";
      issued_at: string;
      eir_number: string | null;
      seal_number: string | null;
      chassis_number: string | null;
      truck_plate: string | null;
      condition: "OK" | "DAMAGED";
      damage_notes: string | null;
    }
  | {
      type: "restriction";
      terminal_code: string | null;
      kind: RestrictionKind;
      title: string;
      details: string | null;
      starts_at: string;
      ends_at: string | null;
      affects: string[];
      severity: Severity;
    }
  | {
      type: "appointment";
      container_number: string;
      terminal_code: string;
      move_type: MoveType;
      window_start: string;
      window_end: string;
      status: "REQUESTED" | "CONFIRMED" | "COMPLETED" | "CANCELLED" | "MISSED";
      confirmation_number: string | null;
    };

type J = Record<string, unknown>;
const isObj = (v: unknown): v is J => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const ts = (v: unknown): string | null => {
  const s = str(v);
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const day = (v: unknown): string | null => {
  const s = str(v);
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
};
const bool = (v: unknown): boolean | null =>
  typeof v === "boolean"
    ? v
    : typeof v === "string"
      ? ["true", "yes", "y", "1", "available"].includes(v.toLowerCase())
        ? true
        : ["false", "no", "n", "0"].includes(v.toLowerCase())
          ? false
          : null
      : null;

const KINDS: RestrictionKind[] = [
  "CLOSURE",
  "HOLIDAY",
  "WEATHER",
  "GATE_RESTRICTION",
  "EQUIPMENT_RESTRICTION",
  "OTHER",
];
const MOVES: MoveType[] = ["PICKUP_FULL", "RETURN_EMPTY", "PICKUP_EMPTY", "DROP_FULL"];
const APPT_STATUS = ["REQUESTED", "CONFIRMED", "COMPLETED", "CANCELLED", "MISSED"] as const;

function container(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  const n = normalizeContainerNumber(s);
  return /^[A-Z]{4}\d{7}$/.test(n) ? n : null; // shape only; check digit is advisory (some legacy numbers fail it)
}

export function parseRecord(
  r: unknown,
): { ok: true; record: TerminalRecord } | { ok: false; reason: string } {
  if (!isObj(r)) return { ok: false, reason: "not an object" };
  const type = str(r["type"])?.toLowerCase();
  const terminal_code = str(r["terminal_code"])?.toUpperCase() ?? null;
  switch (type) {
    case "availability": {
      const cn = container(r["container_number"]);
      if (!cn) return { ok: false, reason: "invalid container_number" };
      const holdsRaw = Array.isArray(r["holds"]) ? r["holds"].filter(isObj) : null;
      const holds = holdsRaw
        ? holdsRaw.map((h) => ({
            type: (str(h["type"]) ?? "OTHER").toUpperCase(),
            active: h["active"] !== false,
            ...(str(h["note"]) ? { note: str(h["note"])! } : {}),
          }))
        : null;
      return {
        ok: true,
        record: {
          type: "availability",
          container_number: cn,
          terminal_code,
          steamship_line: str(r["steamship_line"]),
          size: str(r["size"]),
          vessel_name: str(r["vessel_name"]),
          voyage: str(r["voyage"]),
          vessel_eta: ts(r["vessel_eta"]),
          vessel_arrived_at: ts(r["vessel_arrived_at"]),
          discharged_at: ts(r["discharged_at"]),
          available: bool(r["available"]),
          holds,
          last_free_day: day(r["last_free_day"]),
        },
      };
    }
    case "ingate":
    case "outgate": {
      const cn = container(r["container_number"]);
      if (!cn) return { ok: false, reason: "invalid container_number" };
      const at = ts(r["occurred_at"]);
      if (!at) return { ok: false, reason: "invalid occurred_at" };
      return {
        ok: true,
        record: {
          type,
          container_number: cn,
          terminal_code,
          occurred_at: at,
          truck_plate: str(r["truck_plate"]),
          chassis_number: str(r["chassis_number"]),
          event_id: str(r["event_id"]),
        },
      };
    }
    case "eir": {
      const cn = container(r["container_number"]);
      if (!cn) return { ok: false, reason: "invalid container_number" };
      const it = str(r["interchange_type"])?.toUpperCase();
      if (it !== "OUT" && it !== "IN")
        return { ok: false, reason: "interchange_type must be OUT or IN" };
      return {
        ok: true,
        record: {
          type: "eir",
          container_number: cn,
          terminal_code,
          interchange_type: it,
          issued_at: ts(r["issued_at"]) ?? new Date().toISOString(),
          eir_number: str(r["eir_number"]),
          seal_number: str(r["seal_number"]),
          chassis_number: str(r["chassis_number"]),
          truck_plate: str(r["truck_plate"]),
          condition: str(r["condition"])?.toUpperCase() === "DAMAGED" ? "DAMAGED" : "OK",
          damage_notes: str(r["damage_notes"]),
        },
      };
    }
    case "restriction": {
      const kind = (str(r["kind"])?.toUpperCase() ?? "OTHER") as RestrictionKind;
      const title = str(r["title"]);
      const starts = ts(r["starts_at"]);
      if (!KINDS.includes(kind)) return { ok: false, reason: "unknown kind" };
      if (!title || !starts) return { ok: false, reason: "title and starts_at required" };
      const ends = ts(r["ends_at"]);
      if (ends && ends <= starts) return { ok: false, reason: "ends_at must be after starts_at" };
      const affects = Array.isArray(r["affects"])
        ? r["affects"]
            .map((a) => String(a).toUpperCase())
            .filter((a) => a === "PICKUP" || a === "RETURN")
        : ["PICKUP", "RETURN"];
      const sev = str(r["severity"])?.toUpperCase();
      return {
        ok: true,
        record: {
          type: "restriction",
          terminal_code,
          kind,
          title,
          details: str(r["details"]),
          starts_at: starts,
          ends_at: ends,
          affects: affects.length ? affects : ["PICKUP", "RETURN"],
          severity: sev === "INFO" || sev === "BLOCKING" ? sev : "WARNING",
        },
      };
    }
    case "appointment": {
      const cn = container(r["container_number"]);
      if (!cn) return { ok: false, reason: "invalid container_number" };
      if (!terminal_code) return { ok: false, reason: "terminal_code required" };
      const mv = str(r["move_type"])?.toUpperCase() as MoveType;
      if (!MOVES.includes(mv)) return { ok: false, reason: "invalid move_type" };
      const ws = ts(r["window_start"]);
      const we = ts(r["window_end"]);
      if (!ws || !we || we <= ws) return { ok: false, reason: "invalid window" };
      const st = str(r["status"])?.toUpperCase() as (typeof APPT_STATUS)[number];
      return {
        ok: true,
        record: {
          type: "appointment",
          container_number: cn,
          terminal_code,
          move_type: mv,
          window_start: ws,
          window_end: we,
          status: APPT_STATUS.includes(st) ? st : "CONFIRMED",
          confirmation_number: str(r["confirmation_number"]),
        },
      };
    }
    default:
      return { ok: false, reason: `unknown type "${type ?? ""}"` };
  }
}

export function parseTerminalPayload(raw: unknown): {
  records: TerminalRecord[];
  rejected: { index: number; reason: string }[];
} {
  const list =
    isObj(raw) && Array.isArray(raw["records"]) ? raw["records"] : Array.isArray(raw) ? raw : [raw];
  const records: TerminalRecord[] = [];
  const rejected: { index: number; reason: string }[] = [];
  list.forEach((r, index) => {
    const p = parseRecord(r);
    if (p.ok) records.push(p.record);
    else rejected.push({ index, reason: p.reason });
  });
  return { records, rejected };
}

export { isValidContainerNumber };
