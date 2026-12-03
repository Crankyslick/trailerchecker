/** Client-safe constants for multi-leg drayage moves. */
export const LEG_TYPES = [
  "PREPULL",
  "PICKUP",
  "DELIVERY",
  "EMPTY_RETURN",
  "EXPORT_RETURN",
  "STREET_TURN",
  "YARD_MOVE",
] as const;
export type LegType = (typeof LEG_TYPES)[number];
export const LEG_LABEL: Record<LegType, string> = {
  PREPULL: "Pre-pull to yard",
  PICKUP: "Pickup (port → customer)",
  DELIVERY: "Delivery (yard → customer)",
  EMPTY_RETURN: "Empty return",
  EXPORT_RETURN: "Export return (loaded)",
  STREET_TURN: "Street turn",
  YARD_MOVE: "Yard to yard",
};
export const LEG_STATUSES = ["PLANNED", "DISPATCHED", "IN_PROGRESS", "COMPLETED", "CANCELLED"] as const;
export type LegStatus = (typeof LEG_STATUSES)[number];

/** Default leg plan for a new container move. */
export function defaultLegPlan(
  moveType: string,
  c: { port_terminal: string | null; delivery_location: string | null; return_location: string | null },
  prepull: boolean,
): { leg_type: LegType; from_location: string | null; to_location: string | null }[] {
  const port = c.port_terminal;
  const cust = c.delivery_location;
  const ret = c.return_location ?? c.port_terminal;
  if (moveType === "EXPORT") {
    return [
      { leg_type: "PICKUP", from_location: ret, to_location: cust },
      { leg_type: "EXPORT_RETURN", from_location: cust, to_location: port },
    ];
  }
  if (prepull) {
    return [
      { leg_type: "PREPULL", from_location: port, to_location: "Yard" },
      { leg_type: "DELIVERY", from_location: "Yard", to_location: cust },
      { leg_type: "EMPTY_RETURN", from_location: cust, to_location: ret },
    ];
  }
  return [
    { leg_type: "PICKUP", from_location: port, to_location: cust },
    { leg_type: "EMPTY_RETURN", from_location: cust, to_location: ret },
  ];
}

/** Days until a date (end of day); negative when past. */
export function daysUntil(date: string | null, now = Date.now()): number | null {
  if (!date) return null;
  const d = new Date(`${date}T23:59:59`).getTime();
  return Math.ceil((d - now) / 86_400_000);
}

/** Container milestones a completed leg stamps (only ones not already stamped are logged). */
export function milestonesForCompletedLeg(
  leg: LegType,
): ("PICKED_UP" | "DELIVERED" | "RETURNED")[] {
  switch (leg) {
    case "PREPULL":
      return ["PICKED_UP"];
    case "PICKUP":
      return ["PICKED_UP", "DELIVERED"];
    case "DELIVERY":
      return ["DELIVERED"];
    case "EMPTY_RETURN":
    case "EXPORT_RETURN":
      return ["RETURNED"];
    default:
      return [];
  }
}
