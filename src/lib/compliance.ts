/** Compliance document + maintenance due-date logic. Pure functions. */
import { dayDiff } from "@/lib/terminal";

export type DocType =
  | "DQ_APPLICATION"
  | "MVR"
  | "PSP"
  | "ROAD_TEST"
  | "DRUG_TEST"
  | "ANNUAL_REVIEW"
  | "CDL"
  | "MEDICAL_CERT"
  | "TWIC"
  | "REGISTRATION"
  | "INSURANCE"
  | "ANNUAL_INSPECTION"
  | "IFTA"
  | "IRP"
  | "LEASE"
  | "OTHER";
export type SubjectType = "driver" | "tractor" | "trailer" | "company";

export type ComplianceDoc = {
  id: string;
  subject_type: SubjectType;
  subject_id: string | null;
  doc_type: DocType;
  expires_at: string | null;
  remind_days_before: number;
};

/** Documents every subject must have on file (missing = non-compliant). */
export const REQUIRED_DOCS: Record<Exclude<SubjectType, "company">, DocType[]> = {
  driver: [
    "CDL",
    "MEDICAL_CERT",
    "MVR",
    "DQ_APPLICATION",
    "ROAD_TEST",
    "DRUG_TEST",
    "ANNUAL_REVIEW",
  ],
  tractor: ["REGISTRATION", "INSURANCE", "ANNUAL_INSPECTION"],
  trailer: ["REGISTRATION", "INSURANCE", "ANNUAL_INSPECTION"],
};

/** Document types that must carry an expiry date to be meaningful. */
export const EXPIRING: DocType[] = [
  "CDL",
  "MEDICAL_CERT",
  "MVR",
  "ANNUAL_REVIEW",
  "REGISTRATION",
  "INSURANCE",
  "ANNUAL_INSPECTION",
  "TWIC",
  "IFTA",
  "IRP",
];

export const DOC_LABEL: Record<DocType, string> = {
  DQ_APPLICATION: "Driver application",
  MVR: "Motor vehicle record",
  PSP: "PSP report",
  ROAD_TEST: "Road test",
  DRUG_TEST: "Drug/alcohol test",
  ANNUAL_REVIEW: "Annual review",
  CDL: "CDL",
  MEDICAL_CERT: "Medical certificate",
  TWIC: "TWIC card",
  REGISTRATION: "Registration",
  INSURANCE: "Insurance",
  ANNUAL_INSPECTION: "Annual inspection",
  IFTA: "IFTA",
  IRP: "IRP",
  LEASE: "Lease",
  OTHER: "Other",
};

export type DocState = "VALID" | "EXPIRING" | "EXPIRED" | "MISSING" | "NO_EXPIRY";

export function docState(
  expiresAt: string | null,
  today: string,
  remindDays: number,
  type: DocType,
): { state: DocState; daysLeft: number | null } {
  if (!expiresAt) return { state: EXPIRING.includes(type) ? "NO_EXPIRY" : "VALID", daysLeft: null };
  const daysLeft = dayDiff(today, expiresAt);
  if (daysLeft < 0) return { state: "EXPIRED", daysLeft };
  if (daysLeft <= remindDays) return { state: "EXPIRING", daysLeft };
  return { state: "VALID", daysLeft };
}

export type ComplianceIssue = {
  subject_type: SubjectType;
  subject_id: string | null;
  doc_type: DocType;
  state: Exclude<DocState, "VALID">;
  daysLeft: number | null;
  doc_id: string | null;
};

/**
 * Walk every subject and report what's expired, expiring, missing or lacking an
 * expiry date. When a subject holds several docs of one type (renewals), the one
 * expiring LAST counts — the older one is history.
 */
export function complianceIssues(
  subjects: { type: Exclude<SubjectType, "company">; id: string }[],
  docs: ComplianceDoc[],
  today: string,
): ComplianceIssue[] {
  const out: ComplianceIssue[] = [];
  for (const s of subjects) {
    for (const t of REQUIRED_DOCS[s.type]) {
      const mine = docs.filter(
        (d) => d.subject_type === s.type && d.subject_id === s.id && d.doc_type === t,
      );
      if (mine.length === 0) {
        out.push({
          subject_type: s.type,
          subject_id: s.id,
          doc_type: t,
          state: "MISSING",
          daysLeft: null,
          doc_id: null,
        });
        continue;
      }
      const best = [...mine].sort((a, b) =>
        (b.expires_at ?? "9999-12-31").localeCompare(a.expires_at ?? "9999-12-31"),
      )[0]!;
      const { state, daysLeft } = docState(best.expires_at, today, best.remind_days_before, t);
      if (state !== "VALID")
        out.push({
          subject_type: s.type,
          subject_id: s.id,
          doc_type: t,
          state,
          daysLeft,
          doc_id: best.id,
        });
    }
  }
  return out;
}

/** Can this driver be dispatched? CDL or medical certificate expired/missing blocks it. */
export function driverDispatchBlockers(issues: ComplianceIssue[], driverId: string): string[] {
  return issues
    .filter((i) => i.subject_type === "driver" && i.subject_id === driverId)
    .filter(
      (i) =>
        (i.doc_type === "CDL" || i.doc_type === "MEDICAL_CERT") &&
        (i.state === "EXPIRED" || i.state === "MISSING"),
    )
    .map((i) => `${DOC_LABEL[i.doc_type]} ${i.state === "EXPIRED" ? "expired" : "missing"}`);
}

// ---------------------------------------------------------------------------
// Maintenance
// ---------------------------------------------------------------------------
export type Schedule = {
  id: string;
  task: string;
  interval_days: number | null;
  interval_miles: number | null;
  last_done_at: string | null;
  last_done_miles: number | null;
  remind_days_before: number;
  remind_miles_before: number;
};
export type MaintState = "OK" | "DUE_SOON" | "OVERDUE" | "NEVER_DONE";

export function maintenanceStatus(s: Schedule, today: string, odometer: number | null) {
  if (!s.last_done_at && s.last_done_miles === null)
    return {
      state: "NEVER_DONE" as MaintState,
      dueDate: null,
      dueMiles: null,
      daysLeft: null,
      milesLeft: null,
    };
  let dueDate: string | null = null;
  let daysLeft: number | null = null;
  if (s.interval_days && s.last_done_at) {
    const d = new Date(`${s.last_done_at}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + s.interval_days);
    dueDate = d.toISOString().slice(0, 10);
    daysLeft = dayDiff(today, dueDate);
  }
  let dueMiles: number | null = null;
  let milesLeft: number | null = null;
  if (s.interval_miles && s.last_done_miles !== null) {
    dueMiles = s.last_done_miles + s.interval_miles;
    if (odometer !== null) milesLeft = dueMiles - odometer;
  }
  let state: MaintState = "OK";
  if ((daysLeft !== null && daysLeft < 0) || (milesLeft !== null && milesLeft < 0))
    state = "OVERDUE";
  else if (
    (daysLeft !== null && daysLeft <= s.remind_days_before) ||
    (milesLeft !== null && milesLeft <= s.remind_miles_before)
  )
    state = "DUE_SOON";
  return { state, dueDate, dueMiles, daysLeft, milesLeft };
}
