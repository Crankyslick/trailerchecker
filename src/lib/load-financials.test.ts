import { describe, expect, it } from "vitest";
import {
  computeFinancials,
  detentionCharge,
  detentionMinutes,
  flagLoad,
  fuelSurcharge,
  pickCard,
  suggestAccessorials,
  type RateCard,
} from "./load-financials";

const card = (o: Partial<RateCard>): RateCard => ({
  charge_type: "DETENTION",
  unit: "HOUR",
  free_minutes: 120,
  bill_rate: 85,
  cost_rate: 60,
  min_charge: 0,
  max_charge: null,
  client_id: null,
  ...o,
});

describe("computeFinancials", () => {
  it("separates gross margin from net", () => {
    const f = computeFinancials(
      { customer_rate: 1000, fuel_surcharge_amount: 150, carrier_pay: 800 },
      [
        { charge_type: "DETENTION", cost_amount: 0, bill_amount: 170, billed: false },
        { charge_type: "CHASSIS", cost_amount: 90, bill_amount: 0, billed: false },
      ],
    );
    expect(f.linehaulRevenue).toBe(1150);
    expect(f.grossMargin).toBe(350);
    expect(f.grossMarginPct).toBe(30.4);
    expect(f.totalRevenue).toBe(1320);
    expect(f.totalCost).toBe(890);
    expect(f.netProfit).toBe(430);
    expect(f.unbilledAmount).toBe(170);
    expect(f.unbilledCount).toBe(1);
  });
  it("rounds to cents without drift", () => {
    const f = computeFinancials(
      { customer_rate: 0.1, fuel_surcharge_amount: 0.2, carrier_pay: 0 },
      [],
    );
    expect(f.linehaulRevenue).toBe(0.3);
  });
});
describe("flagLoad", () => {
  it("flags losing, low margin, unbilled, missing rate", () => {
    const m = { customer_rate: 1000, fuel_surcharge_amount: 0, carrier_pay: 1100 };
    expect(flagLoad(m, computeFinancials(m, []))).toContain("LOSING_MONEY");
    const low = { customer_rate: 1000, fuel_surcharge_amount: 0, carrier_pay: 950 };
    expect(flagLoad(low, computeFinancials(low, []))).toContain("LOW_MARGIN");
    const ok = { customer_rate: 1000, fuel_surcharge_amount: 0, carrier_pay: 700 };
    const ch = [
      { charge_type: "LAYOVER" as const, cost_amount: 0, bill_amount: 150, billed: false },
    ];
    expect(flagLoad(ok, computeFinancials(ok, ch))).toEqual(["UNBILLED"]);
    const none = { customer_rate: null, fuel_surcharge_amount: null, carrier_pay: null };
    expect(flagLoad(none, computeFinancials(none, []))).toEqual(
      expect.arrayContaining(["NO_RATE", "NO_COST"]),
    );
  });
  it("a load that only loses money because of un-recovered costs is flagged", () => {
    const m = { customer_rate: 1000, fuel_surcharge_amount: 0, carrier_pay: 900 };
    const f = computeFinancials(m, [
      { charge_type: "DEMURRAGE", cost_amount: 400, bill_amount: 0, billed: false },
    ]);
    expect(flagLoad(m, f)).toContain("LOSING_MONEY");
  });
});
describe("fuelSurcharge", () => {
  it("applies pct", () => expect(fuelSurcharge(1000, 18.5)).toBe(185));
});
describe("detention", () => {
  it("bills after free time in 15-min increments", () => {
    expect(detentionMinutes("2026-12-01T08:00:00Z", "2026-12-01T09:50:00Z", 120)).toBe(0);
    expect(detentionMinutes("2026-12-01T08:00:00Z", "2026-12-01T10:01:00Z", 120)).toBe(15);
    expect(detentionMinutes("2026-12-01T08:00:00Z", "2026-12-01T13:00:00Z", 120)).toBe(180);
  });
  it("prices with min/max and cost vs bill", () => {
    const d = detentionCharge("2026-12-01T08:00:00Z", "2026-12-01T13:00:00Z", card({}));
    expect(d).toEqual({ minutes: 180, cost: 180, bill: 255 });
    expect(
      detentionCharge("2026-12-01T08:00:00Z", "2026-12-01T13:00:00Z", card({ max_charge: 200 }))
        .bill,
    ).toBe(200);
    expect(
      detentionCharge("2026-12-01T08:00:00Z", "2026-12-01T10:20:00Z", card({ min_charge: 50 }))
        .bill,
    ).toBe(50);
  });
});
describe("pickCard / suggestAccessorials", () => {
  const cards: RateCard[] = [
    card({}),
    card({ client_id: "C1", bill_rate: 100 }),
    card({ charge_type: "LAYOVER", unit: "FLAT", free_minutes: 0, bill_rate: 250, cost_rate: 150 }),
    card({ charge_type: "BOBTAIL", unit: "FLAT", free_minutes: 0, bill_rate: 75, cost_rate: 40 }),
  ];
  it("prefers the customer-specific card", () => {
    expect(pickCard(cards, "DETENTION", "C1")?.bill_rate).toBe(100);
    expect(pickCard(cards, "DETENTION", "C2")?.bill_rate).toBe(85);
    expect(pickCard(cards, "STORAGE", null)).toBeNull();
  });
  it("suggests only what's missing", () => {
    const facts = {
      clientId: "C1",
      detentionVisits: [
        {
          key: "stop1",
          label: "Store 12",
          arrived_at: "2026-12-01T08:00:00Z",
          departed_at: "2026-12-01T13:00:00Z",
        },
      ],
      layoverNights: 1,
      bobtailMoves: 2,
    };
    const s = suggestAccessorials(facts, [], cards);
    expect(s.map((x) => x.charge_type).sort()).toEqual(["BOBTAIL", "DETENTION", "LAYOVER"]);
    expect(s.find((x) => x.charge_type === "DETENTION")?.bill_amount).toBe(300);
    const again = suggestAccessorials(
      facts,
      [
        {
          charge_type: "DETENTION",
          cost_amount: 0,
          bill_amount: 300,
          billed: true,
          auto_key: "DET:stop1",
        },
        { charge_type: "LAYOVER", cost_amount: 0, bill_amount: 250, billed: false },
      ],
      cards,
    );
    expect(again.map((x) => x.charge_type)).toEqual(["BOBTAIL"]);
  });
  it("bills demurrage only when passed through to the customer", () => {
    const s = suggestAccessorials(
      {
        clientId: null,
        demurrage: { days: 3, amount: 600, billToCustomer: false },
        perDiem: { days: 2, amount: 200, billToCustomer: true },
      },
      [],
      [],
    );
    expect(s.find((x) => x.charge_type === "DEMURRAGE")).toMatchObject({
      cost_amount: 600,
      bill_amount: 0,
    });
    expect(s.find((x) => x.charge_type === "PER_DIEM")).toMatchObject({
      cost_amount: 200,
      bill_amount: 200,
    });
  });
});
