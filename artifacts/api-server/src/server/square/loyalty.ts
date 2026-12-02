import { pool } from "@workspace/db";
import { normalizeMemberPhone } from "../member-auth";
import { configured, decrypt, squareJson, verifiedSeller, SquareError, SQUARE_DEFAULT_RETRY_AFTER_SECONDS, type SquareConfig, type SquareEnvironment } from "./provider";
import { readConfirmedBalance, type ConfirmedBalance } from "./balance-store";
import { VersionedCache } from "./read-cache";
import { programWebhookCursor } from "./webhooks";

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


/** Runs `work` over `items` with at most `limit` Square calls in flight. */
async function mapLimit<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]);
    }
  }));
  return results;
}

const isTransient = (error: unknown) =>
  error instanceof SquareError && (error.reason === "rate_limited" || error.reason === "provider");
const retryHint = (error: unknown) =>
  error instanceof SquareError && error.reason === "rate_limited" ? error.retryAfterSeconds : null;

export const PROGRAM_DETAILS_TTL_MS = 10 * 60_000;
export const ACCOUNT_DETAILS_TTL_MS = 30_000;
const ACCOUNT_ORDER_LIMIT = 5;

type ProgramDetails = {
  program: Record<string, any>;
  locationNames: [string, string][];
  syncedAt: string;
  degraded: boolean;
  retryAfterSeconds: number | null;
};
const programCache = new VersionedCache<ProgramDetails>(100);

/**
 * Program configuration (rules, reward tiers and definitions, promotions,
 * location names). Shared by every member of the seller and reused for up to
 * 10 minutes, or until a program- or restaurant-scope notification arrives.
 */
async function loadProgramDetails(tenantId: string, environment: SquareEnvironment, core: ConfirmedBalance): Promise<ProgramDetails> {
  const { config, token, permissions, selectedLocationIds, verified, programId } =
    await connectedSeller(tenantId, environment, { merchantId: core.seller.merchantId, generation: core.seller.generation });
  if (programId !== core.seller.programId) throw new SquareError("program_unavailable");
  const tierRows = verified.loyalty.rewardTiers as ProviderRow[];
  const accrualRules = verified.loyalty.accrualRules as ProviderRow[];
  const targetIdFor = (rule: ProviderRow) => rule.accrualType === "ITEM_VARIATION" ? rule.itemVariationData?.itemVariationId
    : rule.accrualType === "CATEGORY" ? rule.categoryData?.categoryId : null;
  const accrualTargetIds = [...new Set(accrualRules.flatMap((rule) => {
    const id = targetIdFor(rule);
    return typeof id === "string" ? [id] : [];
  }))];
  const accrualTargetNames = permissions.includes("ITEMS_READ")
    ? new Map(await mapLimit(accrualTargetIds, 2, async (id) => [id, await readAccrualTargetName(config, token, id)] as const))
    : new Map<string, string | null>();
  const rewardDefinitions = permissions.includes("ITEMS_READ")
    ? await mapLimit(tierRows, 2, (tier) => readRewardDefinition(config, token, tier))
    : tierRows.map(() => ({ status: "permission_missing", detail: null }));
  let promotionsStatus = "available";
  let promotionsRetry: number | null = null;
  let promotions: ProviderRow[] = [];
  try {
    promotions = await readPromotions(config, token, programId);
  } catch (error) {
    if (!(error instanceof SquareError) || error.reason === "authorization") throw error;
    promotionsStatus = error.reason === "permissions" ? "permission_missing" : "temporarily_unavailable";
    promotionsRetry = retryHint(error);
  }
  const rewardTiers = tierRows.map((tier, index) => ({
    id: safeText(tier.id, 192) ?? "",
    name: safeText(tier.name) ?? "Square reward",
    points: Number.isSafeInteger(tier.points) ? tier.points : null,
    definitionStatus: rewardDefinitions[index]?.status ?? "unavailable",
    definition: rewardDefinitions[index]?.detail ?? null,
    legacyDefinition: tier.legacyDefinition ?? null,
  }));
  const locationNames = verified.locations.map((location) => [location.id, safeText(location.name) ?? location.id] as [string, string]);
  const names = new Map(locationNames);
  const degraded = promotionsStatus === "temporarily_unavailable"
    || rewardTiers.some((tier) => tier.definitionStatus === "temporarily_unavailable");
  const syncedAt = new Date().toISOString();
  return {
    program: {
      id: programId,
      status: verified.loyalty.status,
      locationIds: verified.loyalty.locationIds,
      selectedLocations: selectedLocationIds.map((id) => ({ id, name: names.get(id) ?? id })),
      accrualRules: accrualRules.map((rule) => {
        const id = targetIdFor(rule);
        return { ...rule, targetName: typeof id === "string" ? accrualTargetNames.get(id) ?? null : null };
      }),
      rewardTiers,
      promotions,
      promotionsStatus,
      terminology: verified.loyalty.terminology,
      expirationPolicy: verified.loyalty.expirationPolicy,
      detailsStatus: "available",
      detailsSyncedAt: syncedAt,
    },
    locationNames,
    syncedAt,
    degraded,
    retryAfterSeconds: promotionsRetry,
  };
}

async function programDetails(tenantId: string, environment: SquareEnvironment, core: ConfirmedBalance): Promise<ProgramDetails> {
  const key = `${environment}|${tenantId}|${core.seller.merchantId}|${core.seller.generation}|${core.seller.programId}|${core.selectedLocationIds.join(",")}`;
  const version = (await programWebhookCursor(tenantId, environment, core.seller.merchantId)).toString();
  const prior = programCache.peek(key);
  // While the balance itself is stale (Square throttled), do not start new program reads.
  if (core.freshness === "stale" && prior) return withDetailsStatus(prior.value, prior.version === version ? "available" : "stale");
  if (core.freshness !== "stale") {
    try {
      return (await programCache.read(key, version, () => loadProgramDetails(tenantId, environment, core),
        (value) => value.degraded ? Math.max(5, value.retryAfterSeconds ?? SQUARE_DEFAULT_RETRY_AFTER_SECONDS) * 1000
          : PROGRAM_DETAILS_TTL_MS)).value;
    } catch (error) {
      if (!isTransient(error)) throw error;
      if (prior) return withDetailsStatus(prior.value, "stale", retryHint(error));
      return unavailableProgram(core, retryHint(error));
    }
  }
  return unavailableProgram(core, core.retryAfterSeconds);
}

function withDetailsStatus(details: ProgramDetails, status: "available" | "stale", retryAfterSeconds?: number | null): ProgramDetails {
  if (status === "available") return details;
  return {
    ...details,
    program: { ...details.program, detailsStatus: "stale" },
    degraded: true,
    retryAfterSeconds: retryAfterSeconds ?? details.retryAfterSeconds,
  };
}

function unavailableProgram(core: ConfirmedBalance, retryAfterSeconds: number | null): ProgramDetails {
  return {
    program: {
      id: core.seller.programId,
      status: null,
      locationIds: [],
      selectedLocations: core.selectedLocationIds.map((id) => ({ id, name: null })),
      accrualRules: [],
      rewardTiers: [],
      promotions: [],
      promotionsStatus: "temporarily_unavailable",
      terminology: null,
      expirationPolicy: null,
      detailsStatus: "temporarily_unavailable",
      detailsSyncedAt: null,
    },
    locationNames: [],
    syncedAt: "",
    degraded: true,
    retryAfterSeconds,
  };
}

type AccountDetails = {
  events: { rows: ProviderRow[]; hasMore: boolean };
  eventsStatus: SquareSectionStatus;
  rewards: ProviderRow[];
  rewardsStatus: SquareSectionStatus;
  customer: { name: string | null; profileStatus: string };
  purchasesStatus: string;
  orders: ProviderRow[];
  retryAfterSeconds: number | null;
  degraded: boolean;
};
const accountCache = new VersionedCache<AccountDetails>(500);

function pendingAccountDetails(audience: SquareReadAudience, retryAfterSeconds: number | null): AccountDetails {
  return {
    events: { rows: [], hasMore: false },
    eventsStatus: "temporarily_unavailable",
    rewards: [],
    rewardsStatus: "temporarily_unavailable",
    customer: { name: null, profileStatus: audience === "member" ? "not_requested" : "temporarily_unavailable" },
    purchasesStatus: audience === "member" ? "not_requested" : "temporarily_unavailable",
    orders: [],
    retryAfterSeconds,
    degraded: true,
  };
}

/**
 * History, rewards and (for owners) the customer profile and linked orders.
 * Read only after the balance is confirmed, one Square call at a time (orders:
 * two at a time, at most five), and never while the balance itself is stale.
 */
async function loadAccountDetails(
  tenantId: string,
  environment: SquareEnvironment,
  audience: SquareReadAudience,
  core: ConfirmedBalance,
): Promise<AccountDetails> {
  const { config, token, permissions } =
    await connectedSeller(tenantId, environment, { merchantId: core.seller.merchantId, generation: core.seller.generation });
  const accountId = core.account.id;
  const emptyPage = { rows: [] as ProviderRow[], hasMore: false };
  // Issued rewards matter more to the member than history, so they are read first.
  const rewardRead = await optionalSection(() => pagedSearch(config, token, "/v2/loyalty/rewards/search", {
    loyalty_account_id: accountId,
  }, "rewards", 3), emptyPage);
  const eventRead = await optionalSection(() => pagedSearch(config, token, "/v2/loyalty/events/search", {
    filter: { loyalty_account_filter: { loyalty_account_id: accountId } },
  }, "events", audience === "member" ? 2 : 4), emptyPage);

  const customerId = core.account.customerId;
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
      if (error instanceof SquareError && error.reason === "authorization") throw error;
      customer.profileStatus = error instanceof SquareError && error.reason === "permissions"
        ? "permission_missing"
        : error instanceof SquareError && error.reason === "not_found" ? "not_found" : "temporarily_unavailable";
    }
  }

  let purchasesStatus = audience === "member" ? "not_requested"
    : permissions.includes("ORDERS_READ") ? "available" : "permission_missing";
  const orders: ProviderRow[] = [];
  if (audience === "owner" && permissions.includes("ORDERS_READ")) {
    const linkedOrderIds = [...new Set([
      ...eventRead.value.rows.map(orderIdFor),
      ...rewardRead.value.rows.filter((reward) => reward?.status === "ISSUED")
        .map((reward) => safeText(reward.order_id, 192)),
    ].filter((id): id is string => !!id))].slice(0, ACCOUNT_ORDER_LIMIT);
    const results = await mapLimit(linkedOrderIds, 2, (id) =>
      squareJson(config, `/v2/orders/${encodeURIComponent(id)}`, token)
        .then((value) => ({ ok: true as const, value }), (reason) => ({ ok: false as const, reason })));
    for (const result of results) {
      if (result.ok) { orders.push(result.value.order); continue; }
      const reason = result.reason instanceof SquareError ? result.reason.reason : null;
      if (reason === "authorization") throw result.reason;
      if (reason === "permissions") purchasesStatus = "permission_missing";
      else if (reason !== "not_found" && purchasesStatus !== "permission_missing") purchasesStatus = "partial";
    }
  }
  const hints = [eventRead.retryAfterSeconds, rewardRead.retryAfterSeconds]
    .filter((value): value is number => typeof value === "number");
  const degraded = eventRead.status !== "available" || rewardRead.status !== "available"
    || customer.profileStatus === "temporarily_unavailable" || purchasesStatus === "partial";
  return {
    events: eventRead.value,
    eventsStatus: eventRead.status,
    rewards: rewardRead.value.rows,
    rewardsStatus: rewardRead.status,
    customer,
    purchasesStatus,
    orders,
    retryAfterSeconds: hints.length ? Math.max(...hints) : null,
    degraded,
  };
}

async function accountDetails(
  tenantId: string,
  environment: SquareEnvironment,
  audience: SquareReadAudience,
  core: ConfirmedBalance,
): Promise<AccountDetails> {
  const key = `${environment}|${tenantId}|${core.seller.merchantId}|${core.seller.generation}|${core.seller.programId}|${core.account.id}|${audience}|${core.selectedLocationIds.join(",")}`;
  const version = core.cursor.toString();
  const prior = accountCache.peek(key);
  if (core.freshness === "stale") {
    // Square is throttled: reuse details that match the balance shown, otherwise mark them pending.
    return prior && prior.version === version ? prior.value : pendingAccountDetails(audience, core.retryAfterSeconds);
  }
  try {
    return (await accountCache.read(key, version, () => loadAccountDetails(tenantId, environment, audience, core),
      (value) => value.degraded ? Math.max(5, value.retryAfterSeconds ?? SQUARE_DEFAULT_RETRY_AFTER_SECONDS) * 1000
        : ACCOUNT_DETAILS_TTL_MS)).value;
  } catch (error) {
    if (!isTransient(error)) throw error;
    return prior && prior.version === version ? prior.value : pendingAccountDetails(audience, retryHint(error));
  }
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

  // 1. The confirmed balance first, alone; optional data can never block or replace it.
  const core = await readConfirmedBalance(tenantId, environment, phone, options.seller);
  // 2. Program configuration (usually reused). 3. Account history and extras.
  const programRead = await programDetails(tenantId, environment, core);
  const details = await accountDetails(tenantId, environment, audience, core);
  const { selectedLocationIds, account } = core;
  const locationName = new Map(programRead.locationNames);

  const seenEventIds = new Set<string>();
  const filteredActivity = details.events.rows
    .filter((event) => event.loyalty_account_id === account.id && typeof event.id === "string")
    .filter((event) => !seenEventIds.has(event.id) && !!seenEventIds.add(event.id))
    .map(activityDto)
    .filter((event) => !event.locationId || selectedLocationIds.includes(event.locationId))
    .sort((a, b) => Date.parse(b.createdAt ?? "") - Date.parse(a.createdAt ?? ""));
  const activityHasMore = details.eventsStatus === "available" && (details.events.hasMore || filteredActivity.length > 30);
  const activity = filteredActivity.slice(0, 30);

  const rewardsById = new Map<string, ProviderRow>();
  for (const reward of details.rewards) {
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

  const purchaseResults: ProviderRow[] = [];
  for (const order of details.orders) {
    if (!order || typeof order.id !== "string" || !selectedLocationIds.includes(order.location_id)
      || (order.customer_id && account.customerId && order.customer_id !== account.customerId)) continue;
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

  const retryHints = [core.retryAfterSeconds, details.retryAfterSeconds, programRead.retryAfterSeconds]
    .filter((value): value is number => typeof value === "number");
  const degraded = details.degraded || programRead.degraded;
  return {
    source: "square",
    loyaltyAccountId: account.id,
    // Seller identity the snapshot was read from; never sent to members.
    seller: core.seller,
    // When Square last confirmed this balance (older than now when cached or stale).
    syncedAt: core.confirmedAt.toISOString(),
    freshness: core.freshness,
    eventCursor: core.cursor.toString(),
    customer: {
      name: details.customer.name,
      profileStatus: details.customer.profileStatus,
      phoneLastFour: phone.slice(-4),
    },
    account: {
      balance: account.balance,
      lifetimePoints: account.lifetimePoints,
      expiringPointDeadlines: account.expiringPointDeadlines,
    },
    program: programRead.program,
    availableRewards: rewards.filter((reward) => reward.status === "ISSUED"),
    rewardHistory: rewards,
    rewardsStatus: details.rewardsStatus,
    activity,
    activityHasMore,
    activityStatus: details.eventsStatus,
    dataStatus: degraded ? "partial" as const : "complete" as const,
    retryAfterSeconds: retryHints.length ? Math.max(...retryHints)
      : degraded || core.freshness === "stale" ? SQUARE_DEFAULT_RETRY_AFTER_SECONDS : null,
    purchases: {
      status: details.purchasesStatus,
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
