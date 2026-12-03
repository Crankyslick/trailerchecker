import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ShieldCheck, Plus, Pencil, Trash2, Upload } from "lucide-react";
import { guard } from "@/lib/route-guard";
import { supabase } from "@/integrations/supabase/client";
import {
  useComplianceDocs,
  useDriversLite,
  useTractorsLite,
  useMaintenanceSchedules,
  insertRow,
  updateRow,
  deleteRow,
  invalidateOps,
  type DocRow,
  type ScheduleRow,
} from "@/hooks/use-operations";
import {
  DOC_LABEL,
  REQUIRED_DOCS,
  complianceIssues,
  maintenanceStatus,
  type DocType,
  type ComplianceDoc,
} from "@/lib/compliance";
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
  etToday,
  num,
  txt,
  type FieldDef,
  type Tone,
} from "@/components/ops-ui";

export const Route = createFileRoute("/_authenticated/compliance")({
  beforeLoad: guard({ roles: ["owner", "admin", "dispatcher"], product: "trailer" }),
  head: () => ({ meta: [{ title: "Compliance & Maintenance — Me Do Logistics" }] }),
  component: CompliancePage,
});

type Tab = "attention" | "drivers" | "vehicles" | "maintenance";
const STATE_TONE: Record<string, Tone> = {
  EXPIRED: "bad",
  MISSING: "bad",
  EXPIRING: "warn",
  NO_EXPIRY: "warn",
};
const DRIVER_DOCS: DocType[] = [
  "CDL",
  "MEDICAL_CERT",
  "MVR",
  "PSP",
  "DQ_APPLICATION",
  "ROAD_TEST",
  "DRUG_TEST",
  "ANNUAL_REVIEW",
  "TWIC",
  "OTHER",
];
const VEHICLE_DOCS: DocType[] = [
  "REGISTRATION",
  "INSURANCE",
  "ANNUAL_INSPECTION",
  "IFTA",
  "IRP",
  "LEASE",
  "OTHER",
];

function CompliancePage() {
  const [tab, setTab] = useState<Tab>("attention");
  const { data: docs = [], error } = useComplianceDocs();
  const { data: drivers = [] } = useDriversLite();
  const { data: tractors = [] } = useTractorsLite();
  const { data: sched = [] } = useMaintenanceSchedules();
  const today = etToday();

  const subjects = useMemo(
    () => [
      ...drivers.filter((d) => d.active).map((d) => ({ type: "driver" as const, id: d.id })),
      ...tractors
        .filter((t) => t.status === "ACTIVE")
        .map((t) => ({ type: "tractor" as const, id: t.id })),
    ],
    [drivers, tractors],
  );
  const issues = useMemo(
    () => complianceIssues(subjects, docs as ComplianceDoc[], today),
    [subjects, docs, today],
  );
  const maint = useMemo(
    () =>
      sched
        .filter((s) => s.active)
        .map((s) => ({
          s,
          st: maintenanceStatus(
            s,
            today,
            tractors.find((t) => t.id === s.asset_id)?.odometer_miles ?? null,
          ),
        })),
    [sched, tractors, today],
  );
  const maintBad = maint.filter(
    (m) => m.st.state === "OVERDUE" || m.st.state === "DUE_SOON",
  ).length;
  const name = (type: string, id: string | null) =>
    type === "driver"
      ? drivers.find((d) => d.id === id)?.name
      : type === "tractor"
        ? tractors.find((t) => t.id === id)?.unit_number
        : "Company";

  return (
    <div className="p-4 md:p-6 space-y-4">
      <div>
        <h1 className="text-lg font-semibold flex items-center gap-2">
          <ShieldCheck className="h-5 w-5" /> Compliance & Maintenance
        </h1>
        <p className="text-sm text-muted-foreground">
          Driver qualification files, CDL and medical certificate expiry, registration, insurance,
          inspections and maintenance schedules.
        </p>
      </div>
      {error && (
        <div className="text-sm text-danger">
          Could not load: {(error as Error).message}. Has migration 0006 been applied?
        </div>
      )}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Stat
          label="Expired / missing"
          value={issues.filter((i) => i.state === "EXPIRED" || i.state === "MISSING").length}
          tone="bad"
        />
        <Stat
          label="Expiring soon"
          value={issues.filter((i) => i.state === "EXPIRING").length}
          tone="warn"
        />
        <Stat
          label="Maintenance due / overdue"
          value={maintBad}
          tone={maintBad ? "warn" : undefined}
        />
        <Stat label="Items tracked" value={docs.length} />
      </div>
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { key: "attention", label: "Needs attention", badge: issues.length },
          { key: "drivers", label: "Driver files" },
          { key: "vehicles", label: "Vehicle documents" },
          { key: "maintenance", label: "Maintenance", badge: maintBad },
        ]}
      />
      {tab === "attention" && (
        <Card title="Needs attention">
          {issues.length === 0 ? (
            <Empty>Everything required is on file and current.</Empty>
          ) : (
            <Table head={["Who / what", "Document", "Status", "Detail"]}>
              {[...issues]
                .sort((a, b) => (a.daysLeft ?? -9999) - (b.daysLeft ?? -9999))
                .map((i, k) => (
                  <tr key={k}>
                    <td className="py-2 pr-3">
                      {name(i.subject_type, i.subject_id)}{" "}
                      <span className="text-xs text-muted-foreground">({i.subject_type})</span>
                    </td>
                    <td className="py-2 pr-3">{DOC_LABEL[i.doc_type]}</td>
                    <td className="py-2 pr-3">
                      <Pill tone={STATE_TONE[i.state]}>{i.state.replace("_", " ")}</Pill>
                    </td>
                    <td className="py-2 text-xs">
                      {i.state === "MISSING"
                        ? "Nothing on file"
                        : i.state === "NO_EXPIRY"
                          ? "No expiry date recorded"
                          : i.daysLeft! < 0
                            ? `Expired ${-i.daysLeft!} day(s) ago`
                            : `Expires in ${i.daysLeft} day(s)`}
                    </td>
                  </tr>
                ))}
            </Table>
          )}
        </Card>
      )}
      {tab === "drivers" && (
        <DocsPanel
          kind="driver"
          subjects={drivers.filter((d) => d.active).map((d) => ({ id: d.id, label: d.name }))}
          docs={docs}
          types={DRIVER_DOCS}
        />
      )}
      {tab === "vehicles" && (
        <DocsPanel
          kind="tractor"
          subjects={tractors.map((t) => ({ id: t.id, label: t.unit_number }))}
          docs={docs}
          types={VEHICLE_DOCS}
        />
      )}
      {tab === "maintenance" && <MaintenancePanel maint={maint} />}
    </div>
  );
}

function DocsPanel({
  kind,
  subjects,
  docs,
  types,
}: {
  kind: "driver" | "tractor";
  subjects: { id: string; label: string }[];
  docs: DocRow[];
  types: DocType[];
}) {
  const qc = useQueryClient();
  const today = etToday();
  const [edit, setEdit] = useState<{ doc: DocRow | null; subjectId?: string } | null>(null);
  const required = REQUIRED_DOCS[kind];
  const issues = complianceIssues(
    subjects.map((s) => ({ type: kind, id: s.id })),
    docs as ComplianceDoc[],
    today,
  );
  const refresh = () => invalidateOps(qc, "compliance_documents");
  async function open(path: string) {
    const { data, error } = await supabase.storage
      .from("load-documents")
      .createSignedUrl(path, 120);
    if (error || !data) return toast.error(error?.message ?? "Could not open");
    window.open(data.signedUrl, "_blank", "noopener");
  }
  return (
    <Card
      title={kind === "driver" ? "Driver qualification files" : "Vehicle documents"}
      actions={
        <button className={btnPrimary} onClick={() => setEdit({ doc: null })}>
          <Plus className="h-3.5 w-3.5" /> Add document
        </button>
      }
    >
      {subjects.length === 0 ? (
        <Empty>No {kind === "driver" ? "drivers" : "tractors"} yet.</Empty>
      ) : (
        <div className="space-y-4">
          {subjects.map((s) => {
            const mine = docs.filter((d) => d.subject_type === kind && d.subject_id === s.id);
            const missing = required.filter((t) => !mine.some((d) => d.doc_type === t));
            return (
              <div key={s.id} className="rounded-md border border-border p-3">
                <div className="flex items-center justify-between mb-2">
                  <b>{s.label}</b>
                  <div className="flex gap-1 flex-wrap">
                    {issues
                      .filter((i) => i.subject_id === s.id)
                      .map((i, k) => (
                        <Pill key={k} tone={STATE_TONE[i.state]}>
                          {DOC_LABEL[i.doc_type]}: {i.state.toLowerCase().replace("_", " ")}
                        </Pill>
                      ))}
                    {issues.every((i) => i.subject_id !== s.id) && <Pill tone="ok">Compliant</Pill>}
                  </div>
                </div>
                {mine.length === 0 ? (
                  <div className="text-xs text-muted-foreground">
                    No documents. Missing: {missing.map((t) => DOC_LABEL[t]).join(", ")}
                  </div>
                ) : (
                  <Table head={["Document", "Number", "Issued", "Expires", "Remind", ""]}>
                    {mine.map((d) => {
                      const cs = complianceIssues(
                        [{ type: kind, id: s.id }],
                        [d as ComplianceDoc],
                        today,
                      ).find((i) => i.doc_type === d.doc_type);
                      return (
                        <tr key={d.id}>
                          <td className="py-1.5 pr-3">{DOC_LABEL[d.doc_type as DocType]}</td>
                          <td className="py-1.5 pr-3 text-xs">{d.doc_number ?? "—"}</td>
                          <td className="py-1.5 pr-3 text-xs">{d.issued_at ?? "—"}</td>
                          <td className="py-1.5 pr-3 text-xs">
                            {d.expires_at ?? "—"}{" "}
                            {cs && cs.state !== "MISSING" && (
                              <Pill tone={STATE_TONE[cs.state] ?? "mute"}>
                                {cs.state === "EXPIRED" ? "expired" : "soon"}
                              </Pill>
                            )}
                          </td>
                          <td className="py-1.5 pr-3 text-xs">{d.remind_days_before}d</td>
                          <td className="py-1.5 flex gap-1">
                            {d.storage_path && (
                              <button className={btnCls} onClick={() => void open(d.storage_path!)}>
                                View
                              </button>
                            )}
                            <button className={btnCls} onClick={() => setEdit({ doc: d })}>
                              <Pencil className="h-3 w-3" />
                            </button>
                            <button
                              className={btnCls}
                              onClick={async () => {
                                if (!window.confirm("Delete this document record?")) return;
                                await deleteRow("compliance_documents", d.id);
                                void refresh();
                              }}
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </Table>
                )}
              </div>
            );
          })}
        </div>
      )}
      {edit && (
        <DocForm
          kind={kind}
          doc={edit.doc}
          subjects={subjects}
          types={types}
          onClose={() => setEdit(null)}
          onSaved={refresh}
        />
      )}
    </Card>
  );
}

function DocForm({
  kind,
  doc,
  subjects,
  types,
  onClose,
  onSaved,
}: {
  kind: "driver" | "tractor";
  doc: DocRow | null;
  subjects: { id: string; label: string }[];
  types: DocType[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const fields: FieldDef[] = [
    {
      name: "subject_id",
      label: kind === "driver" ? "Driver" : "Tractor",
      type: "select",
      required: true,
      options: subjects.map((s) => ({ value: s.id, label: s.label })),
    },
    {
      name: "doc_type",
      label: "Document",
      type: "select",
      required: true,
      options: types.map((t) => ({ value: t, label: DOC_LABEL[t] })),
    },
    { name: "doc_number", label: "Number" },
    { name: "issuer", label: "Issuer / state" },
    { name: "issued_at", label: "Issued", type: "date" },
    { name: "expires_at", label: "Expires", type: "date" },
    { name: "remind_days_before", label: "Remind (days before)", type: "number" },
    { name: "notes", label: "Notes", type: "textarea" },
  ];
  return (
    <FormModal
      title={doc ? "Edit document" : "Add document"}
      fields={fields}
      onClose={onClose}
      initial={{
        subject_id: doc?.subject_id ?? "",
        doc_type: doc?.doc_type ?? "",
        doc_number: doc?.doc_number ?? "",
        issuer: doc?.issuer ?? "",
        issued_at: doc?.issued_at ?? "",
        expires_at: doc?.expires_at ?? "",
        remind_days_before: String(doc?.remind_days_before ?? 30),
        notes: doc?.notes ?? "",
      }}
      extra={() => (
        <label className="block text-xs space-y-1">
          <span className="text-muted-foreground flex items-center gap-1">
            <Upload className="h-3 w-3" /> Scan / photo (optional)
          </span>
          <input
            type="file"
            accept="image/*,application/pdf"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            className="block text-xs"
          />
        </label>
      )}
      onSubmit={async (v) => {
        if (v["issued_at"] && v["expires_at"] && String(v["expires_at"]) < String(v["issued_at"]))
          throw new Error("Expiry is before the issue date");
        let path = doc?.storage_path ?? null;
        if (file) {
          if (file.size > 15 * 1024 * 1024) throw new Error("File is larger than 15 MB");
          const { data: cid } = await (
            supabase as unknown as { rpc: (f: string) => Promise<{ data: string | null }> }
          ).rpc("current_company_id");
          if (!cid) throw new Error("No company linked to your account");
          path = `${cid}/compliance/${crypto.randomUUID()}-${file.name.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
          const { error } = await supabase.storage
            .from("load-documents")
            .upload(path, file, { contentType: file.type });
          if (error) throw new Error(error.message);
        }
        const body = {
          subject_type: kind,
          subject_id: v["subject_id"],
          doc_type: v["doc_type"],
          doc_number: txt(v["doc_number"]),
          issuer: txt(v["issuer"]),
          issued_at: txt(v["issued_at"]),
          expires_at: txt(v["expires_at"]),
          remind_days_before: num(v["remind_days_before"]) ?? 30,
          notes: txt(v["notes"]),
          storage_path: path,
        };
        if (doc) await updateRow("compliance_documents", doc.id, body);
        else await insertRow("compliance_documents", body);
        onSaved();
        toast.success("Saved");
      }}
    />
  );
}

function MaintenancePanel({
  maint,
}: {
  maint: { s: ScheduleRow; st: ReturnType<typeof maintenanceStatus> }[];
}) {
  const qc = useQueryClient();
  const { data: tractors = [] } = useTractorsLite();
  const [edit, setEdit] = useState<ScheduleRow | "new" | null>(null);
  const [done, setDone] = useState<ScheduleRow | null>(null);
  const tone = (s: string): Tone =>
    s === "OVERDUE" ? "bad" : s === "DUE_SOON" || s === "NEVER_DONE" ? "warn" : "ok";
  const refresh = () => invalidateOps(qc, "maintenance_schedules");
  return (
    <Card
      title="Maintenance & inspection schedules"
      actions={
        <button className={btnPrimary} onClick={() => setEdit("new")}>
          <Plus className="h-3.5 w-3.5" /> Add schedule
        </button>
      }
    >
      <p className="text-xs text-muted-foreground mb-3">
        Interval by days, miles or both — whichever comes first. Mileage comes from the tractor
        odometer, updated automatically by telematics. Use "DOT annual inspection" as a task to get
        inspection reminders.
      </p>
      {maint.length === 0 ? (
        <Empty>No schedules yet.</Empty>
      ) : (
        <Table head={["Unit", "Task", "Last done", "Next due", "Remaining", "Status", ""]}>
          {maint.map(({ s, st }) => (
            <tr key={s.id}>
              <td className="py-2 pr-3 font-mono">
                {tractors.find((t) => t.id === s.asset_id)?.unit_number ?? "?"}
              </td>
              <td className="py-2 pr-3">{s.task}</td>
              <td className="py-2 pr-3 text-xs">
                {s.last_done_at ?? "—"}
                {s.last_done_miles !== null ? ` · ${s.last_done_miles.toLocaleString()} mi` : ""}
              </td>
              <td className="py-2 pr-3 text-xs">
                {st.dueDate ?? "—"}
                {st.dueMiles !== null ? ` · ${st.dueMiles.toLocaleString()} mi` : ""}
              </td>
              <td className="py-2 pr-3 text-xs">
                {st.daysLeft !== null ? `${st.daysLeft}d` : ""}
                {st.daysLeft !== null && st.milesLeft !== null ? " / " : ""}
                {st.milesLeft !== null ? `${st.milesLeft.toLocaleString()} mi` : ""}
                {st.daysLeft === null && st.milesLeft === null ? "—" : ""}
              </td>
              <td className="py-2 pr-3">
                <Pill tone={tone(st.state)}>{st.state.replace("_", " ")}</Pill>
              </td>
              <td className="py-2 flex gap-1">
                <button className={btnCls} onClick={() => setDone(s)}>
                  Mark done
                </button>
                <button className={btnCls} onClick={() => setEdit(s)}>
                  <Pencil className="h-3 w-3" />
                </button>
              </td>
            </tr>
          ))}
        </Table>
      )}
      {edit && (
        <FormModal
          title="Maintenance schedule"
          onClose={() => setEdit(null)}
          fields={[
            {
              name: "asset_id",
              label: "Tractor",
              type: "select",
              required: true,
              options: tractors.map((t) => ({ value: t.id, label: t.unit_number })),
            },
            {
              name: "task",
              label: "Task",
              required: true,
              placeholder: "PM service / DOT annual inspection",
            },
            { name: "interval_days", label: "Every (days)", type: "number" },
            { name: "interval_miles", label: "Every (miles)", type: "number" },
            { name: "last_done_at", label: "Last done", type: "date" },
            { name: "last_done_miles", label: "Odometer at last", type: "number" },
            { name: "remind_days_before", label: "Remind (days)", type: "number" },
            { name: "remind_miles_before", label: "Remind (miles)", type: "number" },
            { name: "active", label: "Active", type: "checkbox" },
          ]}
          initial={
            edit === "new"
              ? { remind_days_before: "14", remind_miles_before: "1000", active: true }
              : {
                  asset_id: edit.asset_id,
                  task: edit.task,
                  interval_days: edit.interval_days?.toString() ?? "",
                  interval_miles: edit.interval_miles?.toString() ?? "",
                  last_done_at: edit.last_done_at ?? "",
                  last_done_miles: edit.last_done_miles?.toString() ?? "",
                  remind_days_before: String(edit.remind_days_before),
                  remind_miles_before: String(edit.remind_miles_before),
                  active: edit.active,
                }
          }
          onSubmit={async (v) => {
            if (!num(v["interval_days"]) && !num(v["interval_miles"]))
              throw new Error("Set an interval in days, miles, or both");
            const body = {
              asset_type: "tractor",
              asset_id: v["asset_id"],
              task: v["task"],
              interval_days: num(v["interval_days"]),
              interval_miles: num(v["interval_miles"]),
              last_done_at: txt(v["last_done_at"]),
              last_done_miles: num(v["last_done_miles"]),
              remind_days_before: num(v["remind_days_before"]) ?? 14,
              remind_miles_before: num(v["remind_miles_before"]) ?? 1000,
              active: !!v["active"],
            };
            if (edit === "new") await insertRow("maintenance_schedules", body);
            else await updateRow("maintenance_schedules", edit.id, body);
            void refresh();
          }}
        />
      )}
      {done && (
        <FormModal
          title={`Complete: ${done.task}`}
          onClose={() => setDone(null)}
          submitLabel="Record"
          initial={{
            performed_at: etToday(),
            odometer_miles:
              tractors.find((t) => t.id === done.asset_id)?.odometer_miles?.toString() ?? "",
          }}
          fields={[
            { name: "performed_at", label: "Date", type: "date", required: true },
            { name: "odometer_miles", label: "Odometer", type: "number" },
            { name: "vendor", label: "Shop / vendor" },
            { name: "cost", label: "Cost ($)", type: "number", step: "0.01" },
            { name: "notes", label: "Notes", type: "textarea" },
          ]}
          onSubmit={async (v) => {
            await insertRow("maintenance_records", {
              schedule_id: done.id,
              asset_type: done.asset_type,
              asset_id: done.asset_id,
              performed_at: v["performed_at"],
              odometer_miles: num(v["odometer_miles"]),
              vendor: txt(v["vendor"]),
              cost: num(v["cost"]),
              notes: txt(v["notes"]),
            });
            void refresh();
            toast.success("Recorded — next due date rolled forward");
          }}
        />
      )}
    </Card>
  );
}
