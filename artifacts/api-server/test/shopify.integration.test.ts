// Shopify store connection against a fake Shopify. Runs only inside the disposable sandbox database.
import { createHmac, randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import bcrypt from "bcryptjs";
import { pool } from "@workspace/db";
import app from "../src/app";
import { ensureShopify, setShopifyFetchForTests } from "../src/server/shopify-connection";

describe.runIf(process.env.CBT_TEST_DATABASE === "true")("Shopify store connection", () => {
  const suffix = randomUUID().slice(0, 8), password = "Synthetic-Shopify-2026", secret = "test-shopify-secret";
  const shop = `synthetic-${suffix}.myshopify.com`;
  let owner: ReturnType<typeof request.agent>, other: ReturnType<typeof request.agent>, tenant = "";
  const sign = (q: Record<string, string>) => createHmac("sha256", secret).update(Object.keys(q).sort().map((k) => `${k}=${q[k]}`).join("&")).digest("hex");
  const now = Date.now();
  const orders = [
    { name: "#1003", createdAt: new Date(now - 864e5).toISOString(), cancelledAt: null, displayFinancialStatus: "PAID", currentTotalPriceSet: { shopMoney: { amount: "40.00", currencyCode: "USD" } }, lineItems: { nodes: [{ title: "Cold Beer Hat", currentQuantity: 2, originalTotalSet: { shopMoney: { amount: "40.00" } } }] } },
    { name: "#1002", createdAt: new Date(now - 2 * 864e5).toISOString(), cancelledAt: null, displayFinancialStatus: "PAID", currentTotalPriceSet: { shopMoney: { amount: "25.50", currencyCode: "USD" } }, lineItems: { nodes: [{ title: "Koozie", currentQuantity: 3, originalTotalSet: { shopMoney: { amount: "25.50" } } }] } },
    { name: "#1001", createdAt: new Date(now - 3 * 864e5).toISOString(), cancelledAt: new Date().toISOString(), displayFinancialStatus: "VOIDED", currentTotalPriceSet: { shopMoney: { amount: "99.00", currencyCode: "USD" } }, lineItems: { nodes: [] } },
  ];
  let tokenRequests = 0;
  beforeAll(async () => {
    Object.assign(process.env, { SHOPIFY_CLIENT_ID: "test-client", SHOPIFY_CLIENT_SECRET: secret, SHOPIFY_TOKEN_KEY: "a".repeat(64) });
    await ensureShopify();
    setShopifyFetchForTests(async (url, init) => {
      const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
      if (url.endsWith("/admin/oauth/access_token")) { tokenRequests++; return json({ access_token: "shpat_synthetic_token", scope: "read_orders,read_products" }); }
      const body = JSON.parse(String(init?.body ?? "{}"));
      if ((init?.headers as Record<string, string>)?.["X-Shopify-Access-Token"] !== "shpat_synthetic_token") return json({}, 401);
      if (body.query.includes("shop {")) return json({ data: { shop: { name: "Synthetic Store", currencyCode: "USD" } } });
      if (body.query.includes("webhookSubscriptionCreate")) return json({ data: { webhookSubscriptionCreate: { userErrors: [] } } });
      if (body.query.includes("productsCount")) return json({ data: { productsCount: { count: 12 } } });
      if (body.query.includes("orders(")) return json({ data: { orders: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: orders } } });
      return json({ errors: ["unexpected"] });
    });
    const hash = await bcrypt.hash(password, 10);
    tenant = (await pool.query("INSERT INTO tenants(slug,name) VALUES($1,'Synthetic Shopify business') RETURNING id", ["shop-" + suffix])).rows[0].id;
    const otherTenant = (await pool.query("INSERT INTO tenants(slug,name) VALUES($1,'Synthetic other business') RETURNING id", ["shop-other-" + suffix])).rows[0].id;
    await pool.query("INSERT INTO staff_users(tenant_id,email,name,role,password_hash) VALUES($1,$2,'Owner','owner',$4),($3,$5,'Other owner','owner',$4)",
      [tenant, `shop-owner-${suffix}@example.test`, otherTenant, hash, `shop-other-${suffix}@example.test`]);
    owner = request.agent(app); other = request.agent(app);
    await owner.post("/api/staff/login").send({ email: `shop-owner-${suffix}@example.test`, password }).expect(200);
    await other.post("/api/staff/login").send({ email: `shop-other-${suffix}@example.test`, password }).expect(200);
  });

  it("connects a store with OAuth and keeps only an encrypted token", async () => {
    expect((await owner.get("/api/admin/shopify").expect(200)).body).toMatchObject({ available: true, status: "disconnected", shop: null });
    await owner.post("/api/admin/shopify/connect").send({ shop: "not a store!" }).expect(400);
    const { authorizationUrl } = (await owner.post("/api/admin/shopify/connect").send({ shop: shop.replace(".myshopify.com", "") }).expect(200)).body;
    const url = new URL(authorizationUrl);
    expect(url.origin + url.pathname).toBe(`https://${shop}/admin/oauth/authorize`);
    expect(url.searchParams.get("scope")).toBe("read_orders,read_products");
    const state = url.searchParams.get("state")!;
    const q = { code: "synthetic-code", host: "abc", shop, state, timestamp: String(Math.floor(now / 1000)) };
    // A tampered signature never reaches Shopify.
    expect((await owner.get("/api/admin/shopify/callback").query({ ...q, hmac: "0".repeat(64) }).expect(303)).headers.location).toContain("shopify=invalid_hmac");
    expect(tokenRequests).toBe(0);
    expect((await owner.get("/api/admin/shopify/callback").query({ ...q, hmac: sign(q) }).expect(303)).headers.location).toContain("shopify=connected");
    expect((await owner.get("/api/admin/shopify").expect(200)).body).toMatchObject({ status: "connected", shop, shopName: "Synthetic Store", currency: "USD" });
    const row = (await pool.query("SELECT token_ciphertext FROM tenant_shopify_connections WHERE tenant_id=$1", [tenant])).rows[0];
    expect(row.token_ciphertext).toMatch(/^v1\./); expect(row.token_ciphertext).not.toContain("shpat_");
    // The same state can't be used twice.
    expect((await owner.get("/api/admin/shopify/callback").query({ ...q, hmac: sign(q) }).expect(303)).headers.location).toContain("shopify=invalid_state");
  });

  it("reports store KPIs, leaving out cancelled orders", async () => {
    const k = (await owner.get("/api/admin/shopify/kpis?days=7&refresh=1").expect(200)).body;
    expect(k).toMatchObject({ days: 7, sales: 65.5, orders: 2, averageOrder: 32.75, units: 5, productCount: 12, currency: "USD" });
    expect(k.topProducts[0]).toEqual({ title: "Cold Beer Hat", units: 2, sales: 40 });
    expect(k.daily.length).toBeGreaterThanOrEqual(7);
    expect(k.recentOrders).toHaveLength(3);
    // Another business has no store and never sees this one's.
    await other.get("/api/admin/shopify/kpis").expect(409);
  });

  it("disconnects when Shopify reports the app was uninstalled, and only with a valid signature", async () => {
    const raw = JSON.stringify({ id: 1 }), body = Buffer.from(raw);
    await request(app).post("/api/shopify/webhooks").set("Content-Type", "application/json").set("X-Shopify-Topic", "app/uninstalled").set("X-Shopify-Shop-Domain", shop).set("X-Shopify-Hmac-Sha256", "bad").send(raw).expect(401);
    expect((await owner.get("/api/admin/shopify").expect(200)).body.status).toBe("connected");
    const sig = createHmac("sha256", secret).update(body).digest("base64");
    await request(app).post("/api/shopify/webhooks").set("Content-Type", "application/json").set("X-Shopify-Topic", "app/uninstalled").set("X-Shopify-Shop-Domain", shop).set("X-Shopify-Hmac-Sha256", sig).send(raw).expect(200);
    expect((await owner.get("/api/admin/shopify").expect(200)).body).toMatchObject({ status: "revoked", shop: null });
    await owner.get("/api/admin/shopify/kpis").expect(409);
  });
});
