import { describe, expect, it } from "vitest";
import { daysUntil, defaultLegPlan } from "./drayage-legs";

const c = { port_terminal: "Maher", delivery_location: "40 Executive Ave Edison NJ", return_location: "APM" };

describe("defaultLegPlan", () => {
  it("import: pickup then empty return to the return location", () => {
    expect(defaultLegPlan("IMPORT", c, false).map((l) => l.leg_type)).toEqual(["PICKUP", "EMPTY_RETURN"]);
    expect(defaultLegPlan("IMPORT", c, false)[1]?.to_location).toBe("APM");
  });
  it("pre-pull: port to yard, yard to customer, empty return", () => {
    expect(defaultLegPlan("IMPORT", c, true).map((l) => l.leg_type)).toEqual([
      "PREPULL",
      "DELIVERY",
      "EMPTY_RETURN",
    ]);
  });
  it("export: empty pickup then loaded return to port", () => {
    expect(defaultLegPlan("EXPORT", c, false).map((l) => l.leg_type)).toEqual(["PICKUP", "EXPORT_RETURN"]);
  });
  it("empty return falls back to the port when no return location", () => {
    expect(defaultLegPlan("IMPORT", { ...c, return_location: null }, false)[1]?.to_location).toBe("Maher");
  });
});

describe("daysUntil", () => {
  it("is negative after the date", () => {
    expect(daysUntil("2020-01-01", new Date("2020-01-03T12:00:00").getTime())).toBeLessThan(0);
  });
  it("is null without a date", () => {
    expect(daysUntil(null)).toBeNull();
  });
});

import { milestonesForCompletedLeg } from "./drayage-legs";
describe("milestonesForCompletedLeg", () => {
  it("port pickup straight to customer marks picked up and delivered", () => {
    expect(milestonesForCompletedLeg("PICKUP")).toEqual(["PICKED_UP", "DELIVERED"]);
  });
  it("empty return marks returned", () => {
    expect(milestonesForCompletedLeg("EMPTY_RETURN")).toEqual(["RETURNED"]);
  });
  it("street turn and yard moves stamp nothing", () => {
    expect(milestonesForCompletedLeg("STREET_TURN")).toEqual([]);
    expect(milestonesForCompletedLeg("YARD_MOVE")).toEqual([]);
  });
});
