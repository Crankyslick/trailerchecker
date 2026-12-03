import { describe, expect, it } from "vitest";
import {
  complianceIssues,
  docState,
  driverDispatchBlockers,
  maintenanceStatus,
  type ComplianceDoc,
} from "./compliance";

const doc = (o: Partial<ComplianceDoc>): ComplianceDoc => ({
  id: "d",
  subject_type: "driver",
  subject_id: "D1",
  doc_type: "CDL",
  expires_at: "2027-12-01",
  remind_days_before: 30,
  ...o,
});

describe("docState", () => {
  it("classifies by days left", () => {
    expect(docState("2026-12-20", "2026-12-01", 30, "CDL")).toEqual({
      state: "EXPIRING",
      daysLeft: 19,
    });
    expect(docState("2026-11-30", "2026-12-01", 30, "CDL").state).toBe("EXPIRED");
    expect(docState("2027-06-01", "2026-12-01", 30, "CDL").state).toBe("VALID");
    expect(docState(null, "2026-12-01", 30, "CDL").state).toBe("NO_EXPIRY");
    expect(docState(null, "2026-12-01", 30, "ROAD_TEST").state).toBe("VALID");
  });
});
describe("complianceIssues", () => {
  it("reports missing required docs and uses the latest renewal", () => {
    const docs = [
      doc({ id: "old", expires_at: "2026-01-01" }),
      doc({ id: "new", expires_at: "2028-01-01" }),
      doc({ id: "m", doc_type: "MEDICAL_CERT", expires_at: "2026-11-01" }),
    ];
    const issues = complianceIssues([{ type: "driver", id: "D1" }], docs, "2026-12-01");
    expect(issues.find((i) => i.doc_type === "CDL")).toBeUndefined();
    expect(issues.find((i) => i.doc_type === "MEDICAL_CERT")?.state).toBe("EXPIRED");
    expect(issues.find((i) => i.doc_type === "MVR")?.state).toBe("MISSING");
  });
  it("blocks dispatch only for CDL / medical problems", () => {
    const issues = complianceIssues(
      [{ type: "driver", id: "D1" }],
      [doc({ expires_at: "2026-01-01" })],
      "2026-12-01",
    );
    const b = driverDispatchBlockers(issues, "D1");
    expect(b).toContain("CDL expired");
    expect(b).toContain("Medical certificate missing");
    expect(b.some((x) => x.includes("Road test"))).toBe(false);
  });
});
describe("maintenanceStatus", () => {
  const s = {
    id: "s",
    task: "PM",
    interval_days: 90,
    interval_miles: 25000,
    last_done_at: "2026-09-01",
    last_done_miles: 100000,
    remind_days_before: 14,
    remind_miles_before: 1500,
  };
  it("flags overdue by date or miles, due soon, ok", () => {
    expect(maintenanceStatus(s, "2026-12-15", 110000).state).toBe("OVERDUE");
    expect(maintenanceStatus(s, "2026-10-01", 124000).state).toBe("DUE_SOON");
    expect(maintenanceStatus(s, "2026-10-01", 110000).state).toBe("OK");
    expect(maintenanceStatus(s, "2026-10-01", 126000).state).toBe("OVERDUE");
    expect(
      maintenanceStatus({ ...s, last_done_at: null, last_done_miles: null }, "2026-10-01", 0).state,
    ).toBe("NEVER_DONE");
  });
});
