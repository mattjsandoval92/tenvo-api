import { randomUUID } from "node:crypto";

/** Deterministic loyalty rules. Persistent service supplies transactional storage. */
export type Member = {
  tenantId: string;
  id: string;
  phone: string;
  name: string;
  units: number;
  active?: boolean;
};
export type Reward = {
  tenantId: string;
  id: string;
  name: string;
  points: number;
  sku: string;
  kind: "points" | "membership";
};
export type Order = {
  guid: string;
  eligibleCents: number;
  lines: { id: string; sku: string; netCents: number }[];
  rewards: { guid: string; lineId: string; discountCents: number }[];
};
type Offer = {
  store: string;
  member: string;
  order: string;
  line: string;
  sku: string;
  value: number;
  cost: number;
  name: string;
  expires: number;
  consumed: boolean;
};
type Purchase = {
  id: string;
  store: string;
  member: string;
  fingerprint: string;
  earned: number;
  spent: number;
  voided: boolean;
};
export class LoyaltyError extends Error {
  constructor(public code: string) {
    super(code);
  }
}
const requireValue = (condition: unknown, code: string): void => {
  if (!condition) throw new LoyaltyError(code);
};
const money = (n: number): boolean => Number.isSafeInteger(n) && n >= 0;
const key = (...parts: string[]): string => JSON.stringify(parts);
export function normalizePhone(phone: string): string {
  requireValue(
    typeof phone === "string" && /^[+\d ().-]+$/.test(phone),
    "INVALID_PHONE",
  );
  const digits = phone.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  requireValue(
    (digits.length === 11 && digits.startsWith("1")) ||
      (phone.startsWith("+") && digits.length >= 8 && digits.length <= 15),
    "INVALID_PHONE",
  );
  return `+${digits}`;
}

export type LedgerState = {
  version: 1;
  balances: [string, number][];
  offers: [string, Offer][];
  purchases: [string, Purchase][];
};

export class LocalLoyaltyLedger {
  private members = new Map<string, Member>();
  private offers = new Map<string, Offer>();
  private purchases = new Map<string, Purchase>();
  private purchaseIds = new Map<string, Purchase>();
  constructor(
    private locations: Record<string, string>,
    members: Member[],
    private catalog: Reward[],
    private now = () => Date.now(),
  ) {
    for (const m of members) {
      requireValue(Number.isSafeInteger(m.units), "INVALID_BALANCE");
      this.members.set(key(m.tenantId, m.id), {
        ...m,
        phone: m.phone ? normalizePhone(m.phone) : "",
      });
    }
    for (const r of catalog)
      requireValue(
        Number.isSafeInteger(r.points) && r.points > 0 && money(r.points * 100),
        "INVALID_REWARD",
      );
  }
  exportState(): LedgerState {
    return structuredClone({
      version: 1,
      balances: [...this.members].map(
        ([id, m]) => [id, m.units] as [string, number],
      ),
      offers: [...this.offers],
      purchases: [...this.purchases],
    });
  }
  restoreState(state: LedgerState): void {
    requireValue(state.version === 1, "UNSUPPORTED_LEDGER_VERSION");
    for (const [id, units] of state.balances) {
      requireValue(Number.isSafeInteger(units), "INVALID_BALANCE");
      const m = this.members.get(id);
      if (m) m.units = units;
    }
    this.offers = new Map(
      state.offers.filter(([, o]) => o.expires > this.now()),
    );
    this.purchases = new Map(state.purchases);
    this.purchaseIds = new Map(
      [...this.purchases.values()].map((p) => [p.id, p]),
    );
  }
  private tenant(store: string): string {
    requireValue(Object.hasOwn(this.locations, store), "UNKNOWN_LOCATION");
    return this.locations[store]!;
  }
  private member(store: string, id: string): Member {
    const m = this.members.get(key(this.tenant(store), id));
    requireValue(m, "MEMBER_NOT_FOUND");
    return m!;
  }
  lookup(store: string, phone: string) {
    const tenant = this.tenant(store),
      normalized = normalizePhone(phone);
    const found = [...this.members.values()].filter(
      (m) =>
        m.tenantId === tenant && m.active !== false && m.phone === normalized,
    );
    requireValue(found.length <= 1, "AMBIGUOUS_PHONE");
    return found.map((m) => ({
      memberGuid: m.id,
      pointBalance: { amount: m.units / 100, type: "point" as const },
    }));
  }
  balance(store: string, member: string) {
    return this.member(store, member).units / 100;
  }
  private validateOrder(order: Order) {
    requireValue(
      typeof order.guid === "string" &&
        order.guid.length > 0 &&
        money(order.eligibleCents),
      "INVALID_ORDER",
    );
    requireValue(
      new Set(order.lines.map((l) => l.id)).size === order.lines.length,
      "DUPLICATE_LINE",
    );
    requireValue(
      order.lines.every((l) => l.id && l.sku && money(l.netCents)),
      "INVALID_LINE",
    );
    requireValue(
      new Set(order.rewards.map((r) => r.guid)).size === order.rewards.length,
      "DUPLICATE_REWARD",
    );
    requireValue(
      new Set(order.rewards.map((r) => r.lineId)).size === order.rewards.length,
      "STACKED_REWARD",
    );
    requireValue(
      order.rewards.every((r) => money(r.discountCents)),
      "INVALID_DISCOUNT",
    );
    const total = order.lines.reduce((sum, l) => sum + l.netCents, 0);
    requireValue(
      money(total) && total === order.eligibleCents,
      "INVALID_ELIGIBLE_TOTAL",
    );
  }
  rewards(store: string, member: string, order: Order) {
    this.validateOrder(order);
    const m = this.member(store, member);
    requireValue(m.active !== false, "MEMBER_INACTIVE");
    const result = [];
    for (const r of this.catalog.filter(
      (r) =>
        r.tenantId === m.tenantId &&
        r.kind === "points" &&
        r.points * 100 <= m.units,
    )) {
      const line = order.lines.find((l) => l.sku === r.sku && l.netCents > 0);
      if (!line) continue;
      // Single-use offer IDs bind a reward to this member, location, ticket, and item.
      const guid = randomUUID();
      this.offers.set(guid, {
        store,
        member,
        order: order.guid,
        line: line.id,
        sku: line.sku,
        value: line.netCents,
        cost: r.points * 100,
        name: r.name,
        expires: this.now() + 15 * 60_000,
        consumed: false,
      });
      result.push({
        guid,
        name: r.name,
        redeemedPoints: r.points,
        quantity: 0,
        rewardApplication: "SIMULATED" as const,
        rewardValue: line.netCents,
        ticketItemGuid: line.id,
      });
    }
    return result;
  }
  submit(store: string, member: string, order: Order) {
    this.validateOrder(order);
    const m = this.member(store, member);
    const fingerprint = JSON.stringify({
      member,
      eligibleCents: order.eligibleCents,
      lines: [...order.lines].sort((a, b) => a.id.localeCompare(b.id)),
      rewards: [...order.rewards].sort((a, b) => a.guid.localeCompare(b.guid)),
    });
    const id = key(store, order.guid),
      prior = this.purchases.get(id);
    if (prior) {
      requireValue(prior.fingerprint === fingerprint, "PURCHASE_CONFLICT");
      return { providerPurchaseId: prior.id };
    }
    requireValue(m.active !== false, "MEMBER_INACTIVE");
    let spent = 0;
    const offers: Offer[] = [];
    for (const r of order.rewards) {
      const o = this.offers.get(r.guid);
      requireValue(
        o &&
          o.store === store &&
          o.member === member &&
          o.order === order.guid &&
          o.line === r.lineId,
        "INVALID_REWARD",
      );
      requireValue(
        !o!.consumed && o!.expires > this.now(),
        "EXPIRED_OR_CONSUMED_REWARD",
      );
      const line = order.lines.find((l) => l.id === r.lineId);
      requireValue(
        line &&
          line.sku === o!.sku &&
          line.netCents === 0 &&
          r.discountCents === o!.value,
        "REWARD_ITEM_MISMATCH",
      );
      spent += o!.cost;
      offers.push(o!);
    }
    requireValue(
      money(spent) && (spent === 0 || m.units >= spent),
      "INSUFFICIENT_POINTS",
    );
    const next = m.units - spent + order.eligibleCents;
    requireValue(Number.isSafeInteger(next), "BALANCE_OVERFLOW");
    // No await between validation and mutation: atomic within this local simulator.
    const p: Purchase = {
      id: randomUUID(),
      store,
      member,
      fingerprint,
      earned: order.eligibleCents,
      spent,
      voided: false,
    };
    m.units = next;
    offers.forEach((o) => (o.consumed = true));
    this.purchases.set(id, p);
    this.purchaseIds.set(p.id, p);
    return { providerPurchaseId: p.id };
  }
  void(store: string, member: string, purchaseGuid: string) {
    const m = this.member(store, member),
      p = this.purchaseIds.get(purchaseGuid);
    requireValue(
      p && p.store === store && p.member === member,
      "PURCHASE_NOT_FOUND",
    );
    if (!p!.voided) {
      const next = m.units - p!.earned + p!.spent;
      requireValue(Number.isSafeInteger(next), "BALANCE_OVERFLOW");
      // Retain point debt when earned points were already spent elsewhere.
      m.units = next;
      p!.voided = true;
    }
  }
}