/* eslint-disable @typescript-eslint/no-explicit-any -- generated Database types lag behind this schema; regenerate after applying migration 0006 */
/**
 * Pull one telematics connection: store positions, map assets to our drivers/tractors/trailers,
 * feed the existing load-matching pipeline, open/close geofence visits, and refresh HOS clocks.
 * Server-only; takes a service-role client.
 */
import { decryptSecret } from "./crypto.server";
import {
  providers,
  ProviderError,
  type Creds,
  type Provider,
  type SnapAsset,
} from "./providers.server";
import { detectTransitions, type Fence, type OpenVisit } from "@/lib/eta";

type Admin = {
  from: (t: string) => any;
  rpc: (
    fn: string,
    args?: Record<string, unknown>,
  ) => Promise<{ data: any; error: { message: string } | null }>;
};

export type SyncResult = {
  ok: boolean;
  assets: number;
  hos: number;
  arrivals: number;
  departures: number;
  warnings: string[];
  error?: string;
};

const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

export async function loadCreds(
  admin: Admin,
  conn: {
    id: string;
    provider: Provider;
    geotab_database: string | null;
    geotab_server: string | null;
    account_name?: string | null;
  },
): Promise<Creds> {
  const { data, error } = await admin
    .from("telematics_credentials")
    .select("secret_encrypted")
    .eq("connection_id", conn.id)
    .maybeSingle();
  if (error || !data) throw new Error("No stored credentials for this connection.");
  const s = await decryptSecret(data.secret_encrypted as string);
  return {
    secret: s["secret"] ?? "",
    username: s["username"],
    database: conn.geotab_database ?? s["database"],
    server: conn.geotab_server ?? undefined,
  };
}

export async function syncConnection(
  admin: Admin,
  connectionId: string,
  now = new Date(),
): Promise<SyncResult> {
  const { data: conn } = await admin
    .from("telematics_connections")
    .select("*")
    .eq("id", connectionId)
    .maybeSingle();
  if (!conn)
    return {
      ok: false,
      assets: 0,
      hos: 0,
      arrivals: 0,
      departures: 0,
      warnings: [],
      error: "Connection not found",
    };
  if (conn.status === "DISABLED")
    return {
      ok: false,
      assets: 0,
      hos: 0,
      arrivals: 0,
      departures: 0,
      warnings: [],
      error: "Connection disabled",
    };
  const companyId = conn.company_id as string;
  const provider = conn.provider as Provider;
  const warnings: string[] = [];

  try {
    const creds = await loadCreds(admin, conn);
    const snap = await providers[provider].snapshot(creds, Boolean(conn.sync_hos));
    warnings.push(...snap.warnings);

    // --- our own records to map onto ----------------------------------------------------
    const { data: company } = await admin
      .from("companies")
      .select("tenant_id")
      .eq("id", companyId)
      .maybeSingle();
    const [{ data: drivers }, { data: tractors }, { data: fences }, { data: openVisits }] =
      await Promise.all([
        admin
          .from("drivers")
          .select("id,name")
          .eq("tenant_id", company?.tenant_id ?? "")
          .eq("active", true),
        admin.from("tractors").select("id,unit_number").eq("company_id", companyId),
        admin
          .from("geofences")
          .select("id,center_lat,center_lng,radius_meters")
          .eq("company_id", companyId),
        admin
          .from("geofence_visits")
          .select("id,geofence_id,external_id,arrived_at")
          .eq("company_id", companyId)
          .is("departed_at", null),
      ]);
    const driverByName = new Map<string, string>(
      (drivers ?? []).map((d: { id: string; name: string }) => [norm(d.name), d.id]),
    );
    const tractorByUnit = new Map<string, string>(
      (tractors ?? []).map((t: { id: string; unit_number: string }) => [norm(t.unit_number), t.id]),
    );
    const fenceList: Fence[] = (fences ?? []).map(
      (f: { id: string; center_lat: number; center_lng: number; radius_meters: number }) => ({
        id: f.id,
        center: { lat: f.center_lat, lng: f.center_lng },
        radiusM: f.radius_meters,
      }),
    );

    // driver external id -> our driver id (from HOS names; Motive/Samsara supply names there)
    const driverExtToId = new Map<string, string>();
    for (const h of snap.hos) {
      const id = driverByName.get(norm(h.driver_name));
      if (id) driverExtToId.set(h.driver_external_id, id);
    }

    // --- assets ---------------------------------------------------------------------------
    let arrivals = 0,
      departures = 0;
    const rows = snap.assets.map((a: SnapAsset) => ({
      company_id: companyId,
      connection_id: conn.id,
      provider,
      kind: a.kind,
      external_id: a.external_id,
      name: a.name,
      tractor_id: a.kind === "tractor" ? (tractorByUnit.get(norm(a.name)) ?? null) : null,
      driver_id: a.paired_driver_external_id
        ? (driverExtToId.get(a.paired_driver_external_id) ?? null)
        : null,
      trailer_number: a.kind === "trailer" ? a.name : null,
      last_latitude: a.latitude,
      last_longitude: a.longitude,
      last_speed_mph: a.speed_mph,
      last_heading_deg: a.heading_deg,
      last_odometer_miles: a.odometer_miles,
      last_located_at: a.located_at,
      last_address: a.address,
      paired_driver_external_id: a.paired_driver_external_id,
    }));
    if (rows.length) {
      const { error } = await admin
        .from("telematics_assets")
        .upsert(rows, { onConflict: "connection_id,kind,external_id" });
      if (error) throw new Error(`Saving assets failed: ${error.message}`);
    }

    for (const a of snap.assets) {
      if (a.latitude === null || a.longitude === null || !a.located_at) continue;
      // Existing pipeline: stores the ping (history), matches an open load, sets ETA/geofence presence.
      const { error } = await admin.rpc("ingest_tracking_event", {
        p_company_id: companyId,
        p_external_id: a.name ?? a.external_id,
        p_latitude: a.latitude,
        p_longitude: a.longitude,
        p_speed_mph: a.speed_mph ?? 0,
        p_heading_deg: a.heading_deg ?? 0,
        p_recorded_at: a.located_at,
        p_asset_type: a.kind,
        p_provider: provider,
        p_raw_payload: { source: "api-sync", external_id: a.external_id },
      });
      if (error) warnings.push(`ping ${a.name ?? a.external_id}: ${error.message}`);

      // Arrival / departure detection against company geofences.
      const key = `${provider}:${a.kind}:${a.external_id}`;
      const mine: OpenVisit[] = (openVisits ?? []).filter(
        (v: { external_id: string }) => v.external_id === key,
      );
      const t = detectTransitions(
        {
          at: a.located_at,
          position: { lat: a.latitude, lng: a.longitude },
          speedMph: a.speed_mph,
        },
        fenceList,
        mine,
      );
      for (const arr of t.arrivals) {
        const { error: e } = await admin.from("geofence_visits").insert({
          company_id: companyId,
          geofence_id: arr.geofence_id,
          external_id: key,
          asset_kind: a.kind,
          arrived_at: arr.at,
        });
        if (!e) arrivals++;
      }
      for (const dep of t.departures) {
        const { error: e } = await admin
          .from("geofence_visits")
          .update({ departed_at: dep.at })
          .eq("id", dep.visit_id)
          .eq("company_id", companyId)
          .is("departed_at", null);
        if (!e) departures++;
      }
    }

    // Odometer onto our tractor records (drives maintenance schedules).
    for (const a of snap.assets) {
      if (a.kind !== "tractor" || a.odometer_miles === null) continue;
      const tid = tractorByUnit.get(norm(a.name));
      if (tid)
        await admin
          .from("tractors")
          .update({
            odometer_miles: Math.round(a.odometer_miles),
            odometer_at: a.located_at ?? now.toISOString(),
          })
          .eq("id", tid)
          .eq("company_id", companyId);
    }

    // --- HOS ---------------------------------------------------------------------------------
    let hosCount = 0;
    for (const h of snap.hos) {
      const driverId = driverExtToId.get(h.driver_external_id);
      if (!driverId) {
        warnings.push(`HOS: no matching driver named "${h.driver_name ?? h.driver_external_id}"`);
        continue;
      }
      const { error } = await admin.from("driver_hos_status").upsert(
        {
          company_id: companyId,
          driver_id: driverId,
          connection_id: conn.id,
          duty_status: h.duty_status,
          drive_remaining_min: h.drive_remaining_min,
          shift_remaining_min: h.shift_remaining_min,
          cycle_remaining_min: h.cycle_remaining_min,
          break_due_in_min: h.break_due_in_min,
          violations: h.violations,
          source: "provider",
          as_of: now.toISOString(),
        },
        { onConflict: "company_id,driver_id" },
      );
      if (!error) hosCount++;
    }

    await admin
      .from("telematics_connections")
      .update({ status: "CONNECTED", last_synced_at: now.toISOString(), last_error: null })
      .eq("id", conn.id);
    return { ok: true, assets: snap.assets.length, hos: hosCount, arrivals, departures, warnings };
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Sync failed";
    const fatal = e instanceof ProviderError && (e.status === 401 || e.status === 403);
    await admin
      .from("telematics_connections")
      .update({ status: fatal ? "ERROR" : conn.status, last_error: msg })
      .eq("id", conn.id);
    return { ok: false, assets: 0, hos: 0, arrivals: 0, departures: 0, warnings, error: msg };
  }
}
