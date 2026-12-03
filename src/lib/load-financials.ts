/**
 * Per-load financial picture. Pure functions.
 *
 * Definitions (shown on screen too):
 *   Linehaul revenue  = customer rate + fuel surcharge
 *   Gross margin      = linehaul revenue − carrier cost
 *   Total revenue     = linehaul revenue + billable accessorials
 *   Total cost        = carrier cost + every cost row (chassis, detention paid, demurrage, per diem, layover, bobtail, storage, fuel, tolls, driver pay …)
 *   Net profit        = total revenue − total cost
 * Money is rounded to cents at each step so rows always add up to the totals shown.
 */
export type ChargeType =
  | "CHASSIS"
  | "DETENTION"
  | "DEMURRAGE"
  | "PER_DIEM"
  | "LAYOVER"
  | "BOBTAIL"
  | "STORAGE"
  | "FUEL"
  | "TOLL"
  | "DRIVER_PAY"
  | "OTHER";

export type Charge = {
  id?: string;
  charge_type: ChargeType;
  cost_amount: number;
  bill_amount: number;
  billed: boolean;
  auto_key?: string | null;
  description?: string | null;
};
export type LoadMoney = {
  customer_rate: number | null;
  fuel_surcharge_amount: number | null;
  carrier_pay: number | null;
};

export const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function fuelSurcharge(linehaul: number, pct: number): number {
  return r2(linehaul * (pct / 100));
}

export type Financials = {
  customerRate: number;
  fuelSurcharge: number;
  linehaulRevenue: number;
  carrierCost: number;
  grossMargin: number;
  grossMarginPct: number | null;
  accessorialRevenue: number;
  accessorialCost: number;
  totalRevenue: number;
  totalCost: number;
  netProfit: number;
  netMarginPct: number | null;
  unbilledAmount: number;
  unbilledCount: number;
  byType: Partial<Record<ChargeType, { cost: number; bill: number }>>;
};

export function computeFinancials(load: LoadMoney, charges: Charge[]): Financials {
  const customerRate = r2(load.customer_rate ?? 0);
  const fsc = r2(load.fuel_surcharge_amount ?? 0);
  const carrierCost = r2(load.carrier_pay ?? 0);
  const linehaulRevenue = r2(customerRate + fsc);
  const grossMargin = r2(linehaulRevenue - carrierCost);
  let accRev = 0,
    accCost = 0,
    unbilled = 0,
    unbilledCount = 0;
  const byType: Financials["byType"] = {};
  for (const c of charges) {
    accRev = r2(accRev + c.bill_amount);
    accCost = r2(accCost + c.cost_amount);
    if (!c.billed && c.bill_amount > 0) {
      unbilled = r2(unbilled + c.bill_amount);
      unbilledCount++;
    }
    const t = (byType[c.charge_type] ??= { cost: 0, bill: 0 });
    t.cost = r2(t.cost + c.cost_amount);
    t.bill = r2(t.bill + c.bill_amount);
  }
  const totalRevenue = r2(linehaulRevenue + accRev);
  const totalCost = r2(carrierCost + accCost);
  const netProfit = r2(totalRevenue - totalCost);
  const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);
  return {
    customerRate,
    fuelSurcharge: fsc,
    linehaulRevenue,
    carrierCost,
    grossMargin,
    grossMarginPct: pct(grossMargin, linehaulRevenue),
    accessorialRevenue: accRev,
    accessorialCost: accCost,
    totalRevenue,
    totalCost,
    netProfit,
    netMarginPct: pct(netProfit, totalRevenue),
    unbilledAmount: unbilled,
    unbilledCount,
    byType,
  };
}

export type LoadFlag = "LOSING_MONEY" | "LOW_MARGIN" | "UNBILLED" | "NO_RATE" | "NO_COST";

export function flagLoad(load: LoadMoney, f: Financials, minNetMarginPct = 8): LoadFlag[] {
  const flags: LoadFlag[] = [];
  if (!load.customer_rate) flags.push("NO_RATE");
  if (load.carrier_pay === null && f.accessorialCost === 0) flags.push("NO_COST");
  if (load.customer_rate) {
    if (f.netProfit < 0) flags.push("LOSING_MONEY");
    else if (f.netMarginPct !== null && f.netMarginPct < minNetMarginPct) flags.push("LOW_MARGIN");
  }
  if (f.unbilledCount > 0) flags.push("UNBILLED");
  return flags;
}

// ---------------------------------------------------------------------------
// Rate cards and automatic calculation
// ---------------------------------------------------------------------------
export type RateCard = {
  charge_type: "CHASSIS" | "DETENTION" | "LAYOVER" | "BOBTAIL" | "STORAGE";
  unit: "HOUR" | "DAY" | "FLAT";
  free_minutes: number;
  bill_rate: number;
  cost_rate: number;
  min_charge: number;
  max_charge: number | null;
  client_id?: string | null;
};

/** Customer-specific card wins over the default (client_id null). */
export function pickCard(
  cards: RateCard[],
  type: RateCard["charge_type"],
  clientId: string | null,
): RateCard | null {
  return (
    cards.find((c) => c.charge_type === type && clientId && c.client_id === clientId) ??
    cards.find((c) => c.charge_type === type && !c.client_id) ??
    null
  );
}

function clamp(card: RateCard, amount: number): number {
  let a = Math.max(amount, amount > 0 ? card.min_charge : 0);
  if (card.max_charge !== null) a = Math.min(a, card.max_charge);
  return r2(a);
}

/** Billable detention minutes after free time, rounded UP to the next 15 minutes. */
export function detentionMinutes(
  arrivedAt: string,
  departedAt: string,
  freeMinutes: number,
): number {
  const dwell = (new Date(departedAt).getTime() - new Date(arrivedAt).getTime()) / 60_000;
  const over = dwell - freeMinutes;
  return over <= 0 ? 0 : Math.ceil(over / 15) * 15;
}

export function detentionCharge(
  arrivedAt: string,
  departedAt: string,
  card: RateCard,
): { minutes: number; cost: number; bill: number } {
  const minutes = detentionMinutes(arrivedAt, departedAt, card.free_minutes);
  if (minutes === 0) return { minutes: 0, cost: 0, bill: 0 };
  const hours = minutes / 60;
  return {
    minutes,
    cost: clamp({ ...card, min_charge: 0 }, hours * card.cost_rate),
    bill: clamp(card, hours * card.bill_rate),
  };
}

export type AccessorialFacts = {
  clientId: string | null;
  detentionVisits?: { key: string; label: string; arrived_at: string; departed_at: string }[];
  layoverNights?: number;
  bobtailMoves?: number;
  storageDays?: number; // total days stored
  chassisDays?: number;
  demurrage?: { days: number; amount: number; billToCustomer: boolean } | null;
  perDiem?: { days: number; amount: number; billToCustomer: boolean } | null;
};

export type SuggestedCharge = {
  charge_type: ChargeType;
  description: string;
  quantity: number | null;
  unit: string | null;
  cost_amount: number;
  bill_amount: number;
  auto_key: string;
  reason: string;
};

/**
 * Work out every accessorial the facts justify and return the ones NOT already on
 * the load (matched by auto_key, or by type when a manual row of that type exists).
 * These are the "unbilled accessorials" the platform surfaces.
 */
export function suggestAccessorials(
  facts: AccessorialFacts,
  existing: Charge[],
  cards: RateCard[],
): SuggestedCharge[] {
  const have = new Set(existing.map((c) => c.auto_key).filter(Boolean) as string[]);
  const haveManual = (t: ChargeType) => existing.some((c) => c.charge_type === t && !c.auto_key);
  const out: SuggestedCharge[] = [];
  const add = (s: SuggestedCharge) => {
    if (!have.has(s.auto_key) && !haveManual(s.charge_type)) out.push(s);
  };

  const det = pickCard(cards, "DETENTION", facts.clientId);
  if (det)
    for (const v of facts.detentionVisits ?? []) {
      const d = detentionCharge(v.arrived_at, v.departed_at, det);
      if (d.minutes > 0)
        add({
          charge_type: "DETENTION",
          description: `Detention — ${v.label}`,
          quantity: r2(d.minutes / 60),
          unit: "HOUR",
          cost_amount: d.cost,
          bill_amount: d.bill,
          auto_key: `DET:${v.key}`,
          reason: `${d.minutes} billable min after ${det.free_minutes} min free`,
        });
    }
  const lay = pickCard(cards, "LAYOVER", facts.clientId);
  if (lay && (facts.layoverNights ?? 0) > 0) {
    const n = facts.layoverNights!;
    add({
      charge_type: "LAYOVER",
      description: `Layover × ${n}`,
      quantity: n,
      unit: "FLAT",
      cost_amount: clamp({ ...lay, min_charge: 0 }, n * lay.cost_rate),
      bill_amount: clamp(lay, n * lay.bill_rate),
      auto_key: `LAY:${n}`,
      reason: `${n} overnight(s)`,
    });
  }
  const bob = pickCard(cards, "BOBTAIL", facts.clientId);
  if (bob && (facts.bobtailMoves ?? 0) > 0) {
    const n = facts.bobtailMoves!;
    add({
      charge_type: "BOBTAIL",
      description: `Bobtail × ${n}`,
      quantity: n,
      unit: "FLAT",
      cost_amount: r2(n * bob.cost_rate),
      bill_amount: clamp(bob, n * bob.bill_rate),
      auto_key: `BOB:${n}`,
      reason: `${n} bobtail move(s)`,
    });
  }
  const sto = pickCard(cards, "STORAGE", facts.clientId);
  if (sto && (facts.storageDays ?? 0) > 0) {
    const billable = Math.max(0, facts.storageDays! - Math.floor(sto.free_minutes / 1440));
    if (billable > 0)
      add({
        charge_type: "STORAGE",
        description: `Storage × ${billable} day(s)`,
        quantity: billable,
        unit: "DAY",
        cost_amount: r2(billable * sto.cost_rate),
        bill_amount: clamp(sto, billable * sto.bill_rate),
        auto_key: `STO:${billable}`,
        reason: `${facts.storageDays} day(s) stored`,
      });
  }
  const cha = pickCard(cards, "CHASSIS", facts.clientId);
  if (cha && (facts.chassisDays ?? 0) > 0) {
    const n = facts.chassisDays!;
    add({
      charge_type: "CHASSIS",
      description: `Chassis rental × ${n} day(s)`,
      quantity: n,
      unit: "DAY",
      cost_amount: r2(n * cha.cost_rate),
      bill_amount: clamp(cha, n * cha.bill_rate),
      auto_key: `CHA:${n}`,
      reason: `${n} day(s) on chassis`,
    });
  }
  if (facts.demurrage && facts.demurrage.amount > 0)
    add({
      charge_type: "DEMURRAGE",
      description: `Demurrage — ${facts.demurrage.days} day(s)`,
      quantity: facts.demurrage.days,
      unit: "DAY",
      cost_amount: r2(facts.demurrage.amount),
      bill_amount: facts.demurrage.billToCustomer ? r2(facts.demurrage.amount) : 0,
      auto_key: `DEM:${facts.demurrage.days}`,
      reason: "Past last free day",
    });
  if (facts.perDiem && facts.perDiem.amount > 0)
    add({
      charge_type: "PER_DIEM",
      description: `Per diem — ${facts.perDiem.days} day(s)`,
      quantity: facts.perDiem.days,
      unit: "DAY",
      cost_amount: r2(facts.perDiem.amount),
      bill_amount: facts.perDiem.billToCustomer ? r2(facts.perDiem.amount) : 0,
      auto_key: `PD:${facts.perDiem.days}`,
      reason: "Empty out past free days",
    });
  return out;
}
