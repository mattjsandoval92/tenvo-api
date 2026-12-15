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
  const catalog = [
    { id: "gid://shopify/Product/11", handle: "cold-beer-hat", title: "Cold Beer Hat", productType: "Hats", onlineStoreUrl: "https://shop.example.test/products/cold-beer-hat",
      featuredImage: { url: "https://cdn.example.test/hat.jpg" }, images: { nodes: [{ url: "https://cdn.example.test/hat.jpg" }] }, options: [{ name: "Color", values: ["Navy", "Sand"] }],
      variants: { nodes: [
        { id: "gid://shopify/ProductVariant/101", title: "Navy", price: "30.00", compareAtPrice: "35.00", availableForSale: true, selectedOptions: [{ name: "Color", value: "Navy" }], image: null },
        { id: "gid://shopify/ProductVariant/102", title: "Sand", price: "28.00", compareAtPrice: null, availableForSale: false, selectedOptions: [{ name: "Color", value: "Sand" }], image: null },
      ] } },
    { id: "gid://shopify/Product/12", handle: "koozie", title: "Koozie", productType: "", onlineStoreUrl: "https://shop.example.test/products/koozie",
      featuredImage: null, images: { nodes: [] }, options: [{ name: "Title", values: ["Default Title"] }],
      variants: { nodes: [{ id: "gid://shopify/ProductVariant/201", title: "Default Title", price: "8.50", compareAtPrice: null, availableForSale: false, selectedOptions: [{ name: "Title", value: "Default Title" }], image: null }] } },
    // Not on the Online Store: never listed in the app.
    { id: "gid://shopify/Product/13", handle: "wholesale", title: "Wholesale case", productType: "", onlineStoreUrl: null, featuredImage: null, images: { nodes: [] }, options: [], variants: { nodes: [] } },
  ];
  let tokenRequests = 0, live = "shpat_synthetic_token";
  const grants: URLSearchParams[] = [];
  beforeAll(async () => {
    Object.assign(process.env, { SHOPIFY_CLIENT_ID: "test-client", SHOPIFY_CLIENT_SECRET: secret, SHOPIFY_TOKEN_KEY: "a".repeat(64) });
    await ensureShopify();
    setShopifyFetchForTests(async (url, init) => {
      const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
      if (url.endsWith("/admin/oauth/access_token")) {
        // Shopify's token endpoint is form-encoded and issues hour-long tokens with a rotating refresh token.
        tokenRequests++; const p = new URLSearchParams(String(init?.body ?? "")); grants.push(p);
        if (p.get("grant_type") === "refresh_token" && p.get("refresh_token") !== "shprt_1") return json({ error: "invalid_request" }, 401);
        live = p.get("grant_type") ? `shpat_${p.get("grant_type") === "refresh_token" ? "refreshed" : "exchanged"}` : "shpat_synthetic_token";
        return json({ access_token: live, scope: "read_orders,read_products", expires_in: 3600, refresh_token: p.get("grant_type") === "refresh_token" ? "shprt_2" : "shprt_1", refresh_token_expires_in: 7776000 });
      }
      const body = JSON.parse(String(init?.body ?? "{}"));
      if ((init?.headers as Record<string, string>)?.["X-Shopify-Access-Token"] !== live) return json({}, 403);
      if (body.query.includes("products(")) return json({ data: { shop: { name: "Synthetic Store", currencyCode: "USD", primaryDomain: { url: "https://shop.example.test" } }, products: { nodes: catalog } } });
      if (body.query.includes("productsCount")) return json({ data: { productsCount: { count: 12 }, shop: { name: "Synthetic Store", currencyCode: "USD" } } });
      if (body.query.includes("shop {")) return json({ data: { shop: { name: "Synthetic Store", currencyCode: "USD" } } });
      if (body.query.includes("webhookSubscriptionCreate")) return json({ data: { webhookSubscriptionCreate: { userErrors: [] } } });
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
    const row = (await pool.query("SELECT token_ciphertext,refresh_ciphertext,token_expires_at FROM tenant_shopify_connections WHERE tenant_id=$1", [tenant])).rows[0];
    expect(row.token_ciphertext).toMatch(/^v1\./); expect(row.token_ciphertext).not.toContain("shpat_");
    expect(row.refresh_ciphertext).toMatch(/^v1\./); expect(row.refresh_ciphertext).not.toContain("shprt_");
    // Asked Shopify for an expiring token, form-encoded.
    expect(grants[0].get("expiring")).toBe("1"); expect(grants[0].get("code")).toBe("synthetic-code");
    expect(new Date(row.token_expires_at).getTime()).toBeGreaterThan(Date.now() + 50 * 60 * 1000);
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

  it("refreshes an expired access token with the rotating refresh token", async () => {
    await pool.query("UPDATE tenant_shopify_connections SET token_expires_at=now() - interval '1 minute' WHERE tenant_id=$1", [tenant]);
    const before = grants.length;
    await owner.get("/api/admin/shopify/kpis?days=7&refresh=1").expect(200);
    expect(grants.slice(before).map((g) => [g.get("grant_type"), g.get("refresh_token")])).toEqual([["refresh_token", "shprt_1"]]);
    // A fresh token is reused, not refreshed again.
    await owner.get("/api/admin/shopify/kpis?days=30&refresh=1").expect(200);
    expect(grants.length).toBe(before + 1);
  });

  it("swaps a token saved before expiring tokens once, and recovers a connection marked as an error", async () => {
    // As saved by the old code: no expiry, no refresh token, and the KPIs page had marked it an error.
    await pool.query("UPDATE tenant_shopify_connections SET refresh_ciphertext=NULL, token_expires_at=NULL, refresh_expires_at=NULL, status='error' WHERE tenant_id=$1", [tenant]);
    const before = grants.length;
    await request(app).get(`/api/public/shop-${suffix}/shop`).expect(200);
    const g = grants.slice(before);
    expect(g).toHaveLength(1);
    expect(g[0].get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:token-exchange");
    expect(g[0].get("subject_token_type")).toBe("urn:shopify:params:oauth:token-type:offline-access-token");
    expect(g[0].get("requested_token_type")).toBe("urn:shopify:params:oauth:token-type:offline-access-token");
    expect(g[0].get("expiring")).toBe("1");
    expect((await owner.get("/api/admin/shopify").expect(200)).body.status).toBe("connected");
    const row = (await pool.query("SELECT refresh_ciphertext,token_expires_at FROM tenant_shopify_connections WHERE tenant_id=$1", [tenant])).rows[0];
    expect(row.refresh_ciphertext).toMatch(/^v1\./); expect(row.token_expires_at).not.toBeNull();
  });

  it("saves the store's real name once Shopify answers, if connect couldn't read it", async () => {
    await pool.query("UPDATE tenant_shopify_connections SET shop_name=shop WHERE tenant_id=$1", [tenant]);
    expect((await owner.get("/api/admin/shopify").expect(200)).body.shopName).toBe(shop);
    await owner.get("/api/admin/shopify/kpis?days=7&refresh=1").expect(200);
    expect((await owner.get("/api/admin/shopify").expect(200)).body.shopName).toBe("Synthetic Store");
  });

  it("lists the store's online products for the app, publicly and without the token", async () => {
    const res = await request(app).get(`/api/public/shop-${suffix}/shop`).expect(200);
    expect(res.headers["access-control-allow-origin"]).toBe("*");
    expect(JSON.stringify(res.body)).not.toContain("shpat_");
    expect(res.body.shop).toEqual({ name: "Synthetic Store", currency: "USD", storeUrl: "https://shop.example.test", cartUrl: "https://shop.example.test/cart/" });
    expect(res.body.products.map((p: any) => p.title)).toEqual(["Cold Beer Hat", "Koozie"]);
    const [hat, koozie] = res.body.products;
    expect(hat).toMatchObject({ id: "11", price: 28, available: true, options: [{ name: "Color", values: ["Navy", "Sand"] }] });
    expect(hat.variants).toEqual([
      expect.objectContaining({ id: "101", price: 30, compareAtPrice: 35, available: true, options: { Color: "Navy" } }),
      expect.objectContaining({ id: "102", price: 28, available: false }),
    ]);
    expect(koozie).toMatchObject({ available: false, options: [], image: null });
    await request(app).get(`/api/public/shop-other-${suffix}/shop`).expect(404);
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
  it("stops listing the shop once the store is disconnected", async () => {
    await request(app).get(`/api/public/shop-${suffix}/shop`).expect(404);
  });
});
