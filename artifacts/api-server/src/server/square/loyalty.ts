import { pool } from "@workspace/db";
import { normalizeMemberPhone } from "../member-auth";
import { configured, decrypt, squareJson, verifiedSeller, SquareError, SQUARE_DEFAULT_RETRY_AFTER_SECONDS, type SquareConfig, type SquareEnvironment } from "./provider";

type ProviderRow = Record<string, any>;

const safeText = (value: unknown, max = 120) =>
  typeof value === "string" ? value.slice(0, max) : null;

function money(value: any) {
  const amount = Number(value?.amount);
  return Number.isSafeInteger(amount)
    ? { amount: amount, currency: safeText(value?.currency, 3) ?? "USD" }
    : null;
}

function pointsFor(event: ProviderRow): number | null {
  const values = [
    event.accumulate_points?.points,
    event.accumulate_promotion_points?.points,
    event.redeem_reward?.points,
    event.adjust_points?.points,
    event.expire_points?.points,
  ];
  const value = values.find((candidate) => Number.isSafeInteger(candidate));
  return value === undefined ? null : Number(value);
}

function orderIdFor(event: ProviderRow): string | null {
  const value = event.accumulate_points?.order_id
    ?? event.accumulate_promotion_points?.order_id
    ?? event.redeem_reward?.order_id;
  return typeof value === "string" && value.length <= 192 ? value : null;
}

// Square omits empty arrays (a zero-result search returns `{}`). A missing
// collection is empty; a present non-array or unreadable body is a provider error.
function squareList(result: unknown, collection: string): unknown[] {
  if (!result || typeof result !== "object" || Array.isArray(result)) throw new SquareError("provider");
  const value = (result as Record<string, unknown>)[collection];
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new SquareError("provider");
  return value;
}

async function pagedSearch(
  config: SquareConfig,
  token: string,
  path: string,
  query: Record<string, unknown>,
  collection: string,
  maxPages: number,
) {
  const rows: ProviderRow[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const result = await squareJson(config, path, token, { query, limit: 30, ...(cursor ? { cursor } : {}) });
    const list = squareList(result, collection);
    rows.push(...list.filter((row: unknown): row is ProviderRow =>
      !!row && typeof row === "object"));
    cursor = typeof result.cursor === "string" && result.cursor ? result.cursor : undefined;
    if (!cursor) return { rows, hasMore: false };
  }
  return { rows, hasMore: Boolean(cursor) };
}

/**
 * Complete search of the seller's loyalty accounts mapped to one phone number.
 * Square scopes the search to the merchant that owns the access token. Every
 * returned row must belong to the expected program and carry the exact phone
 * mapping; any other row is treated as a mismatched provider response rather
 * than silently ignored. `complete` is false when Square still reports more
 * pages after the page limit, which never counts as proof of "no account".
 */
export async function searchLoyaltyAccountsByPhone(
  config: SquareConfig,
  token: string,
  programId: string,
  phone: string,
) {
  const rows: ProviderRow[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 5; page++) {
    const result = await squareJson(config, "/v2/loyalty/accounts/search", token, {
      query: { mappings: [{ phone_number: phone }] },
      limit: 200,
      ...(cursor ? { cursor } : {}),
    });
    for (const row of squareList(result, "loyalty_accounts")) {
      if (!row || typeof row !== "object") throw new SquareError("provider");
      const account = row as ProviderRow;
      if (typeof account.id !== "string" || !account.id || account.id.length > 191
        || account.program_id !== programId || account.mapping?.phone_number !== phone)
        throw new SquareError("provider");
      if (!rows.some((existing) => existing.id === account.id)) rows.push(account);
    }
    cursor = typeof result.cursor === "string" && result.cursor ? result.cursor : undefined;
    if (!cursor) return { matches: rows, complete: true };
  }
  return { matches: rows, complete: false };
}

/** Confirms one loyalty account by ID against the expected program and phone. */
export async function confirmLoyaltyAccount(
  config: SquareConfig,
  token: string,
  accountId: string,
  programId: string,
  phone: string,
) {
  const result = await squareJson(config, `/v2/loyalty/accounts/${encodeURIComponent(accountId)}`, token);
  const account = result?.loyalty_account;
  if (!account || account.id !== accountId || account.program_id !== programId
    || account.mapping?.phone_number !== phone) throw new SquareError("provider");
  return account as ProviderRow;
}

export type SquareSellerBinding = { merchantId: string; generation: number };

/**
 * Loads the restaurant's connected seller for one environment and verifies the
 * live token still belongs to that merchant and app. When `expected` is given,
 * a reconnect to another merchant (or a new authorization generation) between
 * the caller's checks and this read fails closed.
 */
export async function connectedSeller(
  tenantId: string,
  environment: SquareEnvironment,
  expected?: SquareSellerBinding,
) {
  const connection = (await pool.query(`SELECT status,merchant_id,application_id,access_ciphertext,expires_at,
      permissions,locations,selected_location_ids,generation
    FROM tenant_square_connections WHERE tenant_id=$1 AND environment=$2`,
    [tenantId, environment])).rows[0];
  if (!connection?.merchant_id || connection.status !== "connected" || !connection.access_ciphertext)
    throw new SquareError("authorization");
  if (!connection.expires_at || new Date(connection.expires_at).getTime() <= Date.now())
    throw new SquareError("authorization");
  if (expected && (connection.merchant_id !== expected.merchantId || connection.generation !== expected.generation))
    throw new SquareError("authorization");
  const config = configured(environment);
  if (connection.application_id !== config.appId) throw new SquareError("authorization");
  const permissions: string[] = Array.isArray(connection.permissions) ? connection.permissions : [];
  if (!permissions.includes("LOYALTY_READ")) throw new SquareError("permissions");
  const selectedLocationIds: string[] = Array.isArray(connection.selected_location_ids)
    ? connection.selected_location_ids.filter((id: unknown) => typeof id === "string")
    : [];
  if (!selectedLocationIds.length) throw new SquareError("invalid_selection");
  const merchantId: string = connection.merchant_id;
  const token = decrypt(connection.access_ciphertext, config, tenantId, merchantId, "access");
  const { value: verified } = await verifiedSeller(config, token,
    { tenantId, merchantId, generation: Number(connection.generation) });
  if (verified.loyalty.status === "permission_missing") throw new SquareError("permissions");
  if (!verified.loyalty.programId || !["available", "inactive"].includes(verified.loyalty.status))
    throw new SquareError("program_unavailable");
  if (selectedLocationIds.some((id) => !verified.locations.some((location) =>
    location.id === id && location.status === "ACTIVE") || !verified.loyalty.locationIds.includes(id)))
    throw new SquareError("invalid_selection");
  return {
    config, token, merchantId, generation: Number(connection.generation),
    permissions, selectedLocationIds, verified, programId: verified.loyalty.programId,
  };
}

async function readPromotions(config: SquareConfig, token: string, programId: string) {
  const results = await Promise.all(["ACTIVE", "SCHEDULED"].map((status) =>
    squareJson(config, `/v2/loyalty/programs/${encodeURIComponent(programId)}/promotions?status=${status}&limit=30`, token)));
  const promotions = results.flatMap((result) => Array.isArray(result.loyalty_promotions) ? result.loyalty_promotions : []);
  const byId = new Map<string, ProviderRow>();
  for (const promotion of promotions) {
    if (typeof promotion?.id !== "string" || !["ACTIVE", "SCHEDULED"].includes(promotion.status)) continue;
    byId.set(promotion.id, {
      id: promotion.id,
      name: safeText(promotion.name) ?? "Square promotion",
      status: promotion.status,
      incentive: promotion.incentive ? {
        type: safeText(promotion.incentive.type, 40),
        points: Number.isSafeInteger(promotion.incentive.points) ? promotion.incentive.points : null,
        multiplier: safeText(promotion.incentive.multiplier, 24),
      } : null,
      availableTime: promotion.available_time ? {
        startAt: safeText(promotion.available_time.start_at, 40),
        startDate: safeText(promotion.available_time.start_date, 40),
        endAt: safeText(promotion.available_time.end_at, 40),
        endDate: safeText(promotion.available_time.end_date, 40),
        timePeriods: Array.isArray(promotion.available_time.time_periods)
          ? promotion.available_time.time_periods.filter((id: unknown) => typeof id === "string")
          : [],
      } : null,
      triggerLimit: Number.isSafeInteger(promotion.trigger_limit) ? promotion.trigger_limit : null,
      minimumSpendAmountMoney: money(promotion.minimum_spend_amount_money),
      qualifyingItemVariationIds: Array.isArray(promotion.qualifying_item_variation_ids)
        ? promotion.qualifying_item_variation_ids.filter((id: unknown) => typeof id === "string")
        : [],
      qualifyingCategoryIds: Array.isArray(promotion.qualifying_category_ids)
        ? promotion.qualifying_category_ids.filter((id: unknown) => typeof id === "string")
        : [],
    });
  }
  return [...byId.values()];
}

async function readRewardDefinition(
  config: SquareConfig,
  token: string,
  tier: ProviderRow,
) {
  const reference = tier.pricingRuleReference ?? tier.pricing_rule_reference;
  const objectId = reference?.objectId ?? reference?.object_id;
  const catalogVersion = reference?.catalogVersion ?? reference?.catalog_version;
  if (!objectId) return { status: "unavailable", detail: null };
  try {
    const query = new URLSearchParams({ include_related_objects: "true" });
    if (catalogVersion) query.set("catalog_version", String(catalogVersion));
    const result = await squareJson(
      config,
      `/v2/catalog/object/${encodeURIComponent(objectId)}?${query.toString()}`,
      token,
    );
    const objects = [result.object, ...(Array.isArray(result.related_objects) ? result.related_objects : [])]
      .filter((object: any) => object && typeof object.id === "string");
    const objectById = new Map(objects.map((object: any) => [object.id, object]));
    const pricingRule = objectById.get(objectId) as ProviderRow | undefined;
    const pricing = pricingRule?.pricing_rule_data;
    const discount = pricing?.discount_id ? objectById.get(pricing.discount_id) as ProviderRow | undefined : undefined;
    const productSet = pricing?.match_products_id ? objectById.get(pricing.match_products_id) as ProviderRow | undefined : undefined;
    const discountData = discount?.discount_data;
    const setData = productSet?.product_set_data;
    return {
      status: discountData ? "available" : "partial",
      detail: discountData ? {
        discountType: safeText(discountData.discount_type, 40),
        percentage: safeText(discountData.percentage, 24),
        amountMoney: money(discountData.amount_money),
        maximumAmountMoney: money(discountData.maximum_amount_money),
        appliesToAllItems: setData?.all_products === true,
        applicableCatalogIds: Array.isArray(setData?.product_ids_any)
          ? setData.product_ids_any.filter((id: unknown) => typeof id === "string")
          : [],
      } : null,
    };
  } catch (error) {
    if (error instanceof SquareError && error.reason === "permissions")
      return { status: "permission_missing", detail: null };
    if (error instanceof SquareError && error.reason === "rate_limited")
      return { status: "temporarily_unavailable", detail: null };
    return { status: "unavailable", detail: null };
  }
}

export type SquareSectionStatus = "available" | "temporarily_unavailable";
export type SquareReadAudience = "owner" | "member";

/**
 * A secondary Square read that may fail without hiding confirmed data. Square
 * rate limits and transient provider failures become an explicit
 * "temporarily_unavailable" section status with empty rows, never invented
 * rows. Authorization or permission failures still fail the whole read.
 */
async function optionalSection<T>(read: () => Promise<T>, empty: T) {
  try {
    return { value: await read(), status: "available" as SquareSectionStatus, retryAfterSeconds: null as number | null };
  } catch (error) {
    if (error instanceof SquareError && (error.reason === "rate_limited" || error.reason === "provider"))
      return { value: empty, status: "temporarily_unavailable" as SquareSectionStatus,
        retryAfterSeconds: error.reason === "rate_limited" ? error.retryAfterSeconds : null };
    throw error;
  }
}

async function readAccrualTargetName(config: SquareConfig, token: string, id: string) {
  try {
    const result = await squareJson(
      config,
      `/v2/catalog/object/${encodeURIComponent(id)}?include_related_objects=true`,
      token,
    );
    const objects = [result.object, ...(Array.isArray(result.related_objects) ? result.related_objects : [])];
    const target = result.object;
    const parent = objects.find((object: any) => object?.type === "ITEM" || object?.item_data);
    return safeText(
      target?.item_variation_data?.name
        ?? target?.item_data?.name
        ?? target?.category_data?.name
        ?? parent?.item_data?.name,
    );
  } catch {
    return null;
  }
}

function activityDto(event: ProviderRow) {
  const orderId = orderIdFor(event);
  return {
    id: safeText(event.id, 192) ?? "",
    type: safeText(event.type, 60) ?? "LOYALTY_EVENT",
    createdAt: safeText(event.created_at, 40),
    points: pointsFor(event),
    locationId: safeText(event.location_id, 192),
    orderId,
  };
}

export async function readSquareLoyaltyDashboard(
  tenantId: string,
  environment: SquareEnvironment,
  rawPhone: string,
  options: { audience?: SquareReadAudience; seller?: SquareSellerBinding } = {},
) {
  const audience = options.audience ?? "owner";
  const phone = normalizeMemberPhone(rawPhone);
  if (!phone) throw new SquareError("invalid_selection");

  const { config, token, permissions, selectedLocationIds, verified, programId, merchantId, generation } =
    await connectedSeller(tenantId, environment, options.seller);
  const tierRows = verified.loyalty.rewardTiers as ProviderRow[];
  const accrualRules = verified.loyalty.accrualRules as ProviderRow[];
  const accrualTargetIds = [...new Set(accrualRules.flatMap((rule) => {
    const id = rule.accrualType === "ITEM_VARIATION" ? rule.itemVariationData?.itemVariationId
      : rule.accrualType === "CATEGORY" ? rule.categoryData?.categoryId : null;
    return typeof id === "string" ? [id] : [];
  }))];
  const accrualTargetNames = permissions.includes("ITEMS_READ")
    ? new Map(await Promise.all(accrualTargetIds.map(async (id) => [id, await readAccrualTargetName(config, token, id)] as const)))
    : new Map<string, string | null>();
  const rulesWithTargetNames = accrualRules.map((rule) => {
    const id = rule.accrualType === "ITEM_VARIATION" ? rule.itemVariationData?.itemVariationId
      : rule.accrualType === "CATEGORY" ? rule.categoryData?.categoryId : null;
    return { ...rule, targetName: typeof id === "string" ? accrualTargetNames.get(id) ?? null : null };
  });
  // The member's account lookup goes first and alone; optional promotions follow.
  const searchedAccounts = await searchLoyaltyAccountsByPhone(config, token, programId, phone);
  // A partial search never counts as "not found".
  if (!searchedAccounts.complete) throw new SquareError("provider");
  const matchingAccounts = searchedAccounts.matches;
  if (!matchingAccounts.length) throw new SquareError("not_found");
  if (matchingAccounts.length > 1) throw new SquareError("ambiguous_customer");

  const [promotionRead, account] = await Promise.all([
    readPromotions(config, token, programId)
      .then((rows) => ({ rows, status: "available" }))
      .catch((error) => ({
        rows: [] as ProviderRow[],
        status: error instanceof SquareError && error.reason === "permissions"
          ? "permission_missing" : "temporarily_unavailable",
        retryAfterSeconds: error instanceof SquareError && error.reason === "rate_limited" ? error.retryAfterSeconds : null,
      })),
    confirmLoyaltyAccount(config, token, matchingAccounts[0].id, programId, phone),
  ]);

  // Balance and account identity are confirmed at this point. History reads are
  // secondary: a rate limit marks them unavailable instead of hiding the balance.
  const emptyPage = { rows: [] as ProviderRow[], hasMore: false };
  const [eventRead, rewardRead] = await Promise.all([
    optionalSection(() => pagedSearch(config, token, "/v2/loyalty/events/search", {
      filter: { loyalty_account_filter: { loyalty_account_id: account.id } },
    }, "events", audience === "member" ? 2 : 4), emptyPage),
    optionalSection(() => pagedSearch(config, token, "/v2/loyalty/rewards/search", {
      loyalty_account_id: account.id,
    }, "rewards", 3), emptyPage),
  ]);
  const eventSearch = eventRead.value, rewardSearch = rewardRead.value;

  const seenEventIds = new Set<string>();
  const filteredActivity = eventSearch.rows
    .filter((event) => event.loyalty_account_id === account.id && typeof event.id === "string")
    .filter((event) => !seenEventIds.has(event.id) && !!seenEventIds.add(event.id))
    .map(activityDto)
    .filter((event) => !event.locationId || selectedLocationIds.includes(event.locationId))
    .sort((a, b) => Date.parse(b.createdAt ?? "") - Date.parse(a.createdAt ?? ""));
  const activityHasMore = eventRead.status === "available" && (eventSearch.hasMore || filteredActivity.length > 30);
  const activity = filteredActivity.slice(0, 30);

  const rewardsById = new Map<string, ProviderRow>();
  for (const reward of rewardSearch.rows) {
    if (typeof reward?.id === "string" && reward.loyalty_account_id === account.id)
      rewardsById.set(reward.id, reward);
  }
  const rewards = [...rewardsById.values()].map((reward) => ({
    id: reward.id,
    tierId: safeText(reward.reward_tier_id, 192),
    points: Number.isSafeInteger(reward.points) ? reward.points : null,
    status: safeText(reward.status, 30) ?? "UNKNOWN",
    createdAt: safeText(reward.created_at, 40),
    redeemedAt: safeText(reward.redeemed_at, 40),
    orderId: safeText(reward.order_id, 192),
  }));

  const customerId = typeof account.customer_id === "string" ? account.customer_id : null;
  let customer: { name: string | null; profileStatus: string } = { name: null, profileStatus: "unavailable" };
  if (audience === "member") {
    // Members never receive the Square customer profile; do not read it.
    customer.profileStatus = "not_requested";
  } else if (!permissions.includes("CUSTOMERS_READ")) {
    customer.profileStatus = "permission_missing";
  } else if (customerId) {
    try {
      const result = await squareJson(config, `/v2/customers/${encodeURIComponent(customerId)}`, token);
      if (result.customer?.id === customerId) {
        const name = [result.customer.first_name, result.customer.last_name]
          .filter((part) => typeof part === "string" && part.trim())
          .join(" ")
          .slice(0, 120);
        customer = { name: name || null, profileStatus: "available" };
      }
    } catch (error) {
      customer.profileStatus = error instanceof SquareError && error.reason === "permissions"
        ? "permission_missing"
        : error instanceof SquareError && error.reason === "not_found" ? "not_found" : "temporarily_unavailable";
    }
  }

  const rewardDefinitions = permissions.includes("ITEMS_READ")
    ? await Promise.all(tierRows.map((tier) => readRewardDefinition(config, token, tier)))
    : tierRows.map(() => ({ status: "permission_missing", detail: null }));
  const availableRewardTiers = tierRows.map((tier, index) => ({
    id: safeText(tier.id, 192) ?? "",
    name: safeText(tier.name) ?? "Square reward",
    points: Number.isSafeInteger(tier.points) ? tier.points : null,
    definitionStatus: rewardDefinitions[index]?.status ?? "unavailable",
    definition: rewardDefinitions[index]?.detail ?? null,
    legacyDefinition: tier.legacyDefinition ?? null,
  }));

  const locationName = new Map<string, string>(
    verified.locations.map((location) => [location.id, safeText(location.name) ?? location.id]),
  );
  const linkedOrderIds = [...new Set([
    ...activity.map((event) => event.orderId),
    ...rewards.filter((reward) => reward.status === "ISSUED").map((reward) => reward.orderId),
  ].filter((id): id is string => !!id))].slice(0, 8);

  let purchasesStatus = audience === "member" ? "not_requested"
    : permissions.includes("ORDERS_READ") ? "available" : "permission_missing";
  const purchaseResults: ProviderRow[] = [];
  if (audience === "owner" && permissions.includes("ORDERS_READ")) {
    const results = await Promise.allSettled(linkedOrderIds.map((id) =>
      squareJson(config, `/v2/orders/${encodeURIComponent(id)}`, token)));
    if (results.some((result) => result.status === "rejected"
      && (!(result.reason instanceof SquareError) || !["not_found", "permissions"].includes(result.reason.reason))))
      purchasesStatus = "partial";
    if (results.some((result) => result.status === "rejected"
      && result.reason instanceof SquareError && result.reason.reason === "permissions"))
      purchasesStatus = "permission_missing";
    for (const result of results) {
      if (result.status !== "fulfilled") continue;
      const order = result.value.order;
      if (!order || typeof order.id !== "string" || !linkedOrderIds.includes(order.id)
        || !selectedLocationIds.includes(order.location_id)
        || (order.customer_id && customerId && order.customer_id !== customerId)) continue;
      purchaseResults.push({
        id: order.id,
        createdAt: safeText(order.created_at, 40),
        state: safeText(order.state, 30) ?? "UNKNOWN",
        locationId: order.location_id,
        locationName: locationName.get(order.location_id) ?? null,
        totalMoney: money(order.total_money),
        items: Array.isArray(order.line_items) ? order.line_items.slice(0, 10).map((item: any) => ({
          name: safeText(item.name) ?? "Square item",
          quantity: safeText(item.quantity, 24),
          totalMoney: money(item.total_money),
        })) : [],
      });
    }
  }

  const accountBalance = Number.isSafeInteger(account.balance) ? account.balance : null;
  const lifetimePoints = Number.isSafeInteger(account.lifetime_points) ? account.lifetime_points : null;
  if (accountBalance === null) throw new SquareError("provider");
  const retryHints = [eventRead.retryAfterSeconds, rewardRead.retryAfterSeconds,
    "retryAfterSeconds" in promotionRead ? promotionRead.retryAfterSeconds : null]
    .filter((value): value is number => typeof value === "number");
  const degraded = eventRead.status !== "available" || rewardRead.status !== "available"
    || promotionRead.status === "temporarily_unavailable"
    || availableRewardTiers.some((tier) => tier.definitionStatus === "temporarily_unavailable");
  return {
    source: "square",
    loyaltyAccountId: account.id,
    // Seller identity the snapshot was read from; never sent to members.
    seller: { merchantId, generation, programId },
    syncedAt: new Date().toISOString(),
    customer: {
      name: customer.name,
      profileStatus: customer.profileStatus,
      phoneLastFour: phone.slice(-4),
    },
    account: {
      balance: accountBalance,
      lifetimePoints,
      expiringPointDeadlines: Array.isArray(account.expiring_point_deadlines)
        ? account.expiring_point_deadlines.map((deadline: any) => ({
          expiresAt: safeText(deadline.expires_at, 40),
          points: Number.isSafeInteger(deadline.points) ? deadline.points : null,
        }))
        : [],
    },
    program: {
      id: programId,
      status: verified.loyalty.status,
      locationIds: verified.loyalty.locationIds,
      selectedLocations: selectedLocationIds.map((id) => ({ id, name: locationName.get(id) ?? id })),
      accrualRules: rulesWithTargetNames,
      rewardTiers: availableRewardTiers,
      promotions: promotionRead.rows,
      promotionsStatus: promotionRead.status,
      terminology: verified.loyalty.terminology,
      expirationPolicy: verified.loyalty.expirationPolicy,
    },
    availableRewards: rewards.filter((reward) => reward.status === "ISSUED"),
    rewardHistory: rewards,
    rewardsStatus: rewardRead.status,
    activity,
    activityHasMore,
    activityStatus: eventRead.status,
    dataStatus: degraded ? "partial" as const : "complete" as const,
    retryAfterSeconds: retryHints.length ? Math.max(...retryHints) : degraded ? SQUARE_DEFAULT_RETRY_AFTER_SECONDS : null,
    purchases: {
      status: purchasesStatus,
      orders: purchaseResults.sort((a, b) =>
        Date.parse(String(b.createdAt ?? "")) - Date.parse(String(a.createdAt ?? ""))),
    },
    notes: [
      "Balance is Square's program-wide balance; displayed activity and purchases are limited to the selected Tenvo location.",
      "Tenvo does not earn, adjust, issue, or redeem Square points. Use Square Restaurants Actions > Rewards at the register.",
      "Payment/refund state is not read because PAYMENTS_READ is not granted; Square loyalty adjustments appear when Square records them.",
    ],
  };
}
