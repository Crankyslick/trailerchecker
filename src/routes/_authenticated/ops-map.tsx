import { createFileRoute, ClientOnly } from "@tanstack/react-router";
import React, { Suspense, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MapPinned, Loader2, Crosshair } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { guard } from "@/lib/route-guard";
import { hasCoords, KIND_COLOR, KIND_LABEL, type MapKind, type MapLine, type MapPoint } from "@/lib/ops-map";
import { useGeoBackfill } from "@/hooks/use-geo-backfill";

const OpsMap = React.lazy(() => import("@/components/OpsMap"));

export const Route = createFileRoute("/_authenticated/ops-map")({
  beforeLoad: guard({ product: "drayage" }),
  head: () => ({
    meta: [
      { title: "Operations Map — Me Do Logistics" },
      { name: "description", content: "Live map of terminals, pickups, drops, chassis and containers." },
      { property: "og:title", content: "Operations Map — Me Do Logistics" },
      { property: "og:description", content: "See every pickup, drop, chassis and container on one map." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: OpsMapPage,
});

const ALL_KINDS: MapKind[] = ["terminal", "yard", "return", "pickup", "delivery", "chassis", "truck"];

function OpsMapPage() {
  const qc = useQueryClient();
  const [shown, setShown] = useState<Set<MapKind>>(new Set(ALL_KINDS));
  const [selected, setSelected] = useState<MapPoint | null>(null);
  const { backfill, busy } = useGeoBackfill();

  const q = useQuery({
    queryKey: ["ops-map"],
    refetchInterval: 30_000,
    queryFn: async () => {
      const [terms, sites, rets, conts, chas, legs, trucks] = await Promise.all([
        supabase.from("terminals").select("id,code,name,address_line,city,region,latitude,longitude").eq("active", true),
        supabase.from("company_sites").select("id,name,address_line,city,region,latitude,longitude").eq("active", true),
        supabase.from("empty_return_locations").select("id,name,address,latitude,longitude").eq("active", true),
        supabase
          .from("containers")
          .select("id,container_number,status,port_terminal,delivery_location,return_location,pickup_lat,pickup_lng,delivery_lat,delivery_lng,return_lat,return_lng,last_free_day")
          .not("status", "in", "(Completed,Returned)"),
        supabase.from("chassis").select("id,chassis_number,in_house_number,status,location_text,latitude,longitude,current_container_id"),
        supabase
          .from("container_legs")
          .select("id,container_id,leg_type,status,from_location,to_location,from_lat,from_lng,to_lat,to_lng")
          .in("status", ["PLANNED", "DISPATCHED", "IN_PROGRESS"]),
        supabase.from("telematics_assets").select("id,name,kind,last_latitude,last_longitude,last_located_at,last_speed_mph"),
      ]);
      return {
        terms: terms.data ?? [],
        sites: sites.data ?? [],
        rets: rets.data ?? [],
        conts: conts.data ?? [],
        chas: chas.data ?? [],
        legs: legs.data ?? [],
        trucks: trucks.data ?? [],
      };
    },
  });

  const { points, lines, missing } = useMemo(() => {
    const d = q.data;
    const pts: MapPoint[] = [];
    const lns: MapLine[] = [];
    const miss: { address: string; save: (lat: number, lng: number) => PromiseLike<unknown> }[] = [];
    if (!d) return { points: pts, lines: lns, missing: miss };
    const cont = new Map(d.conts.map((c) => [c.id, c.container_number]));
    const addr = (...p: (string | null)[]) => p.filter(Boolean).join(", ");

    for (const t of d.terms) {
      if (hasCoords(t.latitude, t.longitude)) pts.push({ id: `t${t.id}`, kind: "terminal", lat: t.latitude!, lng: t.longitude!, title: `${t.code} — ${t.name}` });
      else if (addr(t.address_line, t.city, t.region)) miss.push({ address: addr(t.address_line, t.city, t.region), save: (lat, lng) => supabase.from("terminals").update({ latitude: lat, longitude: lng }).eq("id", t.id) });
    }
    for (const s of d.sites) {
      if (hasCoords(s.latitude, s.longitude)) pts.push({ id: `s${s.id}`, kind: "yard", lat: s.latitude!, lng: s.longitude!, title: s.name, subtitle: addr(s.address_line, s.city) });
    }
    for (const r of d.rets) {
      if (hasCoords(r.latitude, r.longitude)) pts.push({ id: `r${r.id}`, kind: "return", lat: r.latitude!, lng: r.longitude!, title: r.name, subtitle: r.address ?? undefined });
      else if (r.address) miss.push({ address: r.address, save: (lat, lng) => supabase.from("empty_return_locations").update({ latitude: lat, longitude: lng }).eq("id", r.id) });
    }
    for (const c of d.conts) {
      const sub = `${c.status}${c.last_free_day ? ` · LFD ${c.last_free_day}` : ""}`;
      if (hasCoords(c.pickup_lat, c.pickup_lng)) pts.push({ id: `cp${c.id}`, kind: "pickup", lat: c.pickup_lat!, lng: c.pickup_lng!, title: `${c.container_number} pickup`, subtitle: `${c.port_terminal ?? ""} · ${sub}` });
      else if (c.port_terminal) miss.push({ address: c.port_terminal, save: (lat, lng) => supabase.from("containers").update({ pickup_lat: lat, pickup_lng: lng }).eq("id", c.id) });
      if (hasCoords(c.delivery_lat, c.delivery_lng)) pts.push({ id: `cd${c.id}`, kind: "delivery", lat: c.delivery_lat!, lng: c.delivery_lng!, title: `${c.container_number} drop`, subtitle: `${c.delivery_location ?? ""} · ${sub}` });
      else if (c.delivery_location) miss.push({ address: c.delivery_location, save: (lat, lng) => supabase.from("containers").update({ delivery_lat: lat, delivery_lng: lng }).eq("id", c.id) });
      if (c.return_location && !hasCoords(c.return_lat, c.return_lng)) miss.push({ address: c.return_location, save: (lat, lng) => supabase.from("containers").update({ return_lat: lat, return_lng: lng }).eq("id", c.id) });
    }
    for (const x of d.chas) {
      const title = `Chassis ${x.in_house_number ?? x.chassis_number}`;
      const sub = `${x.status}${x.current_container_id ? ` · mounted ${cont.get(x.current_container_id) ?? ""}` : " · bare"}`;
      if (hasCoords(x.latitude, x.longitude)) pts.push({ id: `x${x.id}`, kind: "chassis", lat: x.latitude!, lng: x.longitude!, title, subtitle: `${x.location_text ?? ""} · ${sub}` });
      else if (x.location_text) miss.push({ address: x.location_text, save: (lat, lng) => supabase.from("chassis").update({ latitude: lat, longitude: lng, location_updated_at: new Date().toISOString() }).eq("id", x.id) });
    }
    for (const a of d.trucks) {
      if (hasCoords(a.last_latitude, a.last_longitude)) pts.push({ id: `a${a.id}`, kind: "truck", lat: a.last_latitude!, lng: a.last_longitude!, title: a.name ?? "Truck", subtitle: a.last_located_at ? `Seen ${new Date(a.last_located_at).toLocaleString()}` : undefined });
    }
    for (const l of d.legs) {
      if (hasCoords(l.from_lat, l.from_lng) && hasCoords(l.to_lat, l.to_lng))
        lns.push({ id: l.id, from: [l.from_lng!, l.from_lat!], to: [l.to_lng!, l.to_lat!], active: l.status === "IN_PROGRESS" || l.status === "DISPATCHED" });
    }
    return { points: pts, lines: lns, missing: miss };
  }, [q.data]);

  const visible = points.filter((p) => shown.has(p.kind));
  const counts = ALL_KINDS.map((k) => [k, points.filter((p) => p.kind === k).length] as const);

  async function locate() {
    const r = await backfill(missing.slice(0, 40));
    toast.success(`Placed ${r.found} on the map${r.missed ? `, ${r.missed} address(es) not found` : ""}.`);
    await qc.invalidateQueries({ queryKey: ["ops-map"] });
  }

  return (
    <div className="flex h-[calc(100vh-4rem)] flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="flex items-center gap-2 text-xl font-bold">
          <MapPinned className="h-5 w-5 text-primary" /> Operations Map
        </h1>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {lines.length} active legs · refreshes every 30s
          {missing.length > 0 && (
            <button
              onClick={() => void locate()}
              disabled={!!busy}
              className="flex items-center gap-1 rounded-md border border-primary/40 bg-primary/10 px-3 py-1.5 text-xs font-medium text-primary disabled:opacity-60"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Crosshair className="h-3.5 w-3.5" />}
              {busy ? `Locating ${busy.done}/${busy.total}` : `Locate ${missing.length} address${missing.length === 1 ? "" : "es"}`}
            </button>
          )}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {counts.map(([k, n]) => (
          <button
            key={k}
            onClick={() =>
              setShown((s) => {
                const next = new Set(s);
                if (next.has(k)) next.delete(k);
                else next.add(k);
                return next;
              })
            }
            className={`flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs ${shown.has(k) ? "border-border bg-surface-2 text-foreground" : "border-border/50 text-muted-foreground opacity-50"}`}
          >
            <span className="h-2.5 w-2.5 rounded-full" style={{ background: KIND_COLOR[k] }} />
            {KIND_LABEL[k]} · {n}
          </button>
        ))}
      </div>
      <div className="relative min-h-[420px] flex-1 overflow-hidden rounded-lg border border-border">
        <ClientOnly fallback={<div className="h-full w-full bg-surface" />}>
          <Suspense fallback={<div className="h-full w-full bg-surface" />}>
            <OpsMap points={visible} lines={lines} onSelect={setSelected} />
          </Suspense>
        </ClientOnly>
        {selected && (
          <div className="absolute bottom-3 left-3 max-w-xs rounded-md border border-border bg-surface/95 p-3 text-sm shadow-lg">
            <div className="text-[11px] uppercase tracking-wider text-muted-foreground">{KIND_LABEL[selected.kind]}</div>
            <div className="font-semibold">{selected.title}</div>
            {selected.subtitle && <div className="text-xs text-muted-foreground">{selected.subtitle}</div>}
          </div>
        )}
        {points.length === 0 && !q.isLoading && (
          <div className="pointer-events-none absolute inset-x-0 top-4 mx-auto w-fit rounded-md bg-surface/90 px-3 py-2 text-xs text-muted-foreground">
            Nothing placed yet — add addresses to containers, chassis or terminals, then press “Locate”.
          </div>
        )}
      </div>
      <p className="text-[11px] text-muted-foreground">
        Leg lines: <span className="text-primary">cyan</span> = dispatched / in progress, grey = planned. Plan legs on the Container Board.
      </p>
    </div>
  );
}
