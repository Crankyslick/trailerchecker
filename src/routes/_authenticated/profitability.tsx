import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Calculator, Plus, Trash2, Wand2, X } from "lucide-react";
import { guard } from "@/lib/route-guard";
import {
  useLoadsFin,
  useCharges,
  useRateCards,
  useClientsLite,
  useVisits,
  insertRow,
  updateRow,
  deleteRow,
  invalidateOps,
  type LoadFin,
  type ChargeRow,
  type RateCardRow,
} from "@/hooks/use-operations";
import {
  computeFinancials,
  flagLoad,
  fuelSurcharge,
  suggestAccessorials,
  type Charge,
  type ChargeType,
  type LoadFlag,
  type RateCard,
  type SuggestedCharge,
} from "@/lib/load-financials";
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
  inputCls,
  money,
  num,
  txt,
  type Tone,
} from "@/components/ops-ui";

export const Route = createFileRoute("/_authenticated/profitability")({
  beforeLoad: guard({ roles: ["owner", "admin", "billing", "dispatcher"], product: "trailer" }),
  head: () => ({ meta: [{ title: "Load Profitability — Me Do Logistics" }] }),
  component: ProfitPage,
});

const FLAG: Record<LoadFlag, { label: string; tone: Tone }> = {
  LOSING_MONEY: { label: "Losing money", tone: "bad" },
  LOW_MARGIN: { label: "Low margin", tone: "warn" },
  UNBILLED: { label: "Unbilled accessorials", tone: "warn" },
  NO_RATE: { label: "No customer rate", tone: "mute" },
  NO_COST: { label: "No cost entered", tone: "mute" },
};
const TYPES: ChargeType[] = [
  "CHASSIS",
  "DETENTION",
  "DEMURRAGE",
  "PER_DIEM",
  "LAYOVER",
  "BOBTAIL",
  "STORAGE",
  "FUEL",
  "TOLL",
  "DRIVER_PAY",
  "OTHER",
];
const pct = (n: number | null) => (n === null ? "—" : `${n.toFixed(1)}%`);
const signTone = (n: number): string => (n < 0 ? "text-danger" : "");
type Tab = "loads" | "unbilled" | "rates";

function ProfitPage() {
  const { data: loads = [], error } = useLoadsFin();
  const { data: charges = [] } = useCharges();
  const { data: clients = [] } = useClientsLite();
  const [tab, setTab] = useState<Tab>("loads");
  const [flagFilter, setFlagFilter] = useState<"all" | LoadFlag>("all");
  const [openId, setOpenId] = useState<string | null>(null);
  const [minMargin, setMinMargin] = useState(8);

  const rows = useMemo(
    () =>
      loads.map((l) => {
        const cs = charges.filter((c) => c.load_id === l.id);
        const f = computeFinancials(l, cs as Charge[]);
        return { l, f, flags: flagLoad(l, f, minMargin) };
      }),
    [loads, charges, minMargin],
  );
  const sum = rows.reduce(
    (a, r) => ({
      rev: a.rev + r.f.totalRevenue,
      cost: a.cost + r.f.totalCost,
      net: a.net + r.f.netProfit,
      unb: a.unb + r.f.unbilledAmount,
    }),
    { rev: 0, cost: 0, net: 0, unb: 0 },
  );
  const losing = rows.filter((r) => r.flags.includes("LOSING_MONEY"));
  const unbilled = rows.filter((r) => r.f.unbilledCount > 0);
  const shown = rows.filter((r) => flagFilter === "all" || r.flags.includes(flagFilter));
  const open = rows.find((r) => r.l.id === openId);
  const clientName = (id: string | null) => clients.find((c) => c.id === id)?.name ?? "—";

  return (
    <div className="p-4 md:p-6 space-y-4">
      <div>
        <h1 className="text-lg font-semibold flex items-center gap-2">
          <Calculator className="h-5 w-5" /> Load profitability
        </h1>
        <p className="text-sm text-muted-foreground">
          Every load's revenue, cost and margin — with accessorials (detention, demurrage, per diem,
          layover, bobtail, storage, chassis) detected, priced and flagged when unbilled.
        </p>
      </div>
      {error && (
        <div className="text-sm text-danger">
          Could not load: {(error as Error).message}. Has migration 0006 been applied?
        </div>
      )}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <Stat label="Revenue" value={money(sum.rev)} />
        <Stat label="Cost" value={money(sum.cost)} />
        <Stat
          label="Net profit"
          value={money(sum.net)}
          tone={sum.net < 0 ? "bad" : "ok"}
          sub={sum.rev > 0 ? pct((sum.net / sum.rev) * 100) : undefined}
        />
        <Stat
          label="Loads losing money"
          value={losing.length}
          tone={losing.length ? "bad" : undefined}
        />
        <Stat
          label="Unbilled accessorials"
          value={money(sum.unb)}
          tone={sum.unb > 0 ? "warn" : undefined}
          sub={`${unbilled.length} load(s)`}
        />
      </div>
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { key: "loads", label: "All loads" },
          { key: "unbilled", label: "Unbilled", badge: unbilled.length },
          { key: "rates", label: "Accessorial rates" },
        ]}
      />

      {(tab === "loads" || tab === "unbilled") && (
        <Card
          title={tab === "loads" ? "Per-load profit & loss" : "Loads with unbilled accessorials"}
          actions={
            tab === "loads" ? (
              <>
                <label className="text-xs text-muted-foreground flex items-center gap-1">
                  Low-margin below{" "}
                  <input
                    className={inputCls + " !w-14"}
                    type="number"
                    min={0}
                    max={100}
                    value={minMargin}
                    onChange={(e) => setMinMargin(Number(e.target.value) || 0)}
                  />
                  %
                </label>
                <select
                  className={inputCls + " !w-auto"}
                  value={flagFilter}
                  onChange={(e) => setFlagFilter(e.target.value as typeof flagFilter)}
                >
                  <option value="all">All loads</option>
                  {(Object.keys(FLAG) as LoadFlag[]).map((k) => (
                    <option key={k} value={k}>
                      {FLAG[k].label}
                    </option>
                  ))}
                </select>
              </>
            ) : undefined
          }
        >
          {(tab === "loads" ? shown : unbilled).length === 0 ? (
            <Empty>{tab === "loads" ? "No loads match." : "No unbilled accessorials. 🎉"}</Empty>
          ) : (
            <Table
              head={[
                "Load",
                "Customer",
                "Rate",
                "FSC",
                "Carrier cost",
                "Gross margin",
                "Accessorials +/−",
                "Net profit",
                "Net %",
                "Flags",
                "",
              ]}
            >
              {(tab === "loads" ? shown : unbilled).map(({ l, f, flags }) => (
                <tr
                  key={l.id}
                  className="cursor-pointer hover:bg-surface-2/50"
                  onClick={() => setOpenId(l.id)}
                >
                  <td className="py-2 pr-3 text-xs">
                    {l.str_name ?? l.origin_name ?? l.id.slice(0, 8)}
                    <div className="text-muted-foreground">
                      {l.str_number ?? ""} {l.status}
                    </div>
                  </td>
                  <td className="py-2 pr-3 text-xs">{clientName(l.client_id)}</td>
                  <td className="py-2 pr-3 tabular-nums">{money(f.customerRate)}</td>
                  <td className="py-2 pr-3 tabular-nums">{money(f.fuelSurcharge)}</td>
                  <td className="py-2 pr-3 tabular-nums">{money(f.carrierCost)}</td>
                  <td className={`py-2 pr-3 tabular-nums ${signTone(f.grossMargin)}`}>
                    {money(f.grossMargin)}
                    <div className="text-[10px] text-muted-foreground">{pct(f.grossMarginPct)}</div>
                  </td>
                  <td className="py-2 pr-3 tabular-nums text-xs">
                    +{money(f.accessorialRevenue)} / −{money(f.accessorialCost)}
                  </td>
                  <td className={`py-2 pr-3 tabular-nums font-medium ${signTone(f.netProfit)}`}>
                    {money(f.netProfit)}
                  </td>
                  <td className={`py-2 pr-3 tabular-nums ${signTone(f.netProfit)}`}>
                    {pct(f.netMarginPct)}
                  </td>
                  <td className="py-2 pr-3">
                    <div className="flex gap-1 flex-wrap">
                      {flags.map((fl) => (
                        <Pill key={fl} tone={FLAG[fl].tone}>
                          {FLAG[fl].label}
                          {fl === "UNBILLED" ? ` ${money(f.unbilledAmount)}` : ""}
                        </Pill>
                      ))}
                    </div>
                  </td>
                  <td className="py-2">
                    <button className={btnCls}>Open</button>
                  </td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      )}
      {tab === "rates" && <RatesPanel />}
      {open && <LoadDrawer key={open.l.id} load={open.l} onClose={() => setOpenId(null)} />}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
function LoadDrawer({ load, onClose }: { load: LoadFin; onClose: () => void }) {
  const qc = useQueryClient();
  const { data: allCharges = [] } = useCharges();
  const { data: cards = [] } = useRateCards();
  const { data: visits = [] } = useVisits();
  const charges = allCharges.filter((c) => c.load_id === load.id);
  const f = computeFinancials(load, charges as Charge[]);
  const [rate, setRate] = useState(String(load.customer_rate ?? ""));
  const [carrier, setCarrier] = useState(String(load.carrier_pay ?? ""));
  const [fscPct, setFscPct] = useState("");
  const [sugg, setSugg] = useState<SuggestedCharge[] | null>(null);
  const [adding, setAdding] = useState<ChargeRow | "new" | null>(null);
  const [facts, setFacts] = useState({
    layover: "",
    bobtail: "",
    storage: "",
    chassis: "",
    demCost: "",
    demDays: "",
    pdCost: "",
    pdDays: "",
  });
  const refresh = () =>
    Promise.all([invalidateOps(qc, "load_charges"), invalidateOps(qc, "trailer_loads")]);

  async function saveMoney() {
    const body = { customer_rate: num(rate), carrier_pay: num(carrier) };
    const fsc = num(fscPct);
    try {
      await updateRow("trailer_loads", load.id, {
        ...body,
        ...(fsc !== null && body.customer_rate !== null
          ? { fuel_surcharge_amount: fuelSurcharge(body.customer_rate, fsc) }
          : {}),
      });
      await refresh();
      toast.success("Saved");
    } catch (e) {
      toast.error((e as Error).message);
    }
  }
  function detect() {
    const dv = visits
      .filter((v) => v.load_id === load.id && v.departed_at)
      .map((v) => ({
        key: v.id,
        label: "On-site dwell",
        arrived_at: v.arrived_at,
        departed_at: v.departed_at!,
      }));
    const n = (s: string) => Number(s) || 0;
    const s = suggestAccessorials(
      {
        clientId: load.client_id,
        detentionVisits: dv,
        layoverNights: n(facts.layover),
        bobtailMoves: n(facts.bobtail),
        storageDays: n(facts.storage),
        chassisDays: n(facts.chassis),
        demurrage:
          n(facts.demCost) > 0
            ? { days: n(facts.demDays), amount: n(facts.demCost), billToCustomer: true }
            : null,
        perDiem:
          n(facts.pdCost) > 0
            ? { days: n(facts.pdDays), amount: n(facts.pdCost), billToCustomer: true }
            : null,
      },
      charges as Charge[],
      cards as RateCard[],
    );
    setSugg(s);
    if (s.length === 0)
      toast.info(
        cards.length === 0 && dv.length === 0
          ? "Nothing to price yet — add accessorial rates, or enter facts below."
          : "No missing accessorials found.",
      );
  }
  async function accept(list: SuggestedCharge[]) {
    try {
      for (const s of list)
        await insertRow("load_charges", {
          load_id: load.id,
          charge_type: s.charge_type,
          description: s.description,
          quantity: s.quantity,
          unit: s.unit,
          cost_amount: s.cost_amount,
          bill_amount: s.bill_amount,
          source: "auto",
          auto_key: s.auto_key,
          billed: false,
        });
      setSugg(null);
      await refresh();
      toast.success(`${list.length} charge(s) added`);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  const line = (label: string, v: number, bold = false, neg = false) => (
    <div
      className={`flex justify-between ${bold ? "font-semibold border-t border-border pt-1 mt-1" : ""}`}
    >
      <span>{label}</span>
      <span className={`tabular-nums ${neg || v < 0 ? "text-danger" : ""}`}>{money(v)}</span>
    </div>
  );
  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 flex justify-end"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="w-full max-w-2xl h-full overflow-y-auto bg-background border-l border-border p-4 space-y-4">
        <div className="flex items-start justify-between">
          <div>
            <h2 className="font-semibold">{load.str_name ?? load.origin_name ?? "Load"}</h2>
            <div className="text-xs text-muted-foreground">
              {load.str_number} · {load.status}
            </div>
          </div>
          <button onClick={onClose} aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>

        <Card title="Profit & loss">
          <div className="text-sm space-y-0.5">
            {line("Customer rate", f.customerRate)}
            {line("Fuel surcharge", f.fuelSurcharge)}
            {line("Carrier cost", -f.carrierCost, false, true)}
            {line("Gross margin", f.grossMargin, true)}
            {line("Accessorial revenue", f.accessorialRevenue)}
            {line("Accessorial / direct cost", -f.accessorialCost, false, true)}
            {line("Net profit", f.netProfit, true)}
            <div className="text-xs text-muted-foreground pt-1">
              Gross {pct(f.grossMarginPct)} · Net {pct(f.netMarginPct)}
              {f.unbilledCount ? ` · ${money(f.unbilledAmount)} not yet billed` : ""}
            </div>
          </div>
        </Card>

        <Card title="Rate & cost">
          <div className="grid grid-cols-3 gap-2 text-xs items-end">
            <label className="space-y-1">
              <span className="text-muted-foreground">Customer rate</span>
              <input
                className={inputCls}
                type="number"
                step="0.01"
                value={rate}
                onChange={(e) => setRate(e.target.value)}
              />
            </label>
            <label className="space-y-1">
              <span className="text-muted-foreground">Carrier cost</span>
              <input
                className={inputCls}
                type="number"
                step="0.01"
                value={carrier}
                onChange={(e) => setCarrier(e.target.value)}
              />
            </label>
            <label className="space-y-1">
              <span className="text-muted-foreground">Fuel surcharge %</span>
              <input
                className={inputCls}
                type="number"
                step="0.1"
                placeholder="auto-calc"
                value={fscPct}
                onChange={(e) => setFscPct(e.target.value)}
              />
            </label>
          </div>
          <div className="pt-2">
            <button className={btnPrimary} onClick={() => void saveMoney()}>
              Save
            </button>
          </div>
        </Card>

        <Card
          title="Charges on this load"
          actions={
            <>
              <button className={btnCls} onClick={detect}>
                <Wand2 className="h-3.5 w-3.5" /> Detect missing
              </button>
              <button className={btnPrimary} onClick={() => setAdding("new")}>
                <Plus className="h-3.5 w-3.5" /> Add
              </button>
            </>
          }
        >
          <details className="mb-3 text-xs">
            <summary className="cursor-pointer text-muted-foreground">
              Facts used for detection (detention comes from geofence dwell automatically)
            </summary>
            <div className="grid grid-cols-4 gap-2 pt-2">
              {(
                [
                  ["layover", "Layover nights"],
                  ["bobtail", "Bobtail moves"],
                  ["storage", "Storage days"],
                  ["chassis", "Chassis days"],
                  ["demCost", "Demurrage $"],
                  ["demDays", "Demurrage days"],
                  ["pdCost", "Per diem $"],
                  ["pdDays", "Per diem days"],
                ] as const
              ).map(([k, label]) => (
                <label key={k} className="space-y-1">
                  <span className="text-muted-foreground">{label}</span>
                  <input
                    className={inputCls}
                    type="number"
                    min={0}
                    value={facts[k]}
                    onChange={(e) => setFacts({ ...facts, [k]: e.target.value })}
                  />
                </label>
              ))}
            </div>
          </details>
          {sugg && sugg.length > 0 && (
            <div className="rounded-md border border-warning/40 bg-warning/10 p-3 mb-3 space-y-2 text-sm">
              <div className="font-medium text-warning">Not on this load yet</div>
              {sugg.map((s) => (
                <div key={s.auto_key} className="flex justify-between gap-2">
                  <span>
                    {s.description}{" "}
                    <span className="text-xs text-muted-foreground">— {s.reason}</span>
                  </span>
                  <span className="tabular-nums whitespace-nowrap">
                    bill {money(s.bill_amount)} · cost {money(s.cost_amount)}
                  </span>
                </div>
              ))}
              <div className="flex gap-2">
                <button className={btnPrimary} onClick={() => void accept(sugg)}>
                  Add all
                </button>
                <button className={btnCls} onClick={() => setSugg(null)}>
                  Dismiss
                </button>
              </div>
            </div>
          )}
          {charges.length === 0 ? (
            <Empty>No charges yet.</Empty>
          ) : (
            <Table head={["Type", "Description", "Cost", "Bill", "Billed", ""]}>
              {charges.map((c) => (
                <tr key={c.id}>
                  <td className="py-1.5 pr-3 text-xs">
                    {c.charge_type.replace("_", " ")}
                    {c.source === "auto" && (
                      <span className="ml-1 text-[10px] text-primary">auto</span>
                    )}
                  </td>
                  <td className="py-1.5 pr-3 text-xs">{c.description ?? "—"}</td>
                  <td className="py-1.5 pr-3 tabular-nums">{money(c.cost_amount)}</td>
                  <td className="py-1.5 pr-3 tabular-nums">{money(c.bill_amount)}</td>
                  <td className="py-1.5 pr-3">
                    {c.bill_amount > 0 ? (
                      <input
                        type="checkbox"
                        checked={c.billed}
                        onChange={async (e) => {
                          await updateRow("load_charges", c.id, { billed: e.target.checked });
                          void refresh();
                        }}
                        aria-label="Billed"
                      />
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="py-1.5 flex gap-1">
                    <button className={btnCls} onClick={() => setAdding(c)}>
                      Edit
                    </button>
                    <button
                      className={btnCls}
                      onClick={async () => {
                        await deleteRow("load_charges", c.id);
                        void refresh();
                      }}
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
        {adding && (
          <FormModal
            title="Charge"
            onClose={() => setAdding(null)}
            fields={[
              {
                name: "charge_type",
                label: "Type",
                type: "select",
                required: true,
                options: TYPES.map((t) => ({ value: t, label: t.replace("_", " ") })),
              },
              { name: "description", label: "Description" },
              { name: "cost_amount", label: "Our cost ($)", type: "number", step: "0.01" },
              { name: "bill_amount", label: "Bill customer ($)", type: "number", step: "0.01" },
              { name: "billed", label: "Already billed", type: "checkbox" },
              { name: "notes", label: "Notes", type: "textarea" },
            ]}
            initial={
              adding === "new"
                ? { cost_amount: "0", bill_amount: "0" }
                : {
                    charge_type: adding.charge_type,
                    description: adding.description ?? "",
                    cost_amount: String(adding.cost_amount),
                    bill_amount: String(adding.bill_amount),
                    billed: adding.billed,
                    notes: adding.notes ?? "",
                  }
            }
            onSubmit={async (v) => {
              const cost = num(v["cost_amount"]) ?? 0,
                bill = num(v["bill_amount"]) ?? 0;
              if (cost < 0 || bill < 0) throw new Error("Amounts can't be negative");
              const body = {
                charge_type: v["charge_type"],
                description: txt(v["description"]),
                cost_amount: cost,
                bill_amount: bill,
                billed: !!v["billed"],
                notes: txt(v["notes"]),
              };
              if (adding === "new")
                await insertRow("load_charges", { ...body, load_id: load.id, source: "manual" });
              else await updateRow("load_charges", adding.id, body);
              await refresh();
            }}
          />
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
function RatesPanel() {
  const qc = useQueryClient();
  const { data = [] } = useRateCards();
  const { data: clients = [] } = useClientsLite();
  const [edit, setEdit] = useState<RateCardRow | "new" | null>(null);
  return (
    <Card
      title="Accessorial rate cards"
      actions={
        <button className={btnPrimary} onClick={() => setEdit("new")}>
          <Plus className="h-3.5 w-3.5" /> Add rate
        </button>
      }
    >
      <p className="text-xs text-muted-foreground mb-3">
        What you bill the customer and what it costs you, per charge type. A customer-specific card
        overrides the default. Detention is billed after the free minutes, rounded up to 15 minutes.
      </p>
      {data.length === 0 ? (
        <Empty>
          No rate cards — automatic detention, layover, bobtail, storage and chassis pricing needs
          these.
        </Empty>
      ) : (
        <Table
          head={[
            "Customer",
            "Charge",
            "Unit",
            "Free (min)",
            "Bill rate",
            "Our cost",
            "Min",
            "Max",
            "",
          ]}
        >
          {data.map((r) => (
            <tr key={r.id}>
              <td className="py-2 pr-3 text-xs">
                {clients.find((c) => c.id === r.client_id)?.name ?? "Default"}
              </td>
              <td className="py-2 pr-3">{r.charge_type}</td>
              <td className="py-2 pr-3 text-xs">{r.unit}</td>
              <td className="py-2 pr-3">{r.free_minutes}</td>
              <td className="py-2 pr-3 tabular-nums">{money(r.bill_rate)}</td>
              <td className="py-2 pr-3 tabular-nums">{money(r.cost_rate)}</td>
              <td className="py-2 pr-3 tabular-nums">{money(r.min_charge)}</td>
              <td className="py-2 pr-3 tabular-nums">
                {r.max_charge === null ? "—" : money(r.max_charge)}
              </td>
              <td className="py-2 flex gap-1">
                <button className={btnCls} onClick={() => setEdit(r)}>
                  Edit
                </button>
                <button
                  className={btnCls}
                  onClick={async () => {
                    await deleteRow("accessorial_rate_cards", r.id);
                    void invalidateOps(qc, "accessorial_rate_cards");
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
          title="Rate card"
          onClose={() => setEdit(null)}
          fields={[
            {
              name: "client_id",
              label: "Customer (blank = default)",
              type: "select",
              options: clients.map((c) => ({ value: c.id, label: c.name })),
            },
            {
              name: "charge_type",
              label: "Charge",
              type: "select",
              required: true,
              options: ["CHASSIS", "DETENTION", "LAYOVER", "BOBTAIL", "STORAGE"].map((t) => ({
                value: t,
                label: t,
              })),
            },
            {
              name: "unit",
              label: "Unit",
              type: "select",
              required: true,
              options: [
                { value: "HOUR", label: "per hour" },
                { value: "DAY", label: "per day" },
                { value: "FLAT", label: "flat" },
              ],
            },
            {
              name: "free_minutes",
              label: "Free minutes",
              type: "number",
              hint: "Storage: free days × 1440",
            },
            { name: "bill_rate", label: "Bill rate ($)", type: "number", step: "0.01" },
            { name: "cost_rate", label: "Our cost ($)", type: "number", step: "0.01" },
            { name: "min_charge", label: "Minimum ($)", type: "number", step: "0.01" },
            { name: "max_charge", label: "Maximum ($)", type: "number", step: "0.01" },
          ]}
          initial={
            edit === "new"
              ? { free_minutes: "120", min_charge: "0" }
              : {
                  client_id: edit.client_id ?? "",
                  charge_type: edit.charge_type,
                  unit: edit.unit,
                  free_minutes: String(edit.free_minutes),
                  bill_rate: String(edit.bill_rate),
                  cost_rate: String(edit.cost_rate),
                  min_charge: String(edit.min_charge),
                  max_charge: edit.max_charge?.toString() ?? "",
                }
          }
          onSubmit={async (v) => {
            const body = {
              client_id: txt(v["client_id"]),
              charge_type: v["charge_type"],
              unit: v["unit"],
              free_minutes: num(v["free_minutes"]) ?? 0,
              bill_rate: num(v["bill_rate"]) ?? 0,
              cost_rate: num(v["cost_rate"]) ?? 0,
              min_charge: num(v["min_charge"]) ?? 0,
              max_charge: num(v["max_charge"]),
              active: true,
            };
            if (body.max_charge !== null && body.max_charge < body.min_charge)
              throw new Error("Maximum is below the minimum");
            if (edit === "new") await insertRow("accessorial_rate_cards", body);
            else await updateRow("accessorial_rate_cards", edit.id, body);
            void invalidateOps(qc, "accessorial_rate_cards");
          }}
        />
      )}
    </Card>
  );
}
