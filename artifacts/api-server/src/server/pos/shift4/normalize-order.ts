import { LoyaltyError, type Order } from "./local-ledger";
const cents = (n: unknown): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
/** Conservative sandbox mapping. Complex checks require verified provider fixtures first.
 * unitPrice is documented as current (discounted) price. Never subtract discounts twice. */
export function normalizeSimpleOrder(raw: any): Order {
  if (
    !raw ||
    typeof raw.guid !== "string" ||
    !Array.isArray(raw.items) ||
    !Array.isArray(raw.appliedRewards) ||
    !Array.isArray(raw.serviceCharges)
  )
    throw new LoyaltyError("INVALID_ORDER");
  for (const field of [
    "totalItems",
    "totalGrand",
    "totalSurcharges",
    "totalTax",
    "totalTips",
    "totalGratuities",
    "totalDiscounts",
  ]) {
    if (!cents(raw[field])) throw new LoyaltyError("INVALID_MONEY");
  }
  if (raw.serviceCharges.length || raw.totalSurcharges || raw.totalGratuities)
    throw new LoyaltyError("UNSUPPORTED_COMPLEX_CHECK");
  if (raw.appliedRewards.length)
    throw new LoyaltyError("UNSUPPORTED_TICKET_DISCOUNT");
  const rewards: Order["rewards"] = [];
  const lines = raw.items.map((item: any) => {
    if (
      !item ||
      typeof item.sku !== "string" ||
      typeof item.ticketItemGuid !== "string" ||
      !cents(item.unitPrice) ||
      !cents(item.originalUnitPrice) ||
      item.unitPrice > item.originalUnitPrice ||
      item.quantity !== 1 ||
      !Array.isArray(item.modifiers) ||
      !Array.isArray(item.appliedRewards)
    )
      throw new LoyaltyError("UNSUPPORTED_LINE");
    if (item.modifiers.length) throw new LoyaltyError("UNSUPPORTED_MODIFIERS");
    for (const r of item.appliedRewards) {
      if (
        !r ||
        r.source !== "external" ||
        typeof r.guid !== "string" ||
        !cents(r.discountAmount)
      )
        throw new LoyaltyError("UNSUPPORTED_DISCOUNT");
      rewards.push({
        guid: r.guid,
        lineId: item.ticketItemGuid,
        discountCents: r.discountAmount,
      });
    }
    return { id: item.ticketItemGuid, sku: item.sku, netCents: item.unitPrice };
  });
  const eligibleCents = lines.reduce(
    (sum: number, l: { netCents: number }) => sum + l.netCents,
    0,
  );
  if (
    !cents(eligibleCents) ||
    raw.totalItems !== eligibleCents ||
    raw.totalGrand !== eligibleCents + raw.totalTax + raw.totalTips
  )
    throw new LoyaltyError("TOTALS_REQUIRE_RECONCILIATION");
  const discounts = raw.items.reduce(
    (sum: number, item: any) => sum + item.originalUnitPrice - item.unitPrice,
    0,
  );
  if (discounts !== raw.totalDiscounts)
    throw new LoyaltyError("TOTALS_REQUIRE_RECONCILIATION");
  return { guid: raw.guid, eligibleCents, lines, rewards };
}