import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Radio, RefreshCw, Plug, Trash2, ExternalLink } from "lucide-react";
import { guard } from "@/lib/route-guard";
import { useGeofences as useIntegrationsGeofences } from "@/hooks/use-integrations";
import {
  useConnections,
  useTelematicsAssets,
  useHosStatus,
  useDutyEvents,
  useVisits,
  useDriversLite,
  useLocationHistory,
  insertRow,
  updateRow,
  invalidateOps,
  type Connection,
  type TAsset,
} from "@/hooks/use-operations";
import {
  connectTelematics,
  disconnectTelematics,
  syncTelematicsNow,
} from "@/lib/telematics.functions";
import {
  computeHos,
  fmtMinutes,
  hosAvailability,
  type CycleRule,
  type DutySegment,
  type DutyStatus,
} from "@/lib/hos";
import { estimateEta } from "@/lib/eta";
import {
  Card,
  Empty,
  FormModal,
  Pill,
  Stat,
  Table,
  Tabs,
  btnCls,
  btnPrimary,
  fmtDT,
  fromLocalInput,
  inputCls,
  toLocalInput,
  type Tone,
} from "@/components/ops-ui";

export const Route = createFileRoute("/_authenticated/telematics")({
  beforeLoad: guard({ roles: ["owner", "admin", "dispatcher"], product: "trailer" }),
  head: () => ({ meta: [{ title: "Telematics & HOS — Me Do Logistics" }] }),
  component: TelematicsPage,
});

type Tab = "live" | "hos" | "visits" | "history" | "connections";
const ago = (iso: string | null) => {
  if (!iso) return "never";
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  return m < 1
    ? "just now"
    : m < 60
      ? `${m}m ago`
      : m < 1440
        ? `${Math.round(m / 60)}h ago`
        : `${Math.round(m / 1440)}d ago`;
};
const stale = (iso: string | null) => !iso || Date.now() - new Date(iso).getTime() > 30 * 60_000;
const DUTY: { value: DutyStatus; label: string }[] = [
  { value: "OFF_DUTY", label: "Off duty" },
  { value: "SLEEPER", label: "Sleeper" },
  { value: "DRIVING", label: "Driving" },
  { value: "ON_DUTY", label: "On duty (not driving)" },
  { value: "YARD_MOVE", label: "Yard move" },
  { value: "PERSONAL_CONVEYANCE", label: "Personal conveyance" },
];

function TelematicsPage() {
  const [tab, setTab] = useState<Tab>("live");
  const conns = useConnections();
  const hos = useHosStatus();
  const violations = (hos.data ?? []).filter((h) => h.violations.length > 0).length;
  return (
    <div className="p-4 md:p-6 space-y-4">
      <div>
        <h1 className="text-lg font-semibold flex items-center gap-2">
          <Radio className="h-5 w-5" /> Telematics & HOS
        </h1>
        <p className="text-sm text-muted-foreground">
          Live driver, truck and trailer positions from Motive, Samsara and Geotab; automatic
          arrival / departure detection; ETAs; and driver hours-of-service availability.
        </p>
      </div>
      {conns.data && conns.data.length === 0 && (
        <div className="rounded-md border border-primary/30 bg-primary/10 p-3 text-sm">
          No telematics provider connected yet — go to the{" "}
          <button className="underline" onClick={() => setTab("connections")}>
            Connections
          </button>{" "}
          tab.
        </div>
      )}
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { key: "live", label: "Live fleet" },
          { key: "hos", label: "Hours of service", badge: violations },
          { key: "visits", label: "Arrivals & departures" },
          { key: "history", label: "Location history" },
          { key: "connections", label: "Connections" },
        ]}
      />
      {tab === "live" && <LiveTab />}
      {tab === "hos" && <HosTab />}
      {tab === "visits" && <VisitsTab />}
      {tab === "history" && <HistoryTab />}
      {tab === "connections" && <ConnectionsTab />}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
function LiveTab() {
  const { data: assets = [] } = useTelematicsAssets();
  const { data: drivers = [] } = useDriversLite();
  const { data: hos = [] } = useHosStatus();
  const { data: fences = [] } = useIntegrationsGeofences();
  const [kind, setKind] = useState<"all" | "tractor" | "trailer">("all");
  const [dest, setDest] = useState("");
  const target = fences.find((f) => f.id === dest);
  const shown = assets.filter((a) => kind === "all" || a.kind === kind);
  const live = assets.filter((a) => !stale(a.last_located_at)).length;
  const moving = assets.filter(
    (a) => (a.last_speed_mph ?? 0) > 3 && !stale(a.last_located_at),
  ).length;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Stat label="Assets tracked" value={assets.length} />
        <Stat label="Reporting (30 min)" value={live} tone="ok" />
        <Stat label="Moving" value={moving} tone="info" />
        <Stat
          label="Silent > 30 min"
          value={assets.length - live}
          tone={assets.length - live ? "warn" : undefined}
        />
      </div>
      <Card
        title="Live positions"
        actions={
          <>
            <select
              className={inputCls + " !w-auto"}
              value={kind}
              onChange={(e) => setKind(e.target.value as typeof kind)}
            >
              <option value="all">All assets</option>
              <option value="tractor">Trucks</option>
              <option value="trailer">Trailers</option>
            </select>
            <select
              className={inputCls + " !w-auto"}
              value={dest}
              onChange={(e) => setDest(e.target.value)}
            >
              <option value="">ETA to…</option>
              {fences.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </>
        }
      >
        {shown.length === 0 ? (
          <Empty>No assets yet. Connect a provider and run a sync.</Empty>
        ) : (
          <Table
            head={[
              "Asset",
              "Type",
              "Driver",
              "Location",
              "Speed",
              "Last ping",
              dest ? "ETA" : "Odometer",
              "Map",
            ]}
          >
            {shown.map((a) => {
              const drv = drivers.find((d) => d.id === a.driver_id);
              const h = hos.find((x) => x.driver_id === a.driver_id);
              const eta =
                target && a.last_latitude !== null && a.last_longitude !== null
                  ? estimateEta({
                      from: { lat: a.last_latitude, lng: a.last_longitude },
                      to: { lat: target.center_lat, lng: target.center_lng },
                      now: new Date().toISOString(),
                      avgMph: a.last_speed_mph,
                      hosDriveRemainingMin: h?.drive_remaining_min ?? null,
                    })
                  : null;
              return (
                <tr key={a.id}>
                  <td className="py-2 pr-3 font-medium">
                    {a.name ?? a.external_id}
                    <div className="text-[10px] text-muted-foreground">{a.provider}</div>
                  </td>
                  <td className="py-2 pr-3 text-xs">{a.kind}</td>
                  <td className="py-2 pr-3 text-xs">{drv?.name ?? "—"}</td>
                  <td className="py-2 pr-3 text-xs max-w-[240px]">
                    {a.last_address ??
                      (a.last_latitude !== null
                        ? `${a.last_latitude?.toFixed(4)}, ${a.last_longitude?.toFixed(4)}`
                        : "—")}
                  </td>
                  <td className="py-2 pr-3 text-xs">
                    {a.last_speed_mph !== null ? `${Math.round(a.last_speed_mph)} mph` : "—"}
                  </td>
                  <td className="py-2 pr-3">
                    <Pill tone={stale(a.last_located_at) ? "warn" : "ok"}>
                      {ago(a.last_located_at)}
                    </Pill>
                  </td>
                  <td className="py-2 pr-3 text-xs">
                    {dest ? (
                      eta ? (
                        <>
                          {fmtDT(eta.eta)}
                          <div className="text-muted-foreground">
                            {eta.roadMiles} mi{eta.includesRest ? " · incl. 10h reset" : ""}
                          </div>
                        </>
                      ) : (
                        "—"
                      )
                    ) : a.last_odometer_miles ? (
                      `${Math.round(a.last_odometer_miles).toLocaleString()} mi`
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="py-2">
                    {a.last_latitude !== null && (
                      <a
                        className={btnCls}
                        target="_blank"
                        rel="noopener noreferrer"
                        href={`https://www.google.com/maps?q=${a.last_latitude},${a.last_longitude}`}
                      >
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </td>
                </tr>
              );
            })}
          </Table>
        )}
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
function HosTab() {
  const qc = useQueryClient();
  const { data: drivers = [] } = useDriversLite();
  const { data: hos = [] } = useHosStatus();
  const { data: events = [] } = useDutyEvents();
  const [cycle, setCycle] = useState<CycleRule>("70_8");
  const [log, setLog] = useState(false);
  const now = new Date().toISOString();

  const rows = useMemo(
    () =>
      drivers
        .filter((d) => d.active)
        .map((d) => {
          const prov = hos.find((h) => h.driver_id === d.id);
          const segs: DutySegment[] = events
            .filter((e) => e.driver_id === d.id)
            .map((e) => ({
              status: e.status as DutyStatus,
              started_at: e.started_at,
              ended_at: e.ended_at,
            }));
          if (
            prov &&
            (segs.length === 0 || Date.now() - new Date(prov.as_of).getTime() < 60 * 60_000)
          ) {
            return {
              d,
              source: "provider" as const,
              asOf: prov.as_of,
              duty: prov.duty_status,
              drive: prov.drive_remaining_min,
              shift: prov.shift_remaining_min,
              cyc: prov.cycle_remaining_min,
              brk: prov.break_due_in_min,
              viol: prov.violations,
            };
          }
          if (segs.length) {
            const c = computeHos(segs, now, cycle);
            return {
              d,
              source: "computed" as const,
              asOf: now,
              duty: c.duty_status,
              drive: c.drive_remaining_min,
              shift: c.shift_remaining_min,
              cyc: c.cycle_remaining_min,
              brk: c.break_due_in_min,
              viol: c.violations,
            };
          }
          return {
            d,
            source: "none" as const,
            asOf: null,
            duty: null,
            drive: null,
            shift: null,
            cyc: null,
            brk: null,
            viol: [] as string[],
          };
        }),
    [drivers, hos, events, cycle, now],
  );

  const avTone = (r: (typeof rows)[number]): { t: Tone; l: string } => {
    if (r.drive === null) return { t: "mute", l: "No data" };
    const a = hosAvailability(
      {
        drive_remaining_min: r.drive,
        shift_remaining_min: r.shift ?? 0,
        cycle_remaining_min: r.cyc ?? 0,
      },
      240,
    );
    return a === "AVAILABLE"
      ? { t: "ok", l: "Available" }
      : a === "LIMITED"
        ? { t: "warn", l: "Limited" }
        : { t: "bad", l: "Out of hours" };
  };

  return (
    <Card
      title="Driver hours of service"
      actions={
        <>
          <select
            className={inputCls + " !w-auto"}
            value={cycle}
            onChange={(e) => setCycle(e.target.value as CycleRule)}
            title="Cycle used for manually logged duty status"
          >
            <option value="70_8">70 h / 8 day</option>
            <option value="60_7">60 h / 7 day</option>
          </select>
          <button className={btnPrimary} onClick={() => setLog(true)}>
            Log duty status
          </button>
        </>
      }
    >
      <p className="text-xs text-muted-foreground mb-3">
        Provider clocks (Motive / Samsara / Geotab) are used when fresh. Otherwise clocks are
        calculated from duty status logged here. Calculated clocks are an aid for planning — they
        are not a certified ELD record.
      </p>
      {rows.length === 0 ? (
        <Empty>No active drivers.</Empty>
      ) : (
        <Table
          head={[
            "Driver",
            "Status",
            "Drive left",
            "Shift left",
            "Cycle left",
            "Break due in",
            "Availability",
            "Source",
            "Violations",
          ]}
        >
          {rows.map((r) => {
            const a = avTone(r);
            return (
              <tr key={r.d.id}>
                <td className="py-2 pr-3 font-medium">{r.d.name}</td>
                <td className="py-2 pr-3 text-xs">{r.duty?.replace("_", " ") ?? "—"}</td>
                <td className="py-2 pr-3 tabular-nums">{fmtMinutes(r.drive)}</td>
                <td className="py-2 pr-3 tabular-nums">{fmtMinutes(r.shift)}</td>
                <td className="py-2 pr-3 tabular-nums">{fmtMinutes(r.cyc)}</td>
                <td className="py-2 pr-3 tabular-nums">
                  {r.brk !== null && r.brk <= 60 ? (
                    <span className="text-warning">{fmtMinutes(r.brk)}</span>
                  ) : (
                    fmtMinutes(r.brk)
                  )}
                </td>
                <td className="py-2 pr-3">
                  <Pill tone={a.t}>{a.l}</Pill>
                </td>
                <td className="py-2 pr-3 text-xs">
                  {r.source === "none" ? "—" : `${r.source}${r.asOf ? ` · ${ago(r.asOf)}` : ""}`}
                </td>
                <td className="py-2 text-xs">
                  {r.viol.length
                    ? r.viol.map((v) => (
                        <Pill key={v} tone="bad">
                          {v}
                        </Pill>
                      ))
                    : "—"}
                </td>
              </tr>
            );
          })}
        </Table>
      )}
      {log && (
        <FormModal
          title="Log duty status"
          onClose={() => setLog(false)}
          initial={{ started_at: toLocalInput(new Date().toISOString()), status: "ON_DUTY" }}
          fields={[
            {
              name: "driver_id",
              label: "Driver",
              type: "select",
              required: true,
              options: drivers.filter((d) => d.active).map((d) => ({ value: d.id, label: d.name })),
            },
            { name: "status", label: "New status", type: "select", required: true, options: DUTY },
            { name: "started_at", label: "Starting at", type: "datetime-local", required: true },
          ]}
          onSubmit={async (v) => {
            const at = fromLocalInput(String(v["started_at"]))!;
            if (new Date(at).getTime() > Date.now() + 5 * 60_000)
              throw new Error("Start time can't be in the future");
            const open = events.find((e) => e.driver_id === v["driver_id"] && !e.ended_at);
            if (open && new Date(at) <= new Date(open.started_at))
              throw new Error("Must start after the current open entry");
            if (open) await updateRow("hos_duty_events", open.id, { ended_at: at });
            await insertRow("hos_duty_events", {
              driver_id: v["driver_id"],
              status: v["status"],
              started_at: at,
              source: "manual",
            });
            await invalidateOps(qc, "hos_duty_events");
            toast.success("Logged");
          }}
        />
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------
function VisitsTab() {
  const { data: visits = [] } = useVisits();
  const { data: fences = [] } = useIntegrationsGeofences();
  const { data: assets = [] } = useTelematicsAssets();
  const nameOf = (key: string) => {
    const [, kind, ext] = key.split(":");
    return assets.find((a) => a.kind === kind && a.external_id === ext)?.name ?? ext ?? key;
  };
  return (
    <Card title="Automatic arrival & departure detection">
      <p className="text-xs text-muted-foreground mb-3">
        Detected from GPS pings against your geofences (Integrations → Geofences). Departure
        requires leaving the fence by a 10% margin so GPS jitter does not flap. Dwell time feeds
        detention billing.
      </p>
      {visits.length === 0 ? (
        <Empty>No visits recorded yet.</Empty>
      ) : (
        <Table head={["Asset", "Location", "Arrived", "Departed", "Dwell"]}>
          {visits.map((v) => (
            <tr key={v.id}>
              <td className="py-2 pr-3">{nameOf(v.external_id)}</td>
              <td className="py-2 pr-3">
                {fences.find((f) => f.id === v.geofence_id)?.name ?? "—"}
              </td>
              <td className="py-2 pr-3 text-xs">{fmtDT(v.arrived_at)}</td>
              <td className="py-2 pr-3 text-xs">
                {v.departed_at ? fmtDT(v.departed_at) : <Pill tone="info">On site</Pill>}
              </td>
              <td className="py-2 tabular-nums">
                {v.dwell_minutes !== null
                  ? fmtMinutes(v.dwell_minutes)
                  : `${fmtMinutes(Math.round((Date.now() - new Date(v.arrived_at).getTime()) / 60000))} so far`}
              </td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

function HistoryTab() {
  const { data: assets = [] } = useTelematicsAssets();
  const [sel, setSel] = useState<TAsset | null>(null);
  const [hours, setHours] = useState(24);
  const hist = useLocationHistory(sel ? (sel.name ?? sel.external_id) : null, hours);
  return (
    <Card
      title="Driver & truck location history"
      actions={
        <>
          <select
            className={inputCls + " !w-auto"}
            value={sel?.id ?? ""}
            onChange={(e) => setSel(assets.find((a) => a.id === e.target.value) ?? null)}
          >
            <option value="">Select asset…</option>
            {assets.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name ?? a.external_id} ({a.kind})
              </option>
            ))}
          </select>
          <select
            className={inputCls + " !w-auto"}
            value={hours}
            onChange={(e) => setHours(Number(e.target.value))}
          >
            <option value={6}>6 h</option>
            <option value={24}>24 h</option>
            <option value={72}>3 days</option>
            <option value={168}>7 days</option>
          </select>
        </>
      }
    >
      {!sel ? (
        <Empty>Choose an asset.</Empty>
      ) : hist.isLoading ? (
        <Empty>Loading…</Empty>
      ) : (hist.data ?? []).length === 0 ? (
        <Empty>No pings in this window.</Empty>
      ) : (
        <Table head={["Time", "Position", "Speed", "Map"]}>
          {hist.data!.map((p) => (
            <tr key={p.id}>
              <td className="py-1.5 pr-3 text-xs">{fmtDT(p.recorded_at)}</td>
              <td className="py-1.5 pr-3 text-xs tabular-nums">
                {p.latitude?.toFixed(5)}, {p.longitude?.toFixed(5)}
              </td>
              <td className="py-1.5 pr-3 text-xs">
                {p.speed_mph !== null ? `${Math.round(p.speed_mph)} mph` : "—"}
              </td>
              <td className="py-1.5">
                {p.latitude !== null && (
                  <a
                    className="text-xs underline"
                    target="_blank"
                    rel="noopener noreferrer"
                    href={`https://www.google.com/maps?q=${p.latitude},${p.longitude}`}
                  >
                    open
                  </a>
                )}
              </td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------
const PROVIDERS = [
  {
    key: "motive" as const,
    name: "Motive",
    secretLabel: "API key",
    help: "Motive dashboard → Settings → Integrations → API keys. A read-only key is enough.",
  },
  {
    key: "samsara" as const,
    name: "Samsara",
    secretLabel: "API token",
    help: "Samsara dashboard → Settings → API Tokens. Grant read access to Vehicles, Drivers, Trailers, Hours of Service.",
  },
  {
    key: "geotab" as const,
    name: "Geotab",
    secretLabel: "Password",
    help: "Use a dedicated service user with read-only clearance on your MyGeotab database.",
  },
];

function ConnectionsTab() {
  const qc = useQueryClient();
  const { data: conns = [] } = useConnections();
  const [open, setOpen] = useState<(typeof PROVIDERS)[number] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const tone = (c: Connection): Tone =>
    c.status === "CONNECTED" ? "ok" : c.status === "ERROR" ? "bad" : "mute";

  async function sync(id: string) {
    setBusy(id);
    try {
      const r = await syncTelematicsNow({ data: { connectionId: id } });
      if (r.ok)
        toast.success(
          `Synced ${r.assets} assets, ${r.hos} HOS clocks${r.arrivals + r.departures ? `, ${r.arrivals} arrivals / ${r.departures} departures` : ""}`,
        );
      else toast.error(r.error ?? "Sync failed");
      r.warnings.slice(0, 3).forEach((w) => toast.warning(w));
      await qc.invalidateQueries({ queryKey: ["ops"] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Sync failed");
    } finally {
      setBusy(null);
    }
  }
  async function remove(c: Connection) {
    if (
      !window.confirm(
        `Disconnect ${c.provider}? Stored credentials are deleted; collected positions are kept.`,
      )
    )
      return;
    try {
      await disconnectTelematics({ data: { connectionId: c.id } });
      await invalidateOps(qc, "telematics_connections");
      toast.success("Disconnected");
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  return (
    <div className="space-y-4">
      <div className="grid md:grid-cols-3 gap-3">
        {PROVIDERS.map((p) => {
          const c = conns.find((x) => x.provider === p.key);
          return (
            <Card
              key={p.key}
              title={p.name}
              actions={c ? <Pill tone={tone(c)}>{c.status}</Pill> : <Pill>Not connected</Pill>}
            >
              <div className="space-y-2 text-xs">
                {c ? (
                  <>
                    <div>{c.account_name ?? "—"}</div>
                    <div className="text-muted-foreground">Last sync: {ago(c.last_synced_at)}</div>
                    {c.last_error && <div className="text-danger">{c.last_error}</div>}
                    <div className="flex gap-2 pt-1">
                      <button
                        className={btnPrimary}
                        disabled={busy === c.id}
                        onClick={() => void sync(c.id)}
                      >
                        <RefreshCw className={`h-3 w-3 ${busy === c.id ? "animate-spin" : ""}`} />{" "}
                        Sync now
                      </button>
                      <button className={btnCls} onClick={() => setOpen(p)}>
                        Update credentials
                      </button>
                      <button className={btnCls} onClick={() => void remove(c)}>
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <p className="text-muted-foreground">{p.help}</p>
                    <button className={btnPrimary} onClick={() => setOpen(p)}>
                      <Plug className="h-3 w-3" /> Connect {p.name}
                    </button>
                  </>
                )}
              </div>
            </Card>
          );
        })}
      </div>
      <p className="text-xs text-muted-foreground">
        Credentials are verified against the provider, encrypted (AES-256-GCM) and stored
        server-side only — they are never sent back to the browser. Data is pulled every 5 minutes;
        "Sync now" pulls immediately. Drivers are matched to your roster by exact name; trucks by
        unit number; trailers by trailer number.
      </p>
      {open && (
        <FormModal
          title={`Connect ${open.name}`}
          submitLabel="Verify & connect"
          onClose={() => setOpen(null)}
          fields={[
            ...(open.key === "geotab"
              ? ([
                  { name: "database", label: "Database", required: true },
                  { name: "username", label: "Username", required: true },
                  { name: "server", label: "Server (optional)", placeholder: "my.geotab.com" },
                ] as const)
              : []),
            { name: "secret", label: open.secretLabel, type: "password", required: true },
            { name: "sync_hos", label: "Sync hours of service", type: "checkbox" },
          ]}
          initial={{ sync_hos: true }}
          onSubmit={async (v) => {
            const r = await connectTelematics({
              data: {
                provider: open.key,
                secret: String(v["secret"]),
                username: v["username"] ? String(v["username"]) : undefined,
                database: v["database"] ? String(v["database"]) : undefined,
                server: v["server"] ? String(v["server"]) : undefined,
                syncLocations: true,
                syncHos: !!v["sync_hos"],
              },
            });
            if (!r.ok) throw new Error(r.error);
            await invalidateOps(qc, "telematics_connections");
            toast.success(`Connected: ${r.account}`);
          }}
        />
      )}
    </div>
  );
}
