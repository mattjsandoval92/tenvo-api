export type HammerBillingMode = "live" | "sandbox";
export type HammerBillingCadence = "monthly" | "annual";

export type HammerBillingPlan = {
  planName: string;
  productId: string;
  priceId: string;
  priceCents: number;
  billingCadence: HammerBillingCadence;
};

export const HAMMER_SANDBOX_PLANS: readonly HammerBillingPlan[] = [
  {
    planName: "Mug Club (Paid)",
    productId: "prod_VMar6oRCYxm91b",
    priceId: "",
    priceCents: 1_500,
    billingCadence: "monthly",
  },
  {
    planName: "Burger Club (Paid)",
    productId: "prod_VMarNhKJl1hlKV",
    priceId: "",
    priceCents: 1_500,
    billingCadence: "monthly",
  },
  {
    planName: "Hammer Head VIP (Paid)",
    productId: "prod_VMasW7pG3DTwGT",
    priceId: "",
    priceCents: 30_000,
    billingCadence: "annual",
  },
];

export const HAMMER_LIVE_PLANS: readonly HammerBillingPlan[] = [
  {
    planName: "Mug Club",
    productId: "prod_VOtdr8RKBNjsHJ",
    priceId: "price_1UO5q7K0wEb3Z7RnvS5wV94V",
    priceCents: 1_500,
    billingCadence: "monthly",
  },
  {
    planName: "Burger Club",
    productId: "prod_VOtdFmFAN4McLt",
    priceId: "price_1UO5qLK0wEb3Z7RnorWIfyWg",
    priceCents: 1_500,
    billingCadence: "monthly",
  },
  {
    planName: "Hammer Head VIP",
    productId: "prod_VOte5894SjBXo0",
    priceId: "price_1UO5qlK0wEb3Z7Rna74bfzSt",
    priceCents: 30_000,
    billingCadence: "annual",
  },
];

export function hammerPlansForMode(
  mode: HammerBillingMode,
): readonly HammerBillingPlan[] {
  return mode === "live" ? HAMMER_LIVE_PLANS : HAMMER_SANDBOX_PLANS;
}

export function findHammerPlan(
  planName: string,
  mode: HammerBillingMode,
): HammerBillingPlan | undefined {
  return hammerPlansForMode(mode).find(
    (plan) =>
      plan.planName === planName ||
      `${plan.planName} (Paid)` === planName ||
      (mode === "sandbox" && plan.planName.replace(/ \(Paid\)$/, "") === planName),
  );
}
