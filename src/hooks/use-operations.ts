/* eslint-disable @typescript-eslint/no-explicit-any -- generated Database types lag behind this schema; regenerate after applying migration 0006 */
/**
 * Data hooks for terminals, telematics, HOS, compliance and per-load financials.
 * These tables post-date the generated Database types, so one scoped escape hatch is used
 * (same pattern as use-integrations.ts) — regenerate types after applying migration 0006.
 */
import { useQuery, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import { useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";

const sb = supabase as unknown as {
  from: (table: string) => any;
  rpc: (
    fn: string,
    args?: Record<string, unknown>,
  ) => Promise<{ data: any; error: { message: string } | null }>;
  channel: typeof supabase.channel;
  removeChannel: typeof supabase.removeChannel;
};

function useTable<T>(
  table: string,
  select = "*",
  opts?: { order?: [string, boolean]; limit?: number; live?: boolean; eq?: [string, unknown] },
) {
  const qc = useQueryClient();
  const key = ["ops", table, select, opts?.order, opts?.limit, opts?.eq];
  useEffect(() => {
    if (!opts?.live) return;
    const ch = sb
      .channel(`ops-${table}-${Math.random().toString(36).slice(2)}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table },
        () => void qc.invalidateQueries({ queryKey: ["ops", table] }),
      )
      .subscribe();
    return () => {
      void sb.removeChannel(ch);
    };
  }, [table, opts?.live, qc]);
  return useQuery({
    queryKey: key,
    placeholderData: keepPreviousData,
    queryFn: async (): Promise<T[]> => {
      let q = sb.from(table).select(select);
      if (opts?.eq) q = q.eq(opts.eq[0], opts.eq[1]);
      if (opts?.order) q = q.order(opts.order[0], { ascending: opts.order[1] });
      if (opts?.limit) q = q.limit(opts.limit);
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      return (data ?? []) as T[];
    },
  });
}

export async function insertRow(table: string, row: Record<string, unknown>) {
  const { error } = await sb.from(table).insert(row);
  if (error) throw new Error(error.message);
}
export async function upsertRow(table: string, row: Record<string, unknown>, onConflict: string) {
  const { error } = await sb.from(table).upsert(row, { onConflict });
  if (error) throw new Error(error.message);
}
export async function updateRow(table: string, id: string, patch: Record<string, unknown>) {
  const { error } = await sb.from(table).update(patch).eq("id", id);
  if (error) throw new Error(error.message);
}
export async function deleteRow(table: string, id: string) {
  const { error } = await sb.from(table).delete().eq("id", id);
  if (error) throw new Error(error.message);
}
export function invalidateOps(qc: ReturnType<typeof useQueryClient>, table: string) {
  return qc.invalidateQueries({ queryKey: ["ops", table] });
}

// --- Terminals ----------------------------------------------------------------------------
export type Terminal = {
  id: string;
  code: string;
  name: string;
  port: string | null;
  appointment_required: boolean;
  active: boolean;
  gate_hours: string | null;
  latitude: number | null;
  longitude: number | null;
};
export type Appointment = {
  id: string;
  terminal_id: string;
  container_number: string;
  move_type: "PICKUP_FULL" | "RETURN_EMPTY" | "PICKUP_EMPTY" | "DROP_FULL";
  window_start: string;
  window_end: string;
  status: string;
  confirmation_number: string | null;
  driver_id: string | null;
  notes: string | null;
};
export type AvailabilityRow = {
  id: string;
  container_number: string;
  terminal_id: string | null;
  steamship_line: string | null;
  size: string | null;
  vessel_name: string | null;
  voyage: string | null;
  vessel_eta: string | null;
  vessel_arrived_at: string | null;
  discharged_at: string | null;
  available: boolean;
  available_at: string | null;
  holds: { type: string; active: boolean; note?: string }[];
  last_free_day: string | null;
  lfd_source: string | null;
  empty_return_location_id: string | null;
  return_instructions: string | null;
  last_synced_at: string | null;
};
export type GateEvent = {
  id: string;
  container_number: string;
  terminal_id: string | null;
  event_type: "INGATE" | "OUTGATE";
  occurred_at: string;
  truck_plate: string | null;
  chassis_number: string | null;
};
export type EmptyReturn = {
  id: string;
  steamship_line: string | null;
  name: string;
  address: string | null;
  hours: string | null;
  instructions: string | null;
  requires_appointment: boolean;
  active: boolean;
  terminal_id: string | null;
};
export type Eir = {
  id: string;
  container_number: string;
  interchange_type: "OUT" | "IN";
  eir_number: string | null;
  issued_at: string;
  seal_number: string | null;
  chassis_number: string | null;
  condition: "OK" | "DAMAGED";
  damage_notes: string | null;
  document_path: string | null;
  terminal_id: string | null;
};
export type RestrictionRow = {
  id: string;
  terminal_id: string | null;
  kind: "CLOSURE" | "HOLIDAY" | "WEATHER" | "GATE_RESTRICTION" | "EQUIPMENT_RESTRICTION" | "OTHER";
  title: string;
  details: string | null;
  starts_at: string;
  ends_at: string | null;
  affects: string[];
  severity: "INFO" | "WARNING" | "BLOCKING";
};
export type TariffRow = {
  id: string;
  charge_type: "DEMURRAGE" | "PER_DIEM";
  steamship_line: string | null;
  terminal_id: string | null;
  free_days: number;
  day_basis: "CALENDAR" | "WORKING";
  tiers: { from_day: number; to_day: number | null; rate: number }[];
  bill_to_customer: boolean;
  active: boolean;
};

export const useTerminals = () => useTable<Terminal>("terminals", "*", { order: ["code", true] });
export const useAppointments = () =>
  useTable<Appointment>("terminal_appointments", "*", {
    order: ["window_start", true],
    limit: 500,
    live: true,
  });
export const useAvailability = () =>
  useTable<AvailabilityRow>("container_availability", "*", {
    order: ["last_free_day", true],
    limit: 1000,
    live: true,
  });
export const useGateEvents = () =>
  useTable<GateEvent>("terminal_gate_events", "*", {
    order: ["occurred_at", false],
    limit: 200,
    live: true,
  });
export const useEmptyReturns = () =>
  useTable<EmptyReturn>("empty_return_locations", "*", { order: ["name", true] });
export const useEirs = () =>
  useTable<Eir>("eir_records", "*", { order: ["issued_at", false], limit: 200 });
export const useRestrictions = () =>
  useTable<RestrictionRow>("terminal_restrictions", "*", {
    order: ["starts_at", false],
    limit: 200,
  });
export const useTariffs = () =>
  useTable<TariffRow>("demurrage_tariffs", "*", { order: ["charge_type", true] });

// --- Telematics / HOS ---------------------------------------------------------------------
export type Connection = {
  id: string;
  provider: "motive" | "samsara" | "geotab";
  label: string | null;
  status: "PENDING" | "CONNECTED" | "ERROR" | "DISABLED";
  account_name: string | null;
  last_synced_at: string | null;
  last_error: string | null;
  sync_locations: boolean;
  sync_hos: boolean;
};
export type TAsset = {
  id: string;
  provider: string;
  kind: "tractor" | "trailer" | "driver";
  external_id: string;
  name: string | null;
  driver_id: string | null;
  tractor_id: string | null;
  trailer_number: string | null;
  last_latitude: number | null;
  last_longitude: number | null;
  last_speed_mph: number | null;
  last_odometer_miles: number | null;
  last_located_at: string | null;
  last_address: string | null;
};
export type HosRow = {
  id: string;
  driver_id: string;
  duty_status: string;
  drive_remaining_min: number | null;
  shift_remaining_min: number | null;
  cycle_remaining_min: number | null;
  break_due_in_min: number | null;
  violations: string[];
  source: string;
  as_of: string;
};
export type DutyEvent = {
  id: string;
  driver_id: string;
  status: string;
  started_at: string;
  ended_at: string | null;
  source: string;
};
export type Visit = {
  id: string;
  geofence_id: string;
  external_id: string;
  asset_kind: string | null;
  arrived_at: string;
  departed_at: string | null;
  dwell_minutes: number | null;
  load_id: string | null;
};
export type TrackPoint = {
  id: string;
  external_id: string;
  asset_type: string | null;
  latitude: number | null;
  longitude: number | null;
  speed_mph: number | null;
  recorded_at: string;
  provider: string | null;
};

export const useConnections = () =>
  useTable<Connection>(
    "telematics_connections",
    "id,provider,label,status,account_name,last_synced_at,last_error,sync_locations,sync_hos",
    { order: ["provider", true], live: true },
  );
export const useTelematicsAssets = () =>
  useTable<TAsset>("telematics_assets", "*", { order: ["name", true], limit: 2000, live: true });
export const useHosStatus = () => useTable<HosRow>("driver_hos_status", "*", { live: true });
export const useDutyEvents = () =>
  useTable<DutyEvent>("hos_duty_events", "*", { order: ["started_at", false], limit: 1000 });
export const useVisits = () =>
  useTable<Visit>("geofence_visits", "*", { order: ["arrived_at", false], limit: 300, live: true });

export function useLocationHistory(externalId: string | null, hours = 24) {
  return useQuery({
    queryKey: ["ops", "history", externalId, hours],
    enabled: !!externalId,
    queryFn: async (): Promise<TrackPoint[]> => {
      const since = new Date(Date.now() - hours * 3_600_000).toISOString();
      const { data, error } = await sb
        .from("tracking_events")
        .select("id,external_id,asset_type,latitude,longitude,speed_mph,recorded_at,provider")
        .eq("external_id", externalId)
        .gte("recorded_at", since)
        .order("recorded_at", { ascending: false })
        .limit(500);
      if (error) throw new Error(error.message);
      return (data ?? []) as TrackPoint[];
    },
  });
}

// --- Roster / fleet -----------------------------------------------------------------------
export type DriverLite = { id: string; name: string; active: boolean };
export type TractorLite = {
  id: string;
  unit_number: string;
  plate_number: string | null;
  status: string;
  odometer_miles: number | null;
};
export const useDriversLite = () =>
  useTable<DriverLite>("drivers", "id,name,active", { order: ["name", true] });
export const useTractorsLite = () =>
  useTable<TractorLite>("tractors", "id,unit_number,plate_number,status,odometer_miles", {
    order: ["unit_number", true],
  });

// --- Compliance ---------------------------------------------------------------------------
export type DocRow = {
  id: string;
  subject_type: "driver" | "tractor" | "trailer" | "company";
  subject_id: string | null;
  doc_type: string;
  doc_number: string | null;
  issuer: string | null;
  issued_at: string | null;
  expires_at: string | null;
  remind_days_before: number;
  storage_path: string | null;
  notes: string | null;
};
export type ScheduleRow = {
  id: string;
  asset_type: "tractor" | "trailer";
  asset_id: string;
  task: string;
  interval_days: number | null;
  interval_miles: number | null;
  last_done_at: string | null;
  last_done_miles: number | null;
  remind_days_before: number;
  remind_miles_before: number;
  active: boolean;
  notes: string | null;
};
export const useComplianceDocs = () =>
  useTable<DocRow>("compliance_documents", "*", { order: ["expires_at", true], limit: 2000 });
export const useMaintenanceSchedules = () =>
  useTable<ScheduleRow>("maintenance_schedules", "*", { order: ["task", true] });

// --- Per-load financials ------------------------------------------------------------------
export type LoadFin = {
  id: string;
  schedule_id: string | null;
  origin_name: string | null;
  str_name: string | null;
  str_number: string | null;
  status: string;
  client_id: string | null;
  customer_rate: number | null;
  fuel_surcharge_amount: number | null;
  carrier_pay: number | null;
  driver: string | null;
  cutoff_date: string | null;
  invoiced: boolean | null;
};
export type ChargeRow = {
  id: string;
  load_id: string;
  charge_type: string;
  description: string | null;
  quantity: number | null;
  unit: string | null;
  cost_amount: number;
  bill_amount: number;
  billed: boolean;
  source: string;
  auto_key: string | null;
  period_start: string | null;
  period_end: string | null;
  notes: string | null;
};
export type RateCardRow = {
  id: string;
  client_id: string | null;
  charge_type: "CHASSIS" | "DETENTION" | "LAYOVER" | "BOBTAIL" | "STORAGE";
  unit: "HOUR" | "DAY" | "FLAT";
  free_minutes: number;
  bill_rate: number;
  cost_rate: number;
  min_charge: number;
  max_charge: number | null;
  active: boolean;
};
export const useLoadsFin = () =>
  useTable<LoadFin>(
    "trailer_loads",
    "id,schedule_id,origin_name,str_name,str_number,status,client_id,customer_rate,fuel_surcharge_amount,carrier_pay,driver,cutoff_date,invoiced",
    { order: ["cutoff_date", false], limit: 1000 },
  );
export const useCharges = () =>
  useTable<ChargeRow>("load_charges", "*", {
    order: ["created_at", false],
    limit: 5000,
    live: true,
  });
export const useRateCards = () =>
  useTable<RateCardRow>("accessorial_rate_cards", "*", { order: ["charge_type", true] });
export const useClientsLite = () =>
  useTable<{ id: string; name: string }>("trailer_clients", "id,name", { order: ["name", true] });
