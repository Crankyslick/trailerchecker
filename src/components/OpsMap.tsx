/**
 * Browser-only operations map (MapLibre + OpenFreeMap dark style, no key).
 * Import with React.lazy behind <ClientOnly>; never statically from a route.
 */
import { useEffect, useRef } from "react";
import "maplibre-gl/dist/maplibre-gl.css";
import type { MapPoint, MapLine } from "@/lib/ops-map";
import { KIND_COLOR } from "@/lib/ops-map";

export default function OpsMap({
  points,
  lines,
  onSelect,
}: {
  points: MapPoint[];
  lines: MapLine[];
  onSelect?: (p: MapPoint) => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<import("maplibre-gl").Map | null>(null);
  const libRef = useRef<typeof import("maplibre-gl") | null>(null);
  const markers = useRef<import("maplibre-gl").Marker[]>([]);
  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;
  const data = useRef({ points, lines });
  data.current = { points, lines };

  function draw() {
    const map = mapRef.current;
    const lib = libRef.current;
    if (!map || !lib || !map.isStyleLoaded()) return;
    const { points: pts, lines: lns } = data.current;
    for (const m of markers.current) m.remove();
    markers.current = pts.map((p) => {
      const dot = document.createElement("button");
      dot.type = "button";
      dot.title = p.title;
      dot.setAttribute("aria-label", p.title);
      const size = p.kind === "truck" ? 14 : p.kind === "terminal" || p.kind === "yard" ? 16 : 12;
      dot.style.cssText = `width:${size}px;height:${size}px;border-radius:${p.kind === "terminal" || p.kind === "yard" ? "3px" : "50%"};background:${KIND_COLOR[p.kind]};border:2px solid #0b1220;box-shadow:0 0 0 1px ${KIND_COLOR[p.kind]};cursor:pointer`;
      dot.addEventListener("click", () => selectRef.current?.(p));
      const popup = new lib.Popup({ offset: 10, closeButton: false }).setHTML(
        `<div style="color:#0b1220;font:12px Inter,sans-serif"><b>${esc(p.title)}</b>${p.subtitle ? `<br/>${esc(p.subtitle)}` : ""}</div>`,
      );
      return new lib.Marker({ element: dot }).setLngLat([p.lng, p.lat]).setPopup(popup).addTo(map);
    });
    const geo = {
      type: "FeatureCollection" as const,
      features: lns.map((l) => ({
        type: "Feature" as const,
        properties: { active: l.active ? 1 : 0 },
        geometry: { type: "LineString" as const, coordinates: [l.from, l.to] },
      })),
    };
    const src = map.getSource("legs") as import("maplibre-gl").GeoJSONSource | undefined;
    if (src) src.setData(geo);
    else {
      map.addSource("legs", { type: "geojson", data: geo });
      map.addLayer({
        id: "legs",
        type: "line",
        source: "legs",
        paint: {
          "line-color": ["case", ["==", ["get", "active"], 1], "#22d3ee", "#64748b"],
          "line-width": ["case", ["==", ["get", "active"], 1], 3, 1.5],
          "line-dasharray": [2, 1.5],
        },
      });
    }
  }

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const lib = await import("maplibre-gl");
      const workerUrl = (await import("maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url")).default;
      lib.setWorkerUrl(workerUrl);
      if (cancelled || !el.current) return;
      libRef.current = lib;
      const map = new lib.Map({
        container: el.current,
        style: "https://tiles.openfreemap.org/styles/dark",
        center: [-74.2, 40.6],
        zoom: 8.5,
      });
      map.addControl(new lib.NavigationControl({ showCompass: false }), "top-right");
      map.on("load", () => {
        draw();
        fit();
      });
      mapRef.current = map;
    })();
    return () => {
      cancelled = true;
      mapRef.current?.remove();
      mapRef.current = null;
    };
  }, []);

  function fit() {
    const map = mapRef.current;
    const lib = libRef.current;
    const pts = data.current.points;
    if (!map || !lib || pts.length === 0) return;
    const b = new lib.LngLatBounds();
    for (const p of pts) b.extend([p.lng, p.lat]);
    map.fitBounds(b, { padding: 60, maxZoom: 12, duration: 0 });
  }

  useEffect(() => {
    draw();
  }, [points, lines]);

  return <div ref={el} className="h-full w-full" data-testid="ops-map" />;
}

function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
