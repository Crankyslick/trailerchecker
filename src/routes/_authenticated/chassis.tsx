import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Plus, Pencil, Wrench } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { guard } from "@/lib/route-guard";
import { geocode } from "@/lib/geocode.functions";
import { daysUntil } from "@/lib/drayage-legs";
import {
  Card,
  Empty,
  FormModal,
  Pill,
  Stat,
  Table,
  btnCls,
  btnPrimary,
  inputCls,
  money,
  num,
  txt,
  type FieldDef,
  type FormValues,
  type Tone,
} from "@/components/ops-ui";

export const Route = createFileRoute("/_authenticated/chassis")({
  beforeLoad: guard({ product: "drayage" }),
  head: () => ({
    meta: [
      { title: "Chassis Tracker — Me Do Logistics" },
      { name: "description", content: "Track every chassis: location, mounted container, rent, DOT expiries and defects." },
      { property: "og:title", content: "Chassis Tracker — Me Do Logistics" },
      { property: "og:description", content: "Chassis location, rent and compliance in one place." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: ChassisPage,
});

type Chassis = Database["public"]["Tables"]["chassis"]["Row"];

function expiryTone(date: string | null): { tone: Tone; label: string } {
  const d = daysUntil(date);
  if (d == null) return { tone: "mute", label: "—" };
  if (d < 0) return { tone: "bad", label: `${date} · expired` };
  if (d <= 30) return { tone: "warn", label: `${date} · ${d}d` };
  return { tone: "ok", label: date ?? "" };
}

/** Rent days so far (inclusive) and cost to date. */
function rentToDate(c: Chassis): { days: number; cost: number | null } | null {
  if (!c.rent_start_date) return null;
  const end = c.rent_end_date ? new Date(`${c.rent_end_date}T00:00:00`) : new Date();
  const days = Math.max(0, Math.floor((end.getTime() - new Date(`${c.rent_start_date}T00:00:00`).getTime()) / 86_400_000) + 1);
  return { days, cost: c.daily_cost != null ? days * Number(c.daily_cost) : null };
}

function ChassisPage() {
  const qc = useQueryClient();
  const geo = useServerFn(geocode);
  const [edit, setEdit] = useState<Chassis | "new" | null>(null);
  const [filter, setFilter] = useState("");

  const chassis = useQuery({
    queryKey: ["chassis"],
    queryFn: async (): Promise<Chassis[]> => {
      const { data, error } = await supabase.from("chassis").select("*").order("chassis_number");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });
  const containers = useQuery({
    queryKey: ["containers-lite"],
    queryFn: async () => {
      const { data } = await supabase
        .from("containers")
        .select("id,container_number,status")
        .not("status", "in", "(Completed,Returned)")
        .order("container_number");
      return data ?? [];
    },
  });
  const contName = useMemo(
    () => new Map((containers.data ?? []).map((c) => [c.id, c.container_number])),
    [containers.data],
  );

  const rows = (chassis.data ?? []).filter((c) => {
    const f = filter.trim().toLowerCase();
    if (!f) return true;
    return [c.chassis_number, c.in_house_number, c.owner_name, c.location_text, c.defects]
      .some((v) => v?.toLowerCase().includes(f));
  });
  const all = chassis.data ?? [];
  const stats = {
    total: all.length,
    mounted: all.filter((c) => c.current_container_id).length,
    defects: all.filter((c) => c.status === "MAINTENANCE" || (c.defects ?? "").trim()).length,
    expiring: all.filter((c) => {
      const r = daysUntil(c.registration_expiry);
      const i = daysUntil(c.inspection_expiry);
      return (r != null && r <= 30) || (i != null && i <= 30);
    }).length,
    rentPerDay: all
      .filter((c) => !c.rent_end_date && c.daily_cost != null)
      .reduce((s, c) => s + Number(c.daily_cost), 0),
  };

  const fields: FieldDef[] = [
    { name: "chassis_number", label: "Chassis / plate SR#", required: true },
    { name: "in_house_number", label: "In-house unit #", placeholder: "NUR20401" },
    { name: "size", label: "Size", type: "select", options: ["20FT", "40FT", "45FT", "20/40 FT", "Tri-axle", "Genset"].map((s) => ({ value: s, label: s })) },
    { name: "status", label: "Status", type: "select", options: ["AVAILABLE", "IN_USE", "MAINTENANCE", "OFF_HIRE"].map((s) => ({ value: s, label: s.replace("_", " ") })) },
    { name: "owner_name", label: "Owner / lessor", placeholder: "TRAC, DCLI, SHERRA…" },
    { name: "ownership", label: "Ownership", type: "select", options: [{ value: "LEASED", label: "Leased" }, { value: "OWNED", label: "Owned" }, { value: "POOL", label: "Pool" }] },
    { name: "pool_provider", label: "Pool provider" },
    { name: "daily_cost", label: "Cost per day ($)", type: "number", step: "0.01" },
    { name: "rent_start_date", label: "Rent start", type: "date" },
    { name: "rent_end_date", label: "Termination date", type: "date" },
    { name: "registration_expiry", label: "Registration expiry", type: "date" },
    { name: "inspection_expiry", label: "Inspection (BIT) expiry", type: "date" },
    { name: "current_container_id", label: "Mounted container", type: "select", options: (containers.data ?? []).map((c) => ({ value: c.id, label: c.container_number })) },
    { name: "location_text", label: "Current location (address)", placeholder: "40 Executive Ave Edison NJ 08817" },
    { name: "defects", label: "Defects / maintenance", type: "textarea", placeholder: "Flat tire, landing gear broken, gladhands…" },
    { name: "notes", label: "Notes", type: "textarea" },
  ];

  function initial(c: Chassis): FormValues {
    const v: FormValues = {};
    for (const f of fields) {
      const raw = (c as Record<string, unknown>)[f.name];
      v[f.name] = raw == null ? "" : String(raw);
    }
    return v;
  }

  async function save(v: FormValues) {
    const target = edit;
    const loc = txt(v["location_text"]);
    const prev = target && target !== "new" ? target : null;
    const values = {
      chassis_number: String(v["chassis_number"]).trim().toUpperCase(),
      in_house_number: txt(v["in_house_number"]),
      size: txt(v["size"]),
      status: txt(v["status"]) ?? "AVAILABLE",
      owner_name: txt(v["owner_name"]),
      ownership: txt(v["ownership"]) ?? "LEASED",
      pool_provider: txt(v["pool_provider"]),
      daily_cost: num(v["daily_cost"]),
      rent_start_date: txt(v["rent_start_date"]),
      rent_end_date: txt(v["rent_end_date"]),
      registration_expiry: txt(v["registration_expiry"]),
      inspection_expiry: txt(v["inspection_expiry"]),
      current_container_id: txt(v["current_container_id"]),
      location_text: loc,
      defects: txt(v["defects"]),
      notes: txt(v["notes"]),
      updated_at: new Date().toISOString(),
    } as Database["public"]["Tables"]["chassis"]["Update"];
    if (loc && loc !== prev?.location_text) {
      const g = await geo({ data: { address: loc } }).catch(() => null);
      if (g?.ok) Object.assign(values, { latitude: g.lat, longitude: g.lng, location_updated_at: new Date().toISOString() });
      else toast.warning("Saved, but that address couldn't be found on the map.");
    } else if (!loc) Object.assign(values, { latitude: null, longitude: null });
    const res = prev
      ? await supabase.from("chassis").update(values).eq("id", prev.id)
      : await supabase.from("chassis").insert({ ...values, chassis_number: values.chassis_number! });
    if (res.error) throw new Error(res.error.message);
    toast.success(prev ? "Chassis updated." : "Chassis added.");
    await qc.invalidateQueries({ queryKey: ["chassis"] });
    await qc.invalidateQueries({ queryKey: ["ops-map"] });
  }

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-bold">Chassis Tracker</h1>
        <div className="flex gap-2">
          <input className={`${inputCls} w-56`} placeholder="Search unit, owner, location…" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <button className={btnPrimary} onClick={() => setEdit("new")}>
            <Plus className="h-3.5 w-3.5" /> Add chassis
          </button>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="Chassis" value={stats.total} />
        <Stat label="Mounted" value={stats.mounted} tone="info" />
        <Stat label="Defects / shop" value={stats.defects} tone={stats.defects ? "warn" : undefined} />
        <Stat label="Expiring ≤30d" value={stats.expiring} tone={stats.expiring ? "bad" : undefined} />
        <Stat label="Rent per day" value={money(stats.rentPerDay)} />
      </div>
      <Card>
        {rows.length === 0 ? (
          <Empty>{chassis.isLoading ? "Loading…" : "No chassis yet. Add your first one."}</Empty>
        ) : (
          <Table head={["Unit", "Size", "Owner", "Status", "Mounted", "Location", "Rent", "Registration", "Inspection", "Defects", ""]}>
            {rows.map((c) => {
              const reg = expiryTone(c.registration_expiry);
              const ins = expiryTone(c.inspection_expiry);
              const rent = rentToDate(c);
              return (
                <tr key={c.id} className="align-top">
                  <td className="py-2 pr-3 font-mono font-semibold">
                    {c.in_house_number ?? c.chassis_number}
                    {c.in_house_number && <div className="text-[11px] font-normal text-muted-foreground">{c.chassis_number}</div>}
                  </td>
                  <td className="py-2 pr-3">{c.size ?? "—"}</td>
                  <td className="py-2 pr-3">
                    {c.owner_name ?? c.pool_provider ?? "—"}
                    <div className="text-[11px] text-muted-foreground">{c.ownership}</div>
                  </td>
                  <td className="py-2 pr-3">
                    <Pill tone={c.status === "AVAILABLE" ? "ok" : c.status === "IN_USE" ? "info" : c.status === "MAINTENANCE" ? "warn" : "mute"}>{c.status}</Pill>
                  </td>
                  <td className="py-2 pr-3 font-mono">{c.current_container_id ? (contName.get(c.current_container_id) ?? "—") : <span className="text-muted-foreground">bare</span>}</td>
                  <td className="max-w-[220px] py-2 pr-3 text-xs">
                    {c.location_text ?? "—"}
                    {c.location_text && c.latitude == null && <div className="text-warning">not on map</div>}
                  </td>
                  <td className="py-2 pr-3 text-xs">
                    {c.daily_cost != null ? `${money(Number(c.daily_cost))}/day` : "—"}
                    {rent && <div className="text-muted-foreground">{rent.days}d{rent.cost != null ? ` · ${money(rent.cost)}` : ""}</div>}
                  </td>
                  <td className="py-2 pr-3"><Pill tone={reg.tone}>{reg.label}</Pill></td>
                  <td className="py-2 pr-3"><Pill tone={ins.tone}>{ins.label}</Pill></td>
                  <td className="max-w-[200px] py-2 pr-3 text-xs">
                    {c.defects ? <span className="flex gap-1 text-warning"><Wrench className="h-3.5 w-3.5 shrink-0" />{c.defects}</span> : "—"}
                  </td>
                  <td className="py-2">
                    <button className={btnCls} onClick={() => setEdit(c)} aria-label={`Edit ${c.chassis_number}`}>
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              );
            })}
          </Table>
        )}
      </Card>
      {edit && (
        <FormModal
          title={edit === "new" ? "Add chassis" : `Edit ${edit.chassis_number}`}
          fields={fields}
          {...(edit !== "new" ? { initial: initial(edit) } : { initial: { status: "AVAILABLE", ownership: "LEASED" } })}
          onSubmit={save}
          onClose={() => setEdit(null)}
        />
      )}
    </div>
  );
}
