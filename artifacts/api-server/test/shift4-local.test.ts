import { it, expect } from "vitest";
import {
  LocalLoyaltyLedger,
  normalizePhone,
  type Order,
} from "../src/server/pos/shift4/local-ledger";
const order = (guid = "ticket", cents = 2450): Order => ({
  guid,
  eligibleCents: cents,
  lines: [{ id: "line", sku: "FRIES", netCents: cents }],
  rewards: [],
});
const make = (units = 30000) =>
  new LocalLoyaltyLedger(
    { hammer: "a", second: "b" },
    [
      { tenantId: "a", id: "member", name: "Test", phone: "7145550100", units },
      {
        tenantId: "b",
        id: "other",
        name: "Other",
        phone: "7145550100",
        units: 0,
      },
    ],
    [
      {
        tenantId: "a",
        id: "fries",
        name: "Fries",
        points: 150,
        sku: "FRIES",
        kind: "points",
      },
      {
        tenantId: "a",
        id: "beer",
        name: "Monthly beer",
        points: 1,
        sku: "BEER",
        kind: "membership",
      },
    ],
  );
const redeem = (id: string, guid: string): Order => ({
  ...order(id, 0),
  rewards: [{ guid, lineId: "line", discountCents: 500 }],
});
it("normalizes phone and isolates tenants", () => {
  const l = make();
  expect(normalizePhone("(714) 555-0100")).toBe("+17145550100");
  expect(l.lookup("hammer", "+17145550100")[0]?.memberGuid).toBe("member");
  expect(l.lookup("second", "7145550100")[0]?.memberGuid).toBe("other");
  expect(() => l.lookup("missing", "7145550100")).toThrow("UNKNOWN_LOCATION");
  expect(() => l.balance("hammer", "other")).toThrow("MEMBER_NOT_FOUND");
});
it("rejects ambiguous and invalid phones", () => {
  expect(() => normalizePhone("hello7145550100")).toThrow();
  const l = new LocalLoyaltyLedger(
    { s: "a" },
    ["1", "2"].map((id) => ({
      tenantId: "a",
      id,
      name: "Test",
      phone: "7145550100",
      units: 0,
    })),
    [],
  );
  expect(() => l.lookup("s", "7145550100")).toThrow("AMBIGUOUS_PHONE");
});
it("retains fractional accrual and deduplicates purchases", () => {
  const l = make(0),
    p = l.submit("hammer", "member", order());
  expect(l.balance("hammer", "member")).toBe(24.5);
  expect(l.submit("hammer", "member", order())).toEqual(p);
  expect(() => l.submit("hammer", "member", order("ticket", 999))).toThrow(
    "PURCHASE_CONFLICT",
  );
  l.submit("hammer", "member", order("next", 50));
  expect(l.balance("hammer", "member")).toBe(25);
});
it("refunds exactly once, rejects foreign and unknown refunds", () => {
  const l = make(0),
    p = l.submit("hammer", "member", order());
  expect(() => l.void("second", "other", p.providerPurchaseId)).toThrow(
    "PURCHASE_NOT_FOUND",
  );
  l.void("hammer", "member", p.providerPurchaseId);
  l.void("hammer", "member", p.providerPurchaseId);
  l.submit("hammer", "member", order());
  expect(l.balance("hammer", "member")).toBe(0);
  expect(() => l.void("hammer", "member", "unknown")).toThrow(
    "PURCHASE_NOT_FOUND",
  );
});
it("preserves purchase and refund duplicate protection across export and restore", () => {
  const first = make(0);
  const purchase = first.submit("hammer", "member", order("persisted", 2450));
  const restored = make(0);
  restored.restoreState(first.exportState());
  expect(restored.submit("hammer", "member", order("persisted", 2450))).toEqual(purchase);
  expect(() => restored.submit("hammer", "member", order("persisted", 2400))).toThrow("PURCHASE_CONFLICT");
  restored.void("hammer", "member", purchase.providerPurchaseId);
  restored.void("hammer", "member", purchase.providerPurchaseId);
  expect(restored.balance("hammer", "member")).toBe(0);
});
it("excludes Mug Club and unavailable items", () => {
  const l = make(),
    o = order();
  o.lines[0]!.sku = "BEER";
  expect(l.rewards("hammer", "member", o)).toEqual([]);
});
it("commits redemption on close and restores cost on full refund", () => {
  const l = make(),
    r = l.rewards("hammer", "member", order("r", 500))[0]!;
  expect(r.guid.length).toBe(36);
  expect(r.rewardApplication).toBe("SIMULATED");
  expect(l.balance("hammer", "member")).toBe(300);
  const p = l.submit("hammer", "member", redeem("r", r.guid));
  l.submit("hammer", "member", redeem("r", r.guid));
  expect(l.balance("hammer", "member")).toBe(150);
  l.void("hammer", "member", p.providerPurchaseId);
  expect(l.balance("hammer", "member")).toBe(300);
});
it("rejects reward reuse on another ticket", () => {
  const l = make(),
    r = l.rewards("hammer", "member", order("a", 500))[0]!;
  expect(() => l.submit("hammer", "member", redeem("b", r.guid))).toThrow(
    "INVALID_REWARD",
  );
  expect(l.balance("hammer", "member")).toBe(300);
});
it("prevents overspending across competing tickets", () => {
  const l = make(15000),
    a = l.rewards("hammer", "member", order("a", 500))[0]!,
    b = l.rewards("hammer", "member", order("b", 500))[0]!;
  l.submit("hammer", "member", redeem("a", a.guid));
  expect(() => l.submit("hammer", "member", redeem("b", b.guid))).toThrow(
    "INSUFFICIENT_POINTS",
  );
  expect(l.balance("hammer", "member")).toBe(0);
});
it("retains refund debt after points spent elsewhere", () => {
  const l = make(0),
    p = l.submit("hammer", "member", order("earn", 15000)),
    r = l.rewards("hammer", "member", order("r", 500))[0]!;
  l.submit("hammer", "member", redeem("r", r.guid));
  l.void("hammer", "member", p.providerPurchaseId);
  expect(l.balance("hammer", "member")).toBe(-150);
  expect(l.rewards("hammer", "member", order("next"))).toEqual([]);
});
it("rejects malformed money and duplicate lines", () => {
  const l = make();
  expect(() => l.submit("hammer", "member", order("bad", 0.5))).toThrow(
    "INVALID_ORDER",
  );
  const o = order();
  o.lines.push({ ...o.lines[0]! });
  expect(() => l.submit("hammer", "member", o)).toThrow("DUPLICATE_LINE");
});
import { LocalShift4Adapter } from "../src/server/pos/shift4/local-adapter";
it("uses provider response fields and only one reward display gate", () => {
  const l = make(),
    a = new LocalShift4Adapter(l, ["hammer"], (raw) => raw as Order),
    meta = { storeId: "hammer" };
  expect(a.handle("/v1/configuration", { meta })).toMatchObject({
    lookupOptions: [{ idType: "phoneNumber" }],
    posFlow: { sendNonLoyaltyCheck: false },
  });
  expect(
    a.handle("/v1/user", {
      meta,
      user: { idType: "phoneNumber", id: "7145550100" },
    }),
  ).toMatchObject({
    users: [
      { memberGuid: "member", pointBalance: { amount: 300, type: "point" } },
    ],
  });
  const response = a.handle("/v1/rewards", {
    meta,
    memberGuid: "member",
    order: order(),
  }) as { rewards: { quantity: number; redeemedPoints: number }[] };
  expect(response.rewards[0]).toMatchObject({
    quantity: 0,
    redeemedPoints: 150,
  });
  const p = a.handle("/v1/purchase/submit", {
    meta,
    memberGuid: "member",
    order: order(),
  }) as { providerPurchaseId: string };
  a.handle("/v1/purchase/void", {
    meta,
    memberGuid: "member",
    purchaseGuid: p.providerPurchaseId,
  });
  expect(l.balance("hammer", "member")).toBe(300);
  expect(() =>
    a.handle("/v1/user", { meta, user: { idType: "emailAddress", id: "x" } }),
  ).toThrow("UNSUPPORTED_LOOKUP");
});
it("expires offers without spending points", () => {
  let now = 0;
  const l = new LocalLoyaltyLedger(
    { s: "t" },
    [
      {
        tenantId: "t",
        id: "m",
        name: "Test",
        phone: "7145550100",
        units: 15000,
      },
    ],
    [
      {
        tenantId: "t",
        id: "r",
        name: "Fries",
        points: 150,
        sku: "FRIES",
        kind: "points",
      },
    ],
    () => now,
  );
  const r = l.rewards("s", "m", order("r", 500))[0]!;
  now = 900001;
  expect(() => l.submit("s", "m", redeem("r", r.guid))).toThrow(
    "EXPIRED_OR_CONSUMED_REWARD",
  );
  expect(l.balance("s", "m")).toBe(150);
});
import { normalizeSimpleOrder } from "../src/server/pos/shift4/normalize-order";
it("maps supported provider checks without awarding on tax, tip, or discounted value", () => {
  const raw = {
    guid: "pos-ticket",
    totalItems: 1000,
    totalGrand: 1280,
    totalTax: 80,
    totalTips: 200,
    totalSurcharges: 0,
    totalGratuities: 0,
    totalDiscounts: 200,
    serviceCharges: [],
    appliedRewards: [],
    items: [
      {
        sku: "FRIES",
        ticketItemGuid: "line",
        quantity: 1,
        unitPrice: 1000,
        originalUnitPrice: 1200,
        modifiers: [],
        appliedRewards: [],
      },
    ],
  };
  expect(normalizeSimpleOrder(raw).eligibleCents).toBe(1000);
  expect(() => normalizeSimpleOrder({ ...raw, totalGrand: 1281 })).toThrow(
    "TOTALS_REQUIRE_RECONCILIATION",
  );
  expect(() => normalizeSimpleOrder({ ...raw, serviceCharges: [{}] })).toThrow(
    "UNSUPPORTED_COMPLEX_CHECK",
  );
  expect(() =>
    normalizeSimpleOrder({
      ...raw,
      items: [{ ...raw.items[0], modifiers: [{}] }],
    }),
  ).toThrow("UNSUPPORTED_MODIFIERS");
});
it("allows future purchases to pay down refund debt", () => {
  const l = make(-15000);
  l.submit("hammer", "member", order("recovery", 2000));
  expect(l.balance("hammer", "member")).toBe(-130);
});