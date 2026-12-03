/**
 * Motive, Samsara and Geotab API clients (server-only).
 *
 * Each provider exposes the same three operations:
 *   verify(creds)   — authenticate and return the account name; throws on bad credentials
 *   snapshot(creds) — current vehicle/driver positions + HOS clocks, normalised
 *
 * Parsing is deliberately tolerant (every field optional, units converted here) because
 * provider payloads vary by plan/fleet. Endpoint paths follow each vendor's public REST
 * docs; they have NOT been exercised against live accounts from this codebase — run
 * "Test connection" with real credentials before relying on a feed.
 */

export type Provider = "motive" | "samsara" | "geotab";

export type Creds = {
  /** Motive: API key. Samsara: API token. Geotab: password. */
  secret: string;
  /** Geotab only */
  username?: string;
  database?: string;
  server?: string;
};

export type SnapAsset = {
  kind: "tractor" | "trailer" | "driver";
  external_id: string;
  name: string | null;
  latitude: number | null;
  longitude: number | null;
  speed_mph: number | null;
  heading_deg: number | null;
  odometer_miles: number | null;
  located_at: string | null;
  address: string | null;
  paired_driver_external_id: string | null;
};

export type SnapHos = {
  driver_external_id: string;
  driver_name: string | null;
  duty_status: "OFF_DUTY" | "SLEEPER" | "DRIVING" | "ON_DUTY" | "PERSONAL_CONVEYANCE" | "YARD_MOVE";
  drive_remaining_min: number | null;
  shift_remaining_min: number | null;
  cycle_remaining_min: number | null;
  break_due_in_min: number | null;
  violations: string[];
};

export type Snapshot = { assets: SnapAsset[]; hos: SnapHos[]; warnings: string[] };

type J = Record<string, unknown>;
const isObj = (v: unknown): v is J => typeof v === "object" && v !== null && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
};
const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" ? String(v) : null;
const iso = (v: unknown): string | null => {
  const s = str(v);
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const KMH = 0.621371;
const M_TO_MI = 0.000621371;
const msToMin = (v: unknown) => {
  const n = num(v);
  return n === null ? null : Math.max(0, Math.round(n / 60_000));
};
const secToMin = (v: unknown) => {
  const n = num(v);
  return n === null ? null : Math.max(0, Math.round(n / 60));
};

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

async function http(url: string, init: RequestInit, label: string): Promise<unknown> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20_000);
  try {
    const res = await fetch(url, { ...init, signal: ctl.signal });
    if (res.status === 401 || res.status === 403)
      throw new ProviderError(`${label}: credentials rejected (HTTP ${res.status}).`, res.status);
    if (res.status === 429)
      throw new ProviderError(`${label}: rate limited — will retry next sync.`, 429);
    if (!res.ok) throw new ProviderError(`${label}: HTTP ${res.status}.`, res.status);
    return await res.json();
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    if (e instanceof Error && e.name === "AbortError")
      throw new ProviderError(`${label}: timed out.`);
    throw new ProviderError(`${label}: ${e instanceof Error ? e.message : "network error"}.`);
  } finally {
    clearTimeout(timer);
  }
}

// ===========================================================================
// Motive  (https://developer.gomotive.com) — auth: X-Api-Key header
// ===========================================================================
const MOTIVE = "https://api.gomotive.com";
const motiveHeaders = (c: Creds) => ({ "X-Api-Key": c.secret, Accept: "application/json" });

async function motivePages(c: Creds, path: string, listKey: string, max = 20): Promise<J[]> {
  const out: J[] = [];
  for (let page = 1; page <= max; page++) {
    const sep = path.includes("?") ? "&" : "?";
    const body = await http(
      `${MOTIVE}${path}${sep}per_page=100&page_no=${page}`,
      { headers: motiveHeaders(c) },
      "Motive",
    );
    const items = isObj(body) ? arr(body[listKey]) : [];
    out.push(...items.filter(isObj));
    if (items.length < 100) break;
  }
  return out;
}

const motiveDuty = (s: unknown): SnapHos["duty_status"] => {
  const v = (str(s) ?? "").toLowerCase();
  if (v.startsWith("driv")) return "DRIVING";
  if (v.includes("sleep")) return "SLEEPER";
  if (v.includes("personal")) return "PERSONAL_CONVEYANCE";
  if (v.includes("yard")) return "YARD_MOVE";
  if (v.includes("on_duty") || v === "on duty" || v === "on") return "ON_DUTY";
  return "OFF_DUTY";
};

const motive = {
  async verify(c: Creds): Promise<string> {
    const body = await http(`${MOTIVE}/v1/companies`, { headers: motiveHeaders(c) }, "Motive");
    const co = isObj(body) ? (isObj(body["company"]) ? body["company"] : body) : {};
    return str((co as J)["name"]) ?? "Motive account";
  },
  async snapshot(c: Creds, wantHos: boolean): Promise<Snapshot> {
    const warnings: string[] = [];
    const assets: SnapAsset[] = [];
    for (const row of await motivePages(c, "/v1/vehicle_locations", "vehicles")) {
      const v = isObj(row["vehicle"]) ? row["vehicle"] : row;
      const loc = isObj(v["current_location"]) ? v["current_location"] : {};
      const drv = isObj(v["current_driver"]) ? v["current_driver"] : null;
      const id = str(v["id"]);
      if (!id) continue;
      assets.push({
        kind: "tractor",
        external_id: id,
        name: str(v["number"]) ?? str(v["name"]),
        latitude: num(loc["lat"]),
        longitude: num(loc["lon"]) ?? num(loc["lng"]),
        speed_mph: num(loc["speed"]),
        heading_deg: num(loc["bearing"]),
        odometer_miles: num(loc["odometer"]) ?? num(v["odometer"]),
        located_at: iso(loc["located_at"]),
        address: str(loc["description"]),
        paired_driver_external_id: drv ? str(drv["id"]) : null,
      });
    }
    try {
      for (const row of await motivePages(c, "/v1/assets", "assets")) {
        const a = isObj(row["asset"]) ? row["asset"] : row;
        const loc = isObj(a["current_location"]) ? a["current_location"] : {};
        const id = str(a["id"]);
        if (!id) continue;
        assets.push({
          kind: "trailer",
          external_id: id,
          name: str(a["name"]) ?? str(a["number"]),
          latitude: num(loc["lat"]),
          longitude: num(loc["lon"]) ?? num(loc["lng"]),
          speed_mph: num(loc["speed"]),
          heading_deg: num(loc["bearing"]),
          odometer_miles: null,
          located_at: iso(loc["located_at"]),
          address: str(loc["description"]),
          paired_driver_external_id: null,
        });
      }
    } catch (e) {
      warnings.push(`Trailer assets skipped: ${e instanceof Error ? e.message : "unavailable"}`);
    }
    const hos: SnapHos[] = [];
    if (wantHos) {
      try {
        for (const row of await motivePages(c, "/v1/available_time", "users")) {
          const u = isObj(row["user"]) ? row["user"] : row;
          const id = str(u["id"]);
          if (!id) continue;
          const t = isObj(u["available_time"]) ? u["available_time"] : u;
          hos.push({
            driver_external_id: id,
            driver_name:
              [str(u["first_name"]), str(u["last_name"])].filter(Boolean).join(" ") || null,
            duty_status: motiveDuty(u["duty_status"] ?? t["duty_status"]),
            // Motive reports available time in seconds.
            drive_remaining_min: secToMin(t["drive"]),
            shift_remaining_min: secToMin(t["shift"]),
            cycle_remaining_min: secToMin(t["cycle"]),
            break_due_in_min: secToMin(t["break"]),
            violations: [],
          });
        }
      } catch (e) {
        warnings.push(`HOS skipped: ${e instanceof Error ? e.message : "unavailable"}`);
      }
    }
    return { assets, hos, warnings };
  },
};

// ===========================================================================
// Samsara  (https://developers.samsara.com) — auth: Bearer token
// ===========================================================================
const SAMSARA = "https://api.samsara.com";
const samsaraHeaders = (c: Creds) => ({
  Authorization: `Bearer ${c.secret}`,
  Accept: "application/json",
});

async function samsaraPages(c: Creds, path: string, max = 20): Promise<J[]> {
  const out: J[] = [];
  let after: string | null = null;
  for (let i = 0; i < max; i++) {
    const sep = path.includes("?") ? "&" : "?";
    const url: string = `${SAMSARA}${path}${after ? `${sep}after=${encodeURIComponent(after)}` : ""}`;
    const body = await http(url, { headers: samsaraHeaders(c) }, "Samsara");
    if (!isObj(body)) break;
    out.push(...arr(body["data"]).filter(isObj));
    const p: J = isObj(body["pagination"]) ? body["pagination"] : {};
    if (p["hasNextPage"] === true && str(p["endCursor"])) after = str(p["endCursor"]);
    else break;
  }
  return out;
}

const samsaraDuty = (s: unknown): SnapHos["duty_status"] => {
  switch ((str(s) ?? "").toLowerCase()) {
    case "driving":
      return "DRIVING";
    case "onduty":
      return "ON_DUTY";
    case "sleeperbed":
      return "SLEEPER";
    case "personalconveyance":
      return "PERSONAL_CONVEYANCE";
    case "yardmove":
      return "YARD_MOVE";
    default:
      return "OFF_DUTY";
  }
};

const samsara = {
  async verify(c: Creds): Promise<string> {
    const body = await http(
      `${SAMSARA}/fleet/drivers?limit=1`,
      { headers: samsaraHeaders(c) },
      "Samsara",
    );
    if (!isObj(body)) throw new ProviderError("Samsara: unexpected response.");
    return "Samsara organization";
  },
  async snapshot(c: Creds, wantHos: boolean): Promise<Snapshot> {
    const warnings: string[] = [];
    const assets: SnapAsset[] = [];
    const odo = new Map<string, number>();
    try {
      for (const row of await samsaraPages(c, "/fleet/vehicles/stats?types=obdOdometerMeters")) {
        const id = str(row["id"]);
        const o = isObj(row["obdOdometerMeters"]) ? num(row["obdOdometerMeters"]["value"]) : null;
        if (id && o !== null) odo.set(id, o * M_TO_MI);
      }
    } catch (e) {
      warnings.push(`Odometer skipped: ${e instanceof Error ? e.message : "unavailable"}`);
    }
    for (const row of await samsaraPages(c, "/fleet/vehicles/locations")) {
      const id = str(row["id"]);
      const loc = isObj(row["location"]) ? row["location"] : {};
      if (!id) continue;
      const rev = isObj(loc["reverseGeo"]) ? loc["reverseGeo"] : {};
      assets.push({
        kind: "tractor",
        external_id: id,
        name: str(row["name"]),
        latitude: num(loc["latitude"]),
        longitude: num(loc["longitude"]),
        speed_mph: num(loc["speed"]) ?? num(loc["speedMilesPerHour"]),
        heading_deg: num(loc["heading"]),
        odometer_miles: odo.get(id) ?? null,
        located_at: iso(loc["time"]),
        address: str(rev["formattedLocation"]),
        paired_driver_external_id: null,
      });
    }
    try {
      for (const row of await samsaraPages(c, "/fleet/trailers/stats?types=gps")) {
        const id = str(row["id"]);
        const g = isObj(row["gps"]) ? row["gps"] : null;
        if (!id || !g) continue;
        assets.push({
          kind: "trailer",
          external_id: id,
          name: str(row["name"]),
          latitude: num(g["latitude"]),
          longitude: num(g["longitude"]),
          speed_mph: num(g["speedMilesPerHour"]),
          heading_deg: num(g["headingDegrees"]),
          odometer_miles: null,
          located_at: iso(g["time"]),
          address: null,
          paired_driver_external_id: null,
        });
      }
    } catch (e) {
      warnings.push(`Trailer GPS skipped: ${e instanceof Error ? e.message : "unavailable"}`);
    }
    const hos: SnapHos[] = [];
    if (wantHos) {
      try {
        for (const row of await samsaraPages(c, "/fleet/hos/clocks")) {
          const d = isObj(row["driver"]) ? row["driver"] : {};
          const id = str(d["id"]);
          if (!id) continue;
          const ck = isObj(row["clocks"]) ? row["clocks"] : {};
          const part = (k: string) => (isObj(ck[k]) ? (ck[k] as J) : {});
          const cur = isObj(row["currentDutyStatus"]) ? row["currentDutyStatus"] : {};
          const vio = isObj(row["violations"]) ? row["violations"] : {};
          const v: string[] = [];
          if (msToMin(vio["driveViolationDurationMs"])) v.push("Drive-time violation");
          if (msToMin(vio["shiftViolationDurationMs"])) v.push("Shift violation");
          if (msToMin(vio["cycleViolationDurationMs"])) v.push("Cycle violation");
          hos.push({
            driver_external_id: id,
            driver_name: str(d["name"]),
            duty_status: samsaraDuty(cur["hosStatusType"]),
            drive_remaining_min: msToMin(part("drive")["driveRemainingDurationMs"]),
            shift_remaining_min: msToMin(part("shift")["shiftRemainingDurationMs"]),
            cycle_remaining_min: msToMin(part("cycle")["cycleRemainingDurationMs"]),
            break_due_in_min: msToMin(part("break")["timeUntilBreakDurationMs"]),
            violations: v,
          });
        }
      } catch (e) {
        warnings.push(`HOS skipped: ${e instanceof Error ? e.message : "unavailable"}`);
      }
    }
    return { assets, hos, warnings };
  },
};

// ===========================================================================
// Geotab  (https://developers.geotab.com) — JSON-RPC, session credentials
// ===========================================================================
type GeoSession = {
  url: string;
  credentials: { database: string; userName: string; sessionId: string };
};

async function geoCall(url: string, method: string, params: J): Promise<unknown> {
  const body = await http(
    `${url}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ method, params }),
    },
    "Geotab",
  );
  if (isObj(body) && isObj(body["error"])) {
    const msg = str((body["error"] as J)["message"]) ?? "request failed";
    throw new ProviderError(
      `Geotab: ${msg}`,
      /invalid|password|authent/i.test(msg) ? 401 : undefined,
    );
  }
  return isObj(body) ? body["result"] : null;
}

async function geoAuth(c: Creds): Promise<GeoSession> {
  if (!c.username || !c.database)
    throw new ProviderError("Geotab needs a database name and username.");
  const host = (
    c.server && /^[a-z0-9.-]+$/i.test(c.server) ? c.server : "my.geotab.com"
  ).toLowerCase();
  if (!host.endsWith("geotab.com"))
    throw new ProviderError("Geotab server must be a geotab.com host.");
  const first = (await geoCall(`https://${host}/apiv1`, "Authenticate", {
    database: c.database,
    userName: c.username,
    password: c.secret,
  })) as J | null;
  if (!first || !isObj(first["credentials"]))
    throw new ProviderError("Geotab: authentication failed.", 401);
  const redirect = str(first["path"]);
  const finalHost =
    redirect &&
    redirect !== "ThisServer" &&
    /^[a-z0-9.-]+$/i.test(redirect) &&
    redirect.endsWith("geotab.com")
      ? redirect
      : host;
  const cr = first["credentials"] as J;
  return {
    url: `https://${finalHost}/apiv1`,
    credentials: {
      database: str(cr["database"]) ?? c.database,
      userName: str(cr["userName"]) ?? c.username,
      sessionId: str(cr["sessionId"]) ?? "",
    },
  };
}

const geotab = {
  async verify(c: Creds): Promise<string> {
    const s = await geoAuth(c);
    return `Geotab · ${s.credentials.database}`;
  },
  async snapshot(c: Creds, wantHos: boolean): Promise<Snapshot> {
    const warnings: string[] = [];
    const s = await geoAuth(c);
    const get = (typeName: string, search?: J) =>
      geoCall(s.url, "Get", {
        typeName,
        credentials: s.credentials,
        ...(search ? { search } : {}),
      }).then(arr);
    const names = new Map<string, string>();
    for (const d of await get("Device"))
      if (isObj(d) && str(d["id"])) names.set(str(d["id"])!, str(d["name"]) ?? "");
    const assets: SnapAsset[] = [];
    for (const r of await get("DeviceStatusInfo")) {
      if (!isObj(r)) continue;
      const dev = isObj(r["device"]) ? r["device"] : {};
      const id = str(dev["id"]);
      if (!id) continue;
      const kmh = num(r["speed"]);
      const drv = isObj(r["driver"]) ? str(r["driver"]["id"]) : null;
      assets.push({
        kind: "tractor",
        external_id: id,
        name: names.get(id) || null,
        latitude: num(r["latitude"]),
        longitude: num(r["longitude"]),
        speed_mph: kmh === null ? null : Math.round(kmh * KMH * 10) / 10,
        heading_deg: num(r["bearing"]),
        odometer_miles: null,
        located_at: iso(r["dateTime"]),
        address: null,
        paired_driver_external_id: drv && drv !== "UnknownDriverId" ? drv : null,
      });
    }
    const hos: SnapHos[] = [];
    if (wantHos) {
      try {
        const users = (await get("User", { isDriver: true })).filter(isObj);
        for (const u of users) {
          const id = str(u["id"]);
          if (!id) continue;
          const av = (await get("DutyStatusAvailability", { userSearch: { id } })).find(isObj) as
            J | undefined;
          if (!av) continue;
          hos.push({
            driver_external_id: id,
            driver_name:
              [str(u["firstName"]), str(u["lastName"])].filter(Boolean).join(" ") || str(u["name"]),
            duty_status: "OFF_DUTY", // availability carries clocks, not current status
            drive_remaining_min: secToMin(av["drive"]),
            shift_remaining_min: secToMin(av["duty"]),
            cycle_remaining_min: secToMin(av["cycle"]),
            break_due_in_min: secToMin(av["rest"]),
            violations: [],
          });
        }
      } catch (e) {
        warnings.push(`HOS skipped: ${e instanceof Error ? e.message : "unavailable"}`);
      }
    }
    return { assets, hos, warnings };
  },
};

export const providers = { motive, samsara, geotab } as const;
