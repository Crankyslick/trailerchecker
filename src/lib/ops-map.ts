/** Client-safe types for the operations map. */
export type MapKind = "terminal" | "yard" | "return" | "pickup" | "delivery" | "chassis" | "truck";
export type MapPoint = { id: string; kind: MapKind; lat: number; lng: number; title: string; subtitle?: string };
export type MapLine = { id: string; from: [number, number]; to: [number, number]; active: boolean };
export const KIND_COLOR: Record<MapKind, string> = {
  terminal: "#3b82f6",
  yard: "#a855f7",
  return: "#64748b",
  pickup: "#f59e0b",
  delivery: "#22c55e",
  chassis: "#f472b6",
  truck: "#22d3ee",
};
export const KIND_LABEL: Record<MapKind, string> = {
  terminal: "Port / rail terminal",
  yard: "Yard",
  return: "Empty return depot",
  pickup: "Container pickup",
  delivery: "Delivery / drop",
  chassis: "Chassis",
  truck: "Truck (live GPS)",
};
export function hasCoords(lat: number | null | undefined, lng: number | null | undefined): boolean {
  return lat != null && lng != null && Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0);
}
