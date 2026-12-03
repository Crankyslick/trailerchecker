import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Trash2, Wand2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { geocode } from "@/lib/geocode.functions";
import {
  LEG_LABEL,
  LEG_STATUSES,
  LEG_TYPES,
  defaultLegPlan,
  milestonesForCompletedLeg,
  type LegType,
} from "@/lib/drayage-legs";
import { fmtDT, fromLocalInput, toLocalInput } from "@/components/ops-ui";

type Container = Database["public"]["Tables"]["containers"]["Row"];
type Leg = Database["public"]["Tables"]["container_legs"]["Row"];
type LegUpdate = Database["public"]["Tables"]["container_legs"]["Update"];

const sel =
  "rounded border border-border bg-surface-2 px-1.5 py-1 text-xs outline-none focus:border-primary/60";

export function ContainerLegsPanel({
  container,
  drivers,
  chassis,
}: {
  container: Container;
  drivers: { id: string; name: string }[];
  chassis: { id: string; chassis_number: string }[];
}) {
  const qc = useQueryClient();
  const geo = useServerFn(geocode);
  const [prepull, setPrepull] = useState(false);
  const [busy, setBusy] = useState(false);
  const key = ["container_legs", container.id];
  const legs = useQuery({
    queryKey: key,
    queryFn: async (): Promise<Leg[]> => {
      const { data, error } = await supabase
        .from("container_legs")
        .select("*")
        .eq("container_id", container.id)
        .order("sequence");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });
  const rows = legs.data ?? [];

  async function refresh() {
    await qc.invalidateQueries({ queryKey: key });
    await qc.invalidateQueries({ queryKey: ["containers"] });
    await qc.invalidateQueries({ queryKey: ["chassis"] });
    await qc.invalidateQueries({ queryKey: ["ops-map"] });
  }

  async function coords(addr: string | null) {
    if (!addr || addr.trim().toLowerCase() === "yard") return null;
    const r = await geo({ data: { address: addr } }).catch(() => null);
    return r?.ok ? { lat: r.lat, lng: r.lng } : null;
  }

  async function insertLegs(plan: { leg_type: LegType; from_location: string | null; to_location: string | null }[]) {
    setBusy(true);
    try {
      const start = (rows.at(-1)?.sequence ?? 0) + 1;
      const out = [];
      for (const [i, p] of plan.entries()) {
        const f = await coords(p.from_location);
        const t = await coords(p.to_location);
        out.push({
          container_id: container.id,
          sequence: start + i,
          leg_type: p.leg_type,
          from_location: p.from_location,
          to_location: p.to_location,
          from_lat: f?.lat ?? null,
          from_lng: f?.lng ?? null,
          to_lat: t?.lat ?? null,
          to_lng: t?.lng ?? null,
          chassis_id: container.chassis_id,
        });
      }
      const { error } = await supabase.from("container_legs").insert(out);
      if (error) throw new Error(error.message);
      toast.success(`${out.length} leg${out.length === 1 ? "" : "s"} planned.`);
      await refresh();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function update(leg: Leg, values: LegUpdate) {
    if (values.from_location !== undefined && values.from_location !== leg.from_location) {
      const c = await coords(values.from_location);
      values.from_lat = c?.lat ?? null;
      values.from_lng = c?.lng ?? null;
    }
    if (values.to_location !== undefined && values.to_location !== leg.to_location) {
      const c = await coords(values.to_location);
      values.to_lat = c?.lat ?? null;
      values.to_lng = c?.lng ?? null;
    }
    const { error } = await supabase.from("container_legs").update(values).eq("id", leg.id);
    if (error) return toast.error(error.message);

    const chassisId = values.chassis_id !== undefined ? values.chassis_id : leg.chassis_id;
    if (values.status === "DISPATCHED" || values.status === "IN_PROGRESS") {
      if (chassisId)
        await supabase.from("chassis").update({ current_container_id: container.id, status: "IN_USE", updated_at: new Date().toISOString() }).eq("id", chassisId);
      if (!container.chassis_id && chassisId) await supabase.from("containers").update({ chassis_id: chassisId }).eq("id", container.id);
      const driverId = values.driver_id !== undefined ? values.driver_id : leg.driver_id;
      if (driverId) await supabase.from("containers").update({ driver_id: driverId }).eq("id", container.id);
    }
    if (values.status === "COMPLETED") {
      const already = { PICKED_UP: container.picked_up_at, DELIVERED: container.delivered_at, RETURNED: container.returned_at };
      for (const m of milestonesForCompletedLeg(leg.leg_type as LegType)) {
        if (already[m]) continue;
        const r = await supabase.rpc("log_container_milestone", { p_container_id: container.id, p_milestone: m, p_note: `${LEG_LABEL[leg.leg_type as LegType]} completed` });
        if (r.error) toast.error(r.error.message);
      }
      if ((leg.leg_type === "EMPTY_RETURN" || leg.leg_type === "EXPORT_RETURN") && chassisId)
        await supabase.from("chassis").update({ current_container_id: null, status: "AVAILABLE", updated_at: new Date().toISOString() }).eq("id", chassisId);
    }
    await refresh();
  }

  async function remove(leg: Leg) {
    const { error } = await supabase.from("container_legs").delete().eq("id", leg.id);
    if (error) toast.error(error.message);
    else await refresh();
  }

  return (
    <div className="space-y-2 rounded-md border border-border bg-surface-2/40 p-3" data-testid="legs-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Legs · {container.container_number} · {container.move_type}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {rows.length === 0 && container.move_type !== "EXPORT" && (
            <label className="flex items-center gap-1 text-xs">
              <input type="checkbox" checked={prepull} onChange={(e) => setPrepull(e.target.checked)} /> Pre-pull to yard
            </label>
          )}
          {rows.length === 0 && (
            <button
              disabled={busy}
              onClick={() => void insertLegs(defaultLegPlan(container.move_type, container, prepull))}
              className="flex items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-xs font-semibold text-primary-foreground disabled:opacity-60"
            >
              <Wand2 className="h-3.5 w-3.5" /> {busy ? "Planning…" : "Plan legs"}
            </button>
          )}
          <select
            disabled={busy}
            value=""
            onChange={(e) => {
              const t = e.target.value as LegType;
              if (!t) return;
              const last = rows.at(-1);
              void insertLegs([{ leg_type: t, from_location: last?.to_location ?? null, to_location: null }]);
            }}
            className={sel}
            aria-label="Add leg"
          >
            <option value="">+ Add leg…</option>
            {LEG_TYPES.map((t) => (
              <option key={t} value={t}>{LEG_LABEL[t]}</option>
            ))}
          </select>
        </div>
      </div>
      {rows.length === 0 ? (
        <div className="py-2 text-xs text-muted-foreground">No legs yet. “Plan legs” creates pickup → delivery → empty return.</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-[10px] uppercase tracking-wider text-muted-foreground">
                <th className="py-1 pr-2">#</th><th className="pr-2">Leg</th><th className="pr-2">From</th><th className="pr-2">To</th>
                <th className="pr-2">Driver</th><th className="pr-2">Chassis</th><th className="pr-2">Unload</th>
                <th className="pr-2">Scheduled</th><th className="pr-2">Status</th><th className="pr-2">Done</th><th />
              </tr>
            </thead>
            <tbody>
              {rows.map((l) => (
                <tr key={l.id} className="border-t border-border/50">
                  <td className="py-1 pr-2 font-mono">{l.sequence}</td>
                  <td className="pr-2 font-medium">{LEG_LABEL[l.leg_type as LegType] ?? l.leg_type}</td>
                  <td className="pr-2"><LocInput value={l.from_location} onSave={(v) => void update(l, { from_location: v })} mapped={l.from_lat != null} /></td>
                  <td className="pr-2"><LocInput value={l.to_location} onSave={(v) => void update(l, { to_location: v })} mapped={l.to_lat != null} /></td>
                  <td className="pr-2">
                    <select className={sel} value={l.driver_id ?? ""} onChange={(e) => void update(l, { driver_id: e.target.value || null })} aria-label={`Driver for leg ${l.sequence}`}>
                      <option value="">—</option>
                      {drivers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                    </select>
                  </td>
                  <td className="pr-2">
                    <select className={sel} value={l.chassis_id ?? ""} onChange={(e) => void update(l, { chassis_id: e.target.value || null })} aria-label={`Chassis for leg ${l.sequence}`}>
                      <option value="">—</option>
                      {chassis.map((c) => <option key={c.id} value={c.id}>{c.chassis_number}</option>)}
                    </select>
                  </td>
                  <td className="pr-2">
                    <select className={sel} value={l.unload_type ?? ""} onChange={(e) => void update(l, { unload_type: e.target.value || null })}>
                      <option value="">—</option><option value="LIVE">Live</option><option value="DROP">Drop</option>
                    </select>
                  </td>
                  <td className="pr-2">
                    <input type="datetime-local" className={sel} defaultValue={toLocalInput(l.scheduled_at)} onBlur={(e) => { const v = fromLocalInput(e.target.value); if (v !== l.scheduled_at) void update(l, { scheduled_at: v }); }} />
                  </td>
                  <td className="pr-2">
                    <select className={sel} value={l.status} onChange={(e) => void update(l, { status: e.target.value })} aria-label={`Status for leg ${l.sequence}`}>
                      {LEG_STATUSES.map((s) => <option key={s} value={s}>{s.replace("_", " ")}</option>)}
                    </select>
                  </td>
                  <td className="whitespace-nowrap pr-2 text-muted-foreground">{l.completed_at ? fmtDT(l.completed_at) : l.started_at ? `started ${fmtDT(l.started_at)}` : "—"}</td>
                  <td>
                    <button onClick={() => void remove(l)} aria-label={`Remove leg ${l.sequence}`} className="text-muted-foreground hover:text-danger">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function LocInput({ value, onSave, mapped }: { value: string | null; onSave: (v: string | null) => void; mapped: boolean }) {
  return (
    <input
      defaultValue={value ?? ""}
      onBlur={(e) => {
        const v = e.target.value.trim() || null;
        if (v !== value) onSave(v);
      }}
      title={mapped ? "On the map" : "Not on the map yet"}
      className={`${sel} w-44 ${value && !mapped ? "border-warning/50" : ""}`}
    />
  );
}
