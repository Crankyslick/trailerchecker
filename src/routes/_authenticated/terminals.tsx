import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Anchor, Plus, Pencil, Trash2, Upload } from "lucide-react";
import { guard } from "@/lib/route-guard";
import { supabase } from "@/integrations/supabase/client";
import {
  useTerminals,
  useAppointments,
  useAvailability,
  useGateEvents,
  useEmptyReturns,
  useEirs,
  useRestrictions,
  useTariffs,
  useDriversLite,
  insertRow,
  updateRow,
  upsertRow,
  deleteRow,
  invalidateOps,
  type Appointment,
  type AvailabilityRow,
  type EmptyReturn,
  type RestrictionRow,
  type TariffRow,
  type Terminal,
} from "@/hooks/use-operations";
import {
  accruedCharge,
  chargeAlerts,
  lfdStatus,
  normalizeContainerNumber,
  isValidContainerNumber,
  perDiemFreeThrough,
  validateAppointment,
  type LfdLevel,
  type MoveType,
  type Tier,
} from "@/lib/terminal";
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
  fmtDT,
  fromLocalInput,
  money,
  num,
  toLocalInput,
  txt,
  type FieldDef,
  type Tone,
} from "@/components/ops-ui";

export const Route = createFileRoute("/_authenticated/terminals")({
  beforeLoad: guard({ roles: ["owner", "admin", "dispatcher"], product: "drayage" }),
  head: () => ({ meta: [{ title: "Terminals — Me Do Logistics" }] }),
  component: TerminalsPage,
});

type Tab =
  "containers" | "appointments" | "gate" | "restrictions" | "returns" | "tariffs" | "setup";
const MOVES: { value: MoveType; label: string }[] = [
  { value: "PICKUP_FULL", label: "Pick up full" },
  { value: "RETURN_EMPTY", label: "Return empty" },
  { value: "PICKUP_EMPTY", label: "Pick up empty" },
  { value: "DROP_FULL", label: "Drop full" },
];
const LFD_TONE: Record<LfdLevel, Tone> = {
  NONE: "mute",
  OK: "ok",
  WARNING: "warn",
  URGENT: "bad",
  TODAY: "bad",
  OVERDUE: "bad",
};

function TerminalsPage() {
  const [tab, setTab] = useState<Tab>("containers");
  const terminals = useTerminals();
  const avail = useAvailability();
  const gates = useGateEvents();
  const restrictions = useRestrictions();
  const today = etToday();

  const pickedUp = useMemo(
    () =>
      new Set(
        (gates.data ?? []).filter((g) => g.event_type === "OUTGATE").map((g) => g.container_number),
      ),
    [gates.data],
  );
  const overdue = (avail.data ?? []).filter((a) =>
    ["OVERDUE", "TODAY"].includes(
      lfdStatus(a.last_free_day, today, pickedUp.has(a.container_number)).level,
    ),
  ).length;
  const nowRestr = (restrictions.data ?? []).filter(
    (r) => new Date(r.starts_at) <= new Date() && (!r.ends_at || new Date(r.ends_at) > new Date()),
  );

  return (
    <div className="p-4 md:p-6 space-y-4">
      <div>
        <h1 className="text-lg font-semibold flex items-center gap-2">
          <Anchor className="h-5 w-5" /> Terminals
        </h1>
        <p className="text-sm text-muted-foreground">
          Appointments, live container availability, vessel and gate activity, Last Free Day, empty
          return and demurrage / per-diem exposure.
        </p>
      </div>

      {nowRestr.length > 0 && (
        <div className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm space-y-1">
          <div className="font-medium text-warning">Active terminal restrictions</div>
          {nowRestr.map((r) => (
            <div key={r.id}>
              • {r.title}
              {r.ends_at ? ` — until ${fmtDT(r.ends_at)}` : ""}{" "}
              <Pill tone={r.severity === "BLOCKING" ? "bad" : "warn"}>{r.severity}</Pill>
            </div>
          ))}
        </div>
      )}

      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { key: "containers", label: "Containers", badge: overdue },
          { key: "appointments", label: "Appointments" },
          { key: "gate", label: "Gate & EIR" },
          { key: "restrictions", label: "Closures & restrictions" },
          { key: "returns", label: "Empty return" },
          { key: "tariffs", label: "Demurrage & per diem" },
          { key: "setup", label: "Terminals" },
        ]}
      />

      {terminals.error && (
        <div className="text-sm text-danger">
          Could not load terminals: {(terminals.error as Error).message}. Has migration 0006 been
          applied?
        </div>
      )}
      {tab === "containers" && <ContainersTab today={today} pickedUp={pickedUp} />}
      {tab === "appointments" && <AppointmentsTab />}
      {tab === "gate" && <GateTab />}
      {tab === "restrictions" && <RestrictionsTab />}
      {tab === "returns" && <ReturnsTab />}
      {tab === "tariffs" && <TariffsTab />}
      {tab === "setup" && <SetupTab />}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
function termOptions(t: Terminal[] | undefined) {
  return (t ?? []).map((x) => ({ value: x.id, label: `${x.code} — ${x.name}` }));
}

function ContainersTab({ today, pickedUp }: { today: string; pickedUp: Set<string> }) {
  const qc = useQueryClient();
  const { data: rows = [] } = useAvailability();
  const { data: terminals } = useTerminals();
  const { data: returns } = useEmptyReturns();
  const { data: tariffs = [] } = useTariffs();
  const { data: gates = [] } = useGateEvents();
  const [edit, setEdit] = useState<AvailabilityRow | "new" | null>(null);
  const tName = (id: string | null) => terminals?.find((t) => t.id === id)?.code ?? "—";

  const enriched = rows.map((a) => {
    const out = gates.find(
      (g) => g.container_number === a.container_number && g.event_type === "OUTGATE",
    );
    const back = out
      ? gates.find(
          (g) =>
            g.container_number === a.container_number &&
            g.event_type === "INGATE" &&
            g.occurred_at > out.occurred_at,
        )
      : undefined;
    const dayOf = (iso: string) =>
      new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(iso));
    const dem =
      tariffs.find(
        (t) => t.charge_type === "DEMURRAGE" && t.active && t.terminal_id === a.terminal_id,
      ) ?? tariffs.find((t) => t.charge_type === "DEMURRAGE" && t.active && !t.terminal_id);
    const pd = tariffs.find(
      (t) =>
        t.charge_type === "PER_DIEM" &&
        t.active &&
        t.steamship_line &&
        a.steamship_line &&
        t.steamship_line.toLowerCase() === a.steamship_line.toLowerCase(),
    );
    const alerts = chargeAlerts({
      containerNumber: a.container_number,
      today,
      lastFreeDay: a.last_free_day,
      pickedUpDay: out ? dayOf(out.occurred_at) : null,
      perDiemFreeThroughDay:
        out && pd ? perDiemFreeThrough(dayOf(out.occurred_at), pd.free_days) : null,
      returnedDay: back ? dayOf(back.occurred_at) : null,
      demurrageTiers: (dem?.tiers ?? []) as Tier[],
      perDiemTiers: (pd?.tiers ?? []) as Tier[],
    });
    return { a, lfd: lfdStatus(a.last_free_day, today, !!out), alerts, out: !!out, back: !!back };
  });
  const exposure = enriched.flatMap((e) => e.alerts).reduce((s, x) => s + x.amountToDate, 0);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <Stat label="Tracked containers" value={rows.length} />
        <Stat
          label="Available now"
          value={rows.filter((r) => r.available && !pickedUp.has(r.container_number)).length}
          tone="ok"
        />
        <Stat
          label="With active holds"
          value={rows.filter((r) => r.holds.some((h) => h.active)).length}
          tone="warn"
        />
        <Stat
          label="LFD today / overdue"
          value={enriched.filter((e) => ["TODAY", "OVERDUE"].includes(e.lfd.level)).length}
          tone="bad"
        />
        <Stat
          label="Accrued exposure"
          value={money(exposure)}
          tone={exposure > 0 ? "bad" : undefined}
        />
      </div>
      <Card
        title="Live container availability"
        actions={
          <button className={btnPrimary} onClick={() => setEdit("new")}>
            <Plus className="h-3.5 w-3.5" /> Add / update container
          </button>
        }
      >
        {rows.length === 0 ? (
          <Empty>
            No containers yet. Add one, or point your terminal feed at the Terminal endpoint
            (Integrations).
          </Empty>
        ) : (
          <Table
            head={[
              "Container",
              "Terminal",
              "Vessel",
              "Discharged",
              "Available",
              "Holds",
              "Last free day",
              "Charges",
              "Return to",
              "",
            ]}
          >
            {enriched
              .sort((x, y) => (x.a.last_free_day ?? "9").localeCompare(y.a.last_free_day ?? "9"))
              .map(({ a, lfd, alerts, out }) => (
                <tr key={a.id} className="align-top">
                  <td className="py-2 pr-3 font-mono text-xs">
                    {a.container_number}
                    <div className="text-muted-foreground font-sans">
                      {a.steamship_line ?? ""} {a.size ?? ""}
                    </div>
                  </td>
                  <td className="py-2 pr-3">{tName(a.terminal_id)}</td>
                  <td className="py-2 pr-3 text-xs">
                    {a.vessel_name ?? "—"}
                    {a.voyage ? ` / ${a.voyage}` : ""}
                    <div className="text-muted-foreground">
                      {a.vessel_arrived_at
                        ? `Arrived ${fmtDT(a.vessel_arrived_at)}`
                        : a.vessel_eta
                          ? `ETA ${fmtDT(a.vessel_eta)}`
                          : ""}
                    </div>
                  </td>
                  <td className="py-2 pr-3 text-xs">{fmtDT(a.discharged_at)}</td>
                  <td className="py-2 pr-3">
                    {out ? (
                      <Pill tone="mute">Picked up</Pill>
                    ) : a.available ? (
                      <Pill tone="ok">Available</Pill>
                    ) : (
                      <Pill tone="warn">Not yet</Pill>
                    )}
                  </td>
                  <td className="py-2 pr-3">
                    {a.holds
                      .filter((h) => h.active)
                      .map((h) => (
                        <Pill key={h.type} tone="bad">
                          {h.type}
                        </Pill>
                      ))}
                    {a.holds.every((h) => !h.active) && "—"}
                  </td>
                  <td className="py-2 pr-3">
                    {a.last_free_day ? (
                      <>
                        <Pill tone={LFD_TONE[lfd.level]}>
                          {a.last_free_day}
                          {lfd.daysLeft !== null
                            ? ` · ${lfd.daysLeft < 0 ? `${-lfd.daysLeft}d over` : lfd.daysLeft === 0 ? "today" : `${lfd.daysLeft}d`}`
                            : ""}
                        </Pill>
                        <div className="text-[10px] text-muted-foreground">
                          {a.lfd_source ?? ""}
                        </div>
                      </>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="py-2 pr-3 text-xs">
                    {alerts.length
                      ? alerts.map((x) => (
                          <div
                            key={x.key}
                            className={x.level === "ACCRUING" ? "text-danger" : "text-warning"}
                          >
                            {x.message}
                          </div>
                        ))
                      : "—"}
                  </td>
                  <td className="py-2 pr-3 text-xs max-w-[220px]">
                    {returns?.find((r) => r.id === a.empty_return_location_id)?.name ?? "—"}
                    {a.return_instructions ? (
                      <div className="text-muted-foreground">{a.return_instructions}</div>
                    ) : null}
                  </td>
                  <td className="py-2">
                    <button className={btnCls} onClick={() => setEdit(a)}>
                      <Pencil className="h-3 w-3" />
                    </button>
                  </td>
                </tr>
              ))}
          </Table>
        )}
      </Card>
      {edit && (
        <AvailabilityForm
          row={edit === "new" ? null : edit}
          terminals={terminals}
          returns={returns}
          onClose={() => setEdit(null)}
          onSaved={() => invalidateOps(qc, "container_availability")}
        />
      )}
    </div>
  );
}

function AvailabilityForm({
  row,
  terminals,
  returns,
  onClose,
  onSaved,
}: {
  row: AvailabilityRow | null;
  terminals?: Terminal[];
  returns?: EmptyReturn[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const fields: FieldDef[] = [
    { name: "container_number", label: "Container #", required: true, placeholder: "MSKU1234567" },
    { name: "terminal_id", label: "Terminal", type: "select", options: termOptions(terminals) },
    { name: "steamship_line", label: "Steamship line" },
    {
      name: "size",
      label: "Size",
      type: "select",
      options: ["20", "40", "40HC", "45"].map((s) => ({ value: s, label: s })),
    },
    { name: "vessel_name", label: "Vessel" },
    { name: "voyage", label: "Voyage" },
    { name: "vessel_eta", label: "Vessel ETA", type: "datetime-local" },
    { name: "vessel_arrived_at", label: "Vessel arrived", type: "datetime-local" },
    { name: "discharged_at", label: "Discharged", type: "datetime-local" },
    { name: "last_free_day", label: "Last free day", type: "date" },
    { name: "available", label: "Available for pickup", type: "checkbox" },
    { name: "hold_customs", label: "Customs hold", type: "checkbox" },
    { name: "hold_freight", label: "Freight hold", type: "checkbox" },
    { name: "hold_usda", label: "USDA / other hold", type: "checkbox" },
    {
      name: "empty_return_location_id",
      label: "Empty return location",
      type: "select",
      options: (returns ?? []).filter((r) => r.active).map((r) => ({ value: r.id, label: r.name })),
    },
    { name: "return_instructions", label: "Return instructions", type: "textarea" },
  ];
  const h = (t: string) => row?.holds.find((x) => x.type === t)?.active ?? false;
  return (
    <FormModal
      title={row ? `Container ${row.container_number}` : "Add container"}
      fields={fields}
      onClose={onClose}
      initial={{
        container_number: row?.container_number ?? "",
        terminal_id: row?.terminal_id ?? "",
        steamship_line: row?.steamship_line ?? "",
        size: row?.size ?? "",
        vessel_name: row?.vessel_name ?? "",
        voyage: row?.voyage ?? "",
        vessel_eta: toLocalInput(row?.vessel_eta),
        vessel_arrived_at: toLocalInput(row?.vessel_arrived_at),
        discharged_at: toLocalInput(row?.discharged_at),
        last_free_day: row?.last_free_day ?? "",
        available: row?.available ?? false,
        hold_customs: h("CUSTOMS"),
        hold_freight: h("FREIGHT"),
        hold_usda: h("USDA"),
        empty_return_location_id: row?.empty_return_location_id ?? "",
        return_instructions: row?.return_instructions ?? "",
      }}
      onSubmit={async (v) => {
        const cn = normalizeContainerNumber(String(v["container_number"]));
        if (!/^[A-Z]{4}\d{7}$/.test(cn))
          throw new Error("Container number must be 4 letters + 7 digits");
        if (!isValidContainerNumber(cn))
          toast.warning("Check digit doesn't validate — saved anyway; double-check the number.");
        const body = {
          container_number: cn,
          terminal_id: txt(v["terminal_id"]),
          steamship_line: txt(v["steamship_line"]),
          size: txt(v["size"]),
          vessel_name: txt(v["vessel_name"]),
          voyage: txt(v["voyage"]),
          vessel_eta: fromLocalInput(String(v["vessel_eta"])),
          vessel_arrived_at: fromLocalInput(String(v["vessel_arrived_at"])),
          discharged_at: fromLocalInput(String(v["discharged_at"])),
          last_free_day: txt(v["last_free_day"]),
          lfd_source: txt(v["last_free_day"]) ? "manual" : null,
          available: !!v["available"],
          available_at: v["available"] ? (row?.available_at ?? new Date().toISOString()) : null,
          holds: [
            ["CUSTOMS", "hold_customs"],
            ["FREIGHT", "hold_freight"],
            ["USDA", "hold_usda"],
          ].map(([t, k]) => ({ type: t, active: !!v[k!] })),
          empty_return_location_id: txt(v["empty_return_location_id"]),
          return_instructions: txt(v["return_instructions"]),
          source: "manual",
          last_synced_at: new Date().toISOString(),
        };
        if (row) await updateRow("container_availability", row.id, body);
        else {
          await upsertRow("container_availability", body, "company_id,container_number");
        }
        onSaved();
        toast.success("Saved");
      }}
    />
  );
}

// ---------------------------------------------------------------------------------------------
function AppointmentsTab() {
  const qc = useQueryClient();
  const { data: appts = [] } = useAppointments();
  const { data: terminals } = useTerminals();
  const { data: avail = [] } = useAvailability();
  const { data: restr = [] } = useRestrictions();
  const { data: drivers } = useDriversLite();
  const [edit, setEdit] = useState<Appointment | "new" | null>(null);
  const [resched, setResched] = useState<Appointment | null>(null);
  const tCode = (id: string) => terminals?.find((t) => t.id === id)?.code ?? "?";
  const tone = (s: string): Tone =>
    s === "CONFIRMED"
      ? "ok"
      : s === "COMPLETED"
        ? "info"
        : s === "CANCELLED" || s === "MISSED"
          ? "bad"
          : "warn";
  const refresh = () => invalidateOps(qc, "terminal_appointments");

  async function setStatus(a: Appointment, status: string) {
    try {
      await updateRow("terminal_appointments", a.id, { status });
      refresh();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  const form = (a: Appointment | null, rescheduleOf?: Appointment) => {
    const fields: FieldDef[] = [
      { name: "container_number", label: "Container #", required: true },
      {
        name: "terminal_id",
        label: "Terminal",
        type: "select",
        required: true,
        options: termOptions(terminals),
      },
      { name: "move_type", label: "Move", type: "select", required: true, options: MOVES },
      {
        name: "driver_id",
        label: "Driver",
        type: "select",
        options: (drivers ?? [])
          .filter((d) => d.active)
          .map((d) => ({ value: d.id, label: d.name })),
      },
      { name: "window_start", label: "Window start", type: "datetime-local", required: true },
      { name: "window_end", label: "Window end", type: "datetime-local", required: true },
      {
        name: "status",
        label: "Status",
        type: "select",
        options: ["REQUESTED", "CONFIRMED", "COMPLETED", "CANCELLED", "MISSED"].map((s) => ({
          value: s,
          label: s,
        })),
      },
      { name: "confirmation_number", label: "Confirmation #" },
      { name: "notes", label: "Notes", type: "textarea" },
    ];
    const base = rescheduleOf ?? a;
    return (
      <FormModal
        key={a?.id ?? rescheduleOf?.id ?? "new"}
        title={
          rescheduleOf ? "Reschedule appointment" : a ? "Edit appointment" : "Book appointment"
        }
        fields={fields}
        onClose={() => {
          setEdit(null);
          setResched(null);
        }}
        initial={{
          container_number: base?.container_number ?? "",
          terminal_id: base?.terminal_id ?? "",
          move_type: base?.move_type ?? "PICKUP_FULL",
          driver_id: base?.driver_id ?? "",
          window_start: rescheduleOf ? "" : toLocalInput(base?.window_start),
          window_end: rescheduleOf ? "" : toLocalInput(base?.window_end),
          status: rescheduleOf ? "REQUESTED" : (base?.status ?? "REQUESTED"),
          confirmation_number: rescheduleOf ? "" : (base?.confirmation_number ?? ""),
          notes: base?.notes ?? "",
        }}
        extra={(v) => {
          const cn = normalizeContainerNumber(String(v["container_number"] ?? ""));
          if (!cn || !v["terminal_id"] || !v["window_start"] || !v["window_end"] || !v["move_type"])
            return null;
          const issues = validateAppointment({
            terminalId: String(v["terminal_id"]),
            containerNumber: cn,
            move: v["move_type"] as MoveType,
            windowStart: fromLocalInput(String(v["window_start"]))!,
            windowEnd: fromLocalInput(String(v["window_end"]))!,
            now: new Date().toISOString(),
            availability: avail.find((x) => x.container_number === cn)
              ? { ...avail.find((x) => x.container_number === cn)!, container_number: cn }
              : null,
            restrictions: restr,
            existing: appts,
            ignoreAppointmentId: a?.id,
          });
          return issues.length ? (
            <div className="space-y-1">
              {issues.map((i, k) => (
                <div
                  key={k}
                  className={`text-xs ${i.level === "error" ? "text-danger" : "text-warning"}`}
                >
                  {i.level === "error" ? "✖" : "⚠"} {i.message}
                </div>
              ))}
            </div>
          ) : (
            <div className="text-xs text-success">✓ No conflicts found</div>
          );
        }}
        onSubmit={async (v) => {
          const cn = normalizeContainerNumber(String(v["container_number"]));
          const ws = fromLocalInput(String(v["window_start"]))!,
            we = fromLocalInput(String(v["window_end"]))!;
          const issues = validateAppointment({
            terminalId: String(v["terminal_id"]),
            containerNumber: cn,
            move: v["move_type"] as MoveType,
            windowStart: ws,
            windowEnd: we,
            now: new Date().toISOString(),
            availability: avail.find((x) => x.container_number === cn) ?? null,
            restrictions: restr,
            existing: appts,
            ignoreAppointmentId: a?.id,
          });
          const blocking = issues.find((i) => i.level === "error");
          if (blocking) throw new Error(blocking.message);
          const body = {
            container_number: cn,
            terminal_id: v["terminal_id"],
            move_type: v["move_type"],
            driver_id: txt(v["driver_id"]),
            window_start: ws,
            window_end: we,
            status: txt(v["status"]) ?? "REQUESTED",
            confirmation_number: txt(v["confirmation_number"]),
            notes: txt(v["notes"]),
          };
          if (rescheduleOf) {
            await insertRow("terminal_appointments", {
              ...body,
              rescheduled_from_id: rescheduleOf.id,
            });
            await updateRow("terminal_appointments", rescheduleOf.id, { status: "RESCHEDULED" });
          } else if (a) await updateRow("terminal_appointments", a.id, body);
          else await insertRow("terminal_appointments", body);
          refresh();
          toast.success("Appointment saved");
        }}
      />
    );
  };

  return (
    <Card
      title="Terminal appointments"
      actions={
        <button className={btnPrimary} onClick={() => setEdit("new")}>
          <Plus className="h-3.5 w-3.5" /> Book
        </button>
      }
    >
      {appts.length === 0 ? (
        <Empty>No appointments.</Empty>
      ) : (
        <Table head={["Window", "Container", "Terminal", "Move", "Driver", "Conf #", "Status", ""]}>
          {appts.map((a) => (
            <tr key={a.id}>
              <td className="py-2 pr-3 text-xs">
                {fmtDT(a.window_start)} →{" "}
                {new Date(a.window_end).toLocaleTimeString("en-US", {
                  timeZone: "America/New_York",
                  hour: "numeric",
                  minute: "2-digit",
                })}
              </td>
              <td className="py-2 pr-3 font-mono text-xs">{a.container_number}</td>
              <td className="py-2 pr-3">{tCode(a.terminal_id)}</td>
              <td className="py-2 pr-3 text-xs">
                {MOVES.find((m) => m.value === a.move_type)?.label}
              </td>
              <td className="py-2 pr-3 text-xs">
                {drivers?.find((d) => d.id === a.driver_id)?.name ?? "—"}
              </td>
              <td className="py-2 pr-3 text-xs">{a.confirmation_number ?? "—"}</td>
              <td className="py-2 pr-3">
                <Pill tone={tone(a.status)}>{a.status}</Pill>
              </td>
              <td className="py-2">
                <div className="flex gap-1 flex-wrap">
                  {["REQUESTED", "CONFIRMED"].includes(a.status) && (
                    <>
                      <button className={btnCls} onClick={() => setEdit(a)}>
                        Edit
                      </button>
                      <button className={btnCls} onClick={() => setResched(a)}>
                        Reschedule
                      </button>
                      {a.status === "REQUESTED" && (
                        <button className={btnCls} onClick={() => setStatus(a, "CONFIRMED")}>
                          Confirm
                        </button>
                      )}
                      <button className={btnCls} onClick={() => setStatus(a, "COMPLETED")}>
                        Done
                      </button>
                      <button className={btnCls} onClick={() => setStatus(a, "CANCELLED")}>
                        Cancel
                      </button>
                    </>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </Table>
      )}
      {edit && form(edit === "new" ? null : edit)}
      {resched && form(null, resched)}
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------
function GateTab() {
  const qc = useQueryClient();
  const { data: gates = [] } = useGateEvents();
  const { data: eirs = [] } = useEirs();
  const { data: terminals } = useTerminals();
  const [gateForm, setGateForm] = useState(false);
  const [eirForm, setEirForm] = useState(false);
  const tCode = (id: string | null) => terminals?.find((t) => t.id === id)?.code ?? "—";

  async function openDoc(path: string) {
    const { data, error } = await supabase.storage
      .from("load-documents")
      .createSignedUrl(path, 120);
    if (error || !data) return toast.error(error?.message ?? "Could not open document");
    window.open(data.signedUrl, "_blank", "noopener");
  }

  return (
    <div className="grid lg:grid-cols-2 gap-4">
      <Card
        title="Ingate / outgate events"
        actions={
          <button className={btnPrimary} onClick={() => setGateForm(true)}>
            <Plus className="h-3.5 w-3.5" /> Log event
          </button>
        }
      >
        {gates.length === 0 ? (
          <Empty>No gate events.</Empty>
        ) : (
          <Table head={["When", "Container", "Event", "Terminal", "Truck", "Chassis"]}>
            {gates.map((g) => (
              <tr key={g.id}>
                <td className="py-2 pr-3 text-xs">{fmtDT(g.occurred_at)}</td>
                <td className="py-2 pr-3 font-mono text-xs">{g.container_number}</td>
                <td className="py-2 pr-3">
                  <Pill tone={g.event_type === "OUTGATE" ? "info" : "ok"}>{g.event_type}</Pill>
                </td>
                <td className="py-2 pr-3">{tCode(g.terminal_id)}</td>
                <td className="py-2 pr-3 text-xs">{g.truck_plate ?? "—"}</td>
                <td className="py-2 text-xs">{g.chassis_number ?? "—"}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      <Card
        title="Equipment interchange receipts (EIR)"
        actions={
          <button className={btnPrimary} onClick={() => setEirForm(true)}>
            <Upload className="h-3.5 w-3.5" /> Capture EIR
          </button>
        }
      >
        {eirs.length === 0 ? (
          <Empty>No EIRs captured.</Empty>
        ) : (
          <Table head={["Issued", "Container", "Type", "EIR #", "Seal", "Condition", ""]}>
            {eirs.map((e) => (
              <tr key={e.id}>
                <td className="py-2 pr-3 text-xs">{fmtDT(e.issued_at)}</td>
                <td className="py-2 pr-3 font-mono text-xs">{e.container_number}</td>
                <td className="py-2 pr-3">{e.interchange_type}</td>
                <td className="py-2 pr-3 text-xs">{e.eir_number ?? "—"}</td>
                <td className="py-2 pr-3 text-xs">{e.seal_number ?? "—"}</td>
                <td className="py-2 pr-3">
                  <Pill tone={e.condition === "OK" ? "ok" : "bad"} title={e.damage_notes ?? ""}>
                    {e.condition}
                  </Pill>
                </td>
                <td className="py-2">
                  {e.document_path ? (
                    <button className={btnCls} onClick={() => void openDoc(e.document_path!)}>
                      View
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {gateForm && (
        <FormModal
          title="Log gate event"
          onClose={() => setGateForm(false)}
          fields={[
            { name: "container_number", label: "Container #", required: true },
            {
              name: "event_type",
              label: "Event",
              type: "select",
              required: true,
              options: [
                { value: "OUTGATE", label: "Outgate (pickup)" },
                { value: "INGATE", label: "Ingate (return)" },
              ],
            },
            { name: "occurred_at", label: "When", type: "datetime-local", required: true },
            {
              name: "terminal_id",
              label: "Terminal",
              type: "select",
              options: termOptions(terminals),
            },
            { name: "truck_plate", label: "Truck plate" },
            { name: "chassis_number", label: "Chassis #" },
          ]}
          initial={{ occurred_at: toLocalInput(new Date().toISOString()), event_type: "OUTGATE" }}
          onSubmit={async (v) => {
            await insertRow("terminal_gate_events", {
              container_number: normalizeContainerNumber(String(v["container_number"])),
              event_type: v["event_type"],
              occurred_at: fromLocalInput(String(v["occurred_at"])),
              terminal_id: txt(v["terminal_id"]),
              truck_plate: txt(v["truck_plate"]),
              chassis_number: txt(v["chassis_number"]),
              source: "manual",
            });
            await invalidateOps(qc, "terminal_gate_events");
            toast.success("Logged");
          }}
        />
      )}
      {eirForm && (
        <EirForm
          terminals={terminals}
          onClose={() => setEirForm(false)}
          onSaved={() => invalidateOps(qc, "eir_records")}
        />
      )}
    </div>
  );
}

function EirForm({
  terminals,
  onClose,
  onSaved,
}: {
  terminals?: Terminal[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  return (
    <FormModal
      title="Capture EIR"
      onClose={onClose}
      initial={{
        interchange_type: "OUT",
        condition: "OK",
        issued_at: toLocalInput(new Date().toISOString()),
      }}
      fields={[
        { name: "container_number", label: "Container #", required: true },
        {
          name: "interchange_type",
          label: "Interchange",
          type: "select",
          required: true,
          options: [
            { value: "OUT", label: "Out (pickup)" },
            { value: "IN", label: "In (return)" },
          ],
        },
        { name: "eir_number", label: "EIR #" },
        { name: "issued_at", label: "Issued", type: "datetime-local" },
        { name: "seal_number", label: "Seal #" },
        { name: "chassis_number", label: "Chassis #" },
        { name: "truck_plate", label: "Truck plate" },
        { name: "terminal_id", label: "Terminal", type: "select", options: termOptions(terminals) },
        {
          name: "condition",
          label: "Condition",
          type: "select",
          options: [
            { value: "OK", label: "OK" },
            { value: "DAMAGED", label: "Damaged" },
          ],
        },
        { name: "damage_notes", label: "Damage notes", type: "textarea" },
      ]}
      extra={() => (
        <label className="block text-xs space-y-1">
          <span className="text-muted-foreground">Photo / PDF of the EIR</span>
          <input
            type="file"
            accept="image/*,application/pdf"
            capture="environment"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            className="block text-xs"
          />
        </label>
      )}
      onSubmit={async (v) => {
        if (v["condition"] === "DAMAGED" && !txt(v["damage_notes"]))
          throw new Error("Describe the damage");
        let path: string | null = null;
        if (file) {
          if (file.size > 15 * 1024 * 1024) throw new Error("File is larger than 15 MB");
          const { data: companyId } = await (
            supabase as unknown as { rpc: (f: string) => Promise<{ data: string | null }> }
          ).rpc("current_company_id");
          if (!companyId) throw new Error("No company linked to your account");
          path = `${companyId}/eir/${crypto.randomUUID()}-${file.name.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
          const { error } = await supabase.storage
            .from("load-documents")
            .upload(path, file, { contentType: file.type });
          if (error) throw new Error(error.message);
        }
        await insertRow("eir_records", {
          container_number: normalizeContainerNumber(String(v["container_number"])),
          interchange_type: v["interchange_type"],
          eir_number: txt(v["eir_number"]),
          issued_at: fromLocalInput(String(v["issued_at"])) ?? new Date().toISOString(),
          seal_number: txt(v["seal_number"]),
          chassis_number: txt(v["chassis_number"]),
          truck_plate: txt(v["truck_plate"]),
          terminal_id: txt(v["terminal_id"]),
          condition: v["condition"],
          damage_notes: txt(v["damage_notes"]),
          document_path: path,
          source: "manual",
        });
        onSaved();
        toast.success("EIR captured");
      }}
    />
  );
}

// ---------------------------------------------------------------------------------------------
function RestrictionsTab() {
  const qc = useQueryClient();
  const { data = [] } = useRestrictions();
  const { data: terminals } = useTerminals();
  const [edit, setEdit] = useState<RestrictionRow | "new" | null>(null);
  const kinds = [
    "CLOSURE",
    "HOLIDAY",
    "WEATHER",
    "GATE_RESTRICTION",
    "EQUIPMENT_RESTRICTION",
    "OTHER",
  ].map((k) => ({ value: k, label: k.replace("_", " ") }));
  return (
    <Card
      title="Terminal closures & restrictions"
      actions={
        <button className={btnPrimary} onClick={() => setEdit("new")}>
          <Plus className="h-3.5 w-3.5" /> Add
        </button>
      }
    >
      {data.length === 0 ? (
        <Empty>No closures or restrictions on file.</Empty>
      ) : (
        <Table head={["Starts", "Ends", "Terminal", "Kind", "Title", "Affects", "Severity", ""]}>
          {data.map((r) => (
            <tr key={r.id}>
              <td className="py-2 pr-3 text-xs">{fmtDT(r.starts_at)}</td>
              <td className="py-2 pr-3 text-xs">{fmtDT(r.ends_at)}</td>
              <td className="py-2 pr-3">
                {terminals?.find((t) => t.id === r.terminal_id)?.code ?? "All"}
              </td>
              <td className="py-2 pr-3 text-xs">{r.kind}</td>
              <td className="py-2 pr-3">{r.title}</td>
              <td className="py-2 pr-3 text-xs">{r.affects.join(", ")}</td>
              <td className="py-2 pr-3">
                <Pill
                  tone={
                    r.severity === "BLOCKING" ? "bad" : r.severity === "WARNING" ? "warn" : "info"
                  }
                >
                  {r.severity}
                </Pill>
              </td>
              <td className="py-2 flex gap-1">
                <button className={btnCls} onClick={() => setEdit(r)}>
                  <Pencil className="h-3 w-3" />
                </button>
                <button
                  className={btnCls}
                  onClick={async () => {
                    await deleteRow("terminal_restrictions", r.id);
                    void invalidateOps(qc, "terminal_restrictions");
                  }}
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </td>
            </tr>
          ))}
        </Table>
      )}
      {edit && (
        <FormModal
          title="Closure / restriction"
          onClose={() => setEdit(null)}
          fields={[
            { name: "title", label: "Title", required: true },
            { name: "kind", label: "Kind", type: "select", required: true, options: kinds },
            {
              name: "terminal_id",
              label: "Terminal (blank = all)",
              type: "select",
              options: termOptions(terminals),
            },
            {
              name: "severity",
              label: "Severity",
              type: "select",
              options: ["INFO", "WARNING", "BLOCKING"].map((s) => ({ value: s, label: s })),
            },
            { name: "starts_at", label: "Starts", type: "datetime-local", required: true },
            { name: "ends_at", label: "Ends (blank = open)", type: "datetime-local" },
            { name: "affects_pickup", label: "Affects pickups", type: "checkbox" },
            { name: "affects_return", label: "Affects returns", type: "checkbox" },
            { name: "details", label: "Details", type: "textarea" },
          ]}
          initial={
            edit === "new"
              ? { severity: "WARNING", affects_pickup: true, affects_return: true }
              : {
                  title: edit.title,
                  kind: edit.kind,
                  terminal_id: edit.terminal_id ?? "",
                  severity: edit.severity,
                  starts_at: toLocalInput(edit.starts_at),
                  ends_at: toLocalInput(edit.ends_at),
                  affects_pickup: edit.affects.includes("PICKUP"),
                  affects_return: edit.affects.includes("RETURN"),
                  details: edit.details ?? "",
                }
          }
          onSubmit={async (v) => {
            const affects = [
              v["affects_pickup"] && "PICKUP",
              v["affects_return"] && "RETURN",
            ].filter(Boolean);
            if (!affects.length) throw new Error("Pick pickups, returns, or both");
            const s = fromLocalInput(String(v["starts_at"]))!,
              e = fromLocalInput(String(v["ends_at"]));
            if (e && e <= s) throw new Error("End must be after start");
            const body = {
              title: v["title"],
              kind: v["kind"],
              terminal_id: txt(v["terminal_id"]),
              severity: txt(v["severity"]) ?? "WARNING",
              starts_at: s,
              ends_at: e,
              affects,
              details: txt(v["details"]),
            };
            if (edit === "new") await insertRow("terminal_restrictions", body);
            else await updateRow("terminal_restrictions", edit.id, body);
            void invalidateOps(qc, "terminal_restrictions");
          }}
        />
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------
function ReturnsTab() {
  const qc = useQueryClient();
  const { data = [] } = useEmptyReturns();
  const { data: terminals } = useTerminals();
  const [edit, setEdit] = useState<EmptyReturn | "new" | null>(null);
  return (
    <Card
      title="Empty return locations & instructions"
      actions={
        <button className={btnPrimary} onClick={() => setEdit("new")}>
          <Plus className="h-3.5 w-3.5" /> Add
        </button>
      }
    >
      {data.length === 0 ? (
        <Empty>No return locations yet.</Empty>
      ) : (
        <div className="grid md:grid-cols-2 gap-3">
          {data.map((r) => (
            <div
              key={r.id}
              className={`rounded-md border border-border p-3 text-sm space-y-1 ${r.active ? "" : "opacity-60"}`}
            >
              <div className="flex justify-between">
                <b>{r.name}</b>
                <button className={btnCls} onClick={() => setEdit(r)}>
                  <Pencil className="h-3 w-3" />
                </button>
              </div>
              <div className="text-xs text-muted-foreground">
                {r.steamship_line ?? "Any line"} · {r.address ?? "no address"} ·{" "}
                {r.hours ?? "hours n/a"}
              </div>
              {r.requires_appointment && <Pill tone="warn">Appointment required</Pill>}
              <div className="text-xs whitespace-pre-wrap">
                {r.instructions ?? "No instructions."}
              </div>
            </div>
          ))}
        </div>
      )}
      {edit && (
        <FormModal
          title="Empty return location"
          onClose={() => setEdit(null)}
          fields={[
            { name: "name", label: "Name", required: true },
            { name: "steamship_line", label: "Steamship line" },
            {
              name: "terminal_id",
              label: "Terminal",
              type: "select",
              options: termOptions(terminals),
            },
            { name: "address", label: "Address" },
            { name: "hours", label: "Hours" },
            { name: "requires_appointment", label: "Appointment required", type: "checkbox" },
            { name: "active", label: "Active", type: "checkbox" },
            { name: "instructions", label: "Instructions", type: "textarea" },
          ]}
          initial={
            edit === "new"
              ? { active: true }
              : {
                  name: edit.name,
                  steamship_line: edit.steamship_line ?? "",
                  terminal_id: edit.terminal_id ?? "",
                  address: edit.address ?? "",
                  hours: edit.hours ?? "",
                  requires_appointment: edit.requires_appointment,
                  active: edit.active,
                  instructions: edit.instructions ?? "",
                }
          }
          onSubmit={async (v) => {
            const body = {
              name: v["name"],
              steamship_line: txt(v["steamship_line"]),
              terminal_id: txt(v["terminal_id"]),
              address: txt(v["address"]),
              hours: txt(v["hours"]),
              requires_appointment: !!v["requires_appointment"],
              active: !!v["active"],
              instructions: txt(v["instructions"]),
            };
            if (edit === "new") await insertRow("empty_return_locations", body);
            else await updateRow("empty_return_locations", edit.id, body);
            void invalidateOps(qc, "empty_return_locations");
          }}
        />
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------
function TariffsTab() {
  const qc = useQueryClient();
  const { data = [] } = useTariffs();
  const { data: terminals } = useTerminals();
  const [edit, setEdit] = useState<TariffRow | "new" | null>(null);
  const [calc, setCalc] = useState({ tariff: "", lfd: etToday(), end: etToday() });
  const picked = data.find((t) => t.id === calc.tariff);
  const result = picked
    ? accruedCharge({
        freeThrough: calc.lfd,
        endDay: calc.end,
        tiers: picked.tiers,
        basis: picked.day_basis,
      })
    : null;
  return (
    <div className="space-y-4">
      <Card
        title="Tariffs"
        actions={
          <button className={btnPrimary} onClick={() => setEdit("new")}>
            <Plus className="h-3.5 w-3.5" /> Add tariff
          </button>
        }
      >
        <p className="text-xs text-muted-foreground mb-3">
          Demurrage is charged by the terminal after the Last Free Day; per diem is charged by the
          steamship line while the container is out of the terminal past its free days. Tiers apply
          by chargeable-day number.
        </p>
        {data.length === 0 ? (
          <Empty>No tariffs. Alerts will show days but no dollar amounts until you add one.</Empty>
        ) : (
          <Table
            head={[
              "Type",
              "Applies to",
              "Free days",
              "Basis",
              "Tiers",
              "Bill customer",
              "Active",
              "",
            ]}
          >
            {data.map((t) => (
              <tr key={t.id}>
                <td className="py-2 pr-3">
                  <Pill tone={t.charge_type === "DEMURRAGE" ? "warn" : "info"}>
                    {t.charge_type.replace("_", " ")}
                  </Pill>
                </td>
                <td className="py-2 pr-3 text-xs">
                  {t.charge_type === "DEMURRAGE"
                    ? (terminals?.find((x) => x.id === t.terminal_id)?.code ?? "All terminals")
                    : (t.steamship_line ?? "Any line")}
                </td>
                <td className="py-2 pr-3">{t.free_days}</td>
                <td className="py-2 pr-3 text-xs">{t.day_basis}</td>
                <td className="py-2 pr-3 text-xs">
                  {t.tiers
                    .map((x) => `${x.from_day}${x.to_day ? `–${x.to_day}` : "+"}: ${money(x.rate)}`)
                    .join(" · ") || "—"}
                </td>
                <td className="py-2 pr-3">{t.bill_to_customer ? "Yes" : "No"}</td>
                <td className="py-2 pr-3">{t.active ? "Yes" : "No"}</td>
                <td className="py-2">
                  <button className={btnCls} onClick={() => setEdit(t)}>
                    <Pencil className="h-3 w-3" />
                  </button>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      <Card title="Charge calculator">
        <div className="grid sm:grid-cols-4 gap-3 text-xs items-end">
          <label className="space-y-1">
            <span className="text-muted-foreground">Tariff</span>
            <select
              className="w-full rounded-md border border-border bg-surface px-2 py-1.5"
              value={calc.tariff}
              onChange={(e) => setCalc({ ...calc, tariff: e.target.value })}
            >
              <option value="">—</option>
              {data.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.charge_type} ·{" "}
                  {t.steamship_line ??
                    terminals?.find((x) => x.id === t.terminal_id)?.code ??
                    "default"}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-muted-foreground">Free through (LFD)</span>
            <input
              type="date"
              className="w-full rounded-md border border-border bg-surface px-2 py-1.5"
              value={calc.lfd}
              onChange={(e) => setCalc({ ...calc, lfd: e.target.value })}
            />
          </label>
          <label className="space-y-1">
            <span className="text-muted-foreground">Pickup / return day</span>
            <input
              type="date"
              className="w-full rounded-md border border-border bg-surface px-2 py-1.5"
              value={calc.end}
              onChange={(e) => setCalc({ ...calc, end: e.target.value })}
            />
          </label>
          <div className="text-sm">
            {result ? (
              <b>
                {result.days} day(s) · {money(result.amount)}
              </b>
            ) : (
              "Pick a tariff"
            )}
          </div>
        </div>
      </Card>
      {edit && (
        <FormModal
          title="Tariff"
          onClose={() => setEdit(null)}
          fields={[
            {
              name: "charge_type",
              label: "Type",
              type: "select",
              required: true,
              options: [
                { value: "DEMURRAGE", label: "Demurrage (terminal)" },
                { value: "PER_DIEM", label: "Per diem (steamship line)" },
              ],
            },
            { name: "steamship_line", label: "Steamship line (per diem)" },
            {
              name: "terminal_id",
              label: "Terminal (demurrage)",
              type: "select",
              options: termOptions(terminals),
            },
            { name: "free_days", label: "Free days", type: "number" },
            {
              name: "day_basis",
              label: "Day basis",
              type: "select",
              options: [
                { value: "CALENDAR", label: "Calendar days" },
                { value: "WORKING", label: "Working days (Mon–Fri)" },
              ],
            },
            {
              name: "tiers",
              label: "Tiers",
              type: "textarea",
              hint: "One per line: from_day,to_day,rate  — e.g. 1,3,100 then 4,,200 (blank to_day = open ended)",
            },
            { name: "bill_to_customer", label: "Bill to customer", type: "checkbox" },
            { name: "active", label: "Active", type: "checkbox" },
          ]}
          initial={
            edit === "new"
              ? { day_basis: "CALENDAR", free_days: "4", bill_to_customer: true, active: true }
              : {
                  charge_type: edit.charge_type,
                  steamship_line: edit.steamship_line ?? "",
                  terminal_id: edit.terminal_id ?? "",
                  free_days: String(edit.free_days),
                  day_basis: edit.day_basis,
                  tiers: edit.tiers
                    .map((t) => `${t.from_day},${t.to_day ?? ""},${t.rate}`)
                    .join("\n"),
                  bill_to_customer: edit.bill_to_customer,
                  active: edit.active,
                }
          }
          onSubmit={async (v) => {
            const tiers: Tier[] = String(v["tiers"])
              .split("\n")
              .map((l) => l.trim())
              .filter(Boolean)
              .map((l) => {
                const [f, t, r] = l.split(",").map((x) => x.trim());
                const from = Number(f),
                  rate = Number(r);
                if (!Number.isFinite(from) || !Number.isFinite(rate) || from < 1 || rate < 0)
                  throw new Error(`Bad tier line: "${l}"`);
                return { from_day: from, to_day: t ? Number(t) : null, rate };
              });
            if (!tiers.length) throw new Error("Add at least one tier");
            const body = {
              charge_type: v["charge_type"],
              steamship_line: txt(v["steamship_line"]),
              terminal_id: txt(v["terminal_id"]),
              free_days: num(v["free_days"]) ?? 0,
              day_basis: txt(v["day_basis"]) ?? "CALENDAR",
              tiers,
              bill_to_customer: !!v["bill_to_customer"],
              active: !!v["active"],
            };
            if (edit === "new") await insertRow("demurrage_tariffs", body);
            else await updateRow("demurrage_tariffs", edit.id, body);
            void invalidateOps(qc, "demurrage_tariffs");
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
function SetupTab() {
  const qc = useQueryClient();
  const { data = [] } = useTerminals();
  const [edit, setEdit] = useState<Terminal | "new" | null>(null);
  return (
    <Card
      title="Terminals"
      actions={
        <button className={btnPrimary} onClick={() => setEdit("new")}>
          <Plus className="h-3.5 w-3.5" /> Add terminal
        </button>
      }
    >
      {data.length === 0 ? (
        <Empty>
          Add the terminals you pick up from and return to. Their <b>code</b> is how inbound feed
          records are matched.
        </Empty>
      ) : (
        <Table head={["Code", "Name", "Port", "Gate hours", "Appt required", "Active", ""]}>
          {data.map((t) => (
            <tr key={t.id}>
              <td className="py-2 pr-3 font-mono">{t.code}</td>
              <td className="py-2 pr-3">{t.name}</td>
              <td className="py-2 pr-3">{t.port ?? "—"}</td>
              <td className="py-2 pr-3 text-xs">{t.gate_hours ?? "—"}</td>
              <td className="py-2 pr-3">{t.appointment_required ? "Yes" : "No"}</td>
              <td className="py-2 pr-3">{t.active ? "Yes" : "No"}</td>
              <td className="py-2">
                <button className={btnCls} onClick={() => setEdit(t)}>
                  <Pencil className="h-3 w-3" />
                </button>
              </td>
            </tr>
          ))}
        </Table>
      )}
      {edit && (
        <FormModal
          title="Terminal"
          onClose={() => setEdit(null)}
          fields={[
            { name: "code", label: "Code", required: true, placeholder: "APM-NJ" },
            { name: "name", label: "Name", required: true },
            { name: "port", label: "Port" },
            { name: "gate_hours", label: "Gate hours" },
            { name: "latitude", label: "Latitude", type: "number", step: "any" },
            { name: "longitude", label: "Longitude", type: "number", step: "any" },
            { name: "appointment_required", label: "Appointment required", type: "checkbox" },
            { name: "active", label: "Active", type: "checkbox" },
          ]}
          initial={
            edit === "new"
              ? { appointment_required: true, active: true }
              : {
                  code: edit.code,
                  name: edit.name,
                  port: edit.port ?? "",
                  gate_hours: edit.gate_hours ?? "",
                  latitude: edit.latitude?.toString() ?? "",
                  longitude: edit.longitude?.toString() ?? "",
                  appointment_required: edit.appointment_required,
                  active: edit.active,
                }
          }
          onSubmit={async (v) => {
            const body = {
              code: String(v["code"]).trim().toUpperCase(),
              name: v["name"],
              port: txt(v["port"]),
              gate_hours: txt(v["gate_hours"]),
              latitude: num(v["latitude"]),
              longitude: num(v["longitude"]),
              appointment_required: !!v["appointment_required"],
              active: !!v["active"],
            };
            if (edit === "new") await insertRow("terminals", body);
            else await updateRow("terminals", edit.id, body);
            void invalidateOps(qc, "terminals");
          }}
        />
      )}
    </Card>
  );
}
