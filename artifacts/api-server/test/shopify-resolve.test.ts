import { afterEach, describe, expect, it, vi } from "vitest";
// The module imports the db pool, which needs a URL to load; these tests never touch the database.
vi.hoisted(() => { process.env.DATABASE_URL ??= "postgres://unused@127.0.0.1:1/unused"; });
import { resolveShop, setShopifyFetchForTests, setShopifyLookupForTests, ShopifyError } from "../src/server/shopify-connection";

// A fake Shopify: custom domains redirect /admin to their myshopify store; unknown handles 404.
const stores = new Set(["v2cup1-nn"]);
const domains: Record<string, string> = { "wewantcoldbeer.com": "v2cup1-nn", "www.wewantcoldbeer.com": "v2cup1-nn" };
function fakeShopify() {
  const seen: string[] = [];
  setShopifyFetchForTests(async (url) => {
    seen.push(url);
    const u = new URL(url);
    const handle = domains[u.hostname];
    if (handle && u.pathname === "/admin") return new Response(null, { status: 301, headers: { location: `https://${handle}.myshopify.com/admin` } });
    const m = u.hostname.match(/^(.+)\.myshopify\.com$/);
    if (m) return new Response("", { status: stores.has(m[1]) ? 200 : 404 });
    return new Response("", { status: 200 }); // a website that isn't on Shopify
  });
  setShopifyLookupForTests(async (host) => host === "intranet.example.com" ? ["10.0.0.5"] : host === "nowhere.example" ? [] : ["23.227.38.65"]);
  return seen;
}
const reason = (p: Promise<unknown>) => p.then(() => "resolved", (e) => e instanceof ShopifyError ? e.reason : String(e));

describe("resolveShop", () => {
  afterEach(() => { setShopifyFetchForTests(); setShopifyLookupForTests(); });

  it("follows a custom domain to the store's myshopify address", async () => {
    fakeShopify();
    expect(await resolveShop("wewantcoldbeer.com")).toBe("v2cup1-nn.myshopify.com");
    expect(await resolveShop("https://www.WeWantColdBeer.com/collections/all")).toBe("v2cup1-nn.myshopify.com");
  });

  it("accepts the myshopify address or handle directly", async () => {
    fakeShopify();
    expect(await resolveShop("v2cup1-nn.myshopify.com")).toBe("v2cup1-nn.myshopify.com");
    expect(await resolveShop("v2cup1-nn")).toBe("v2cup1-nn.myshopify.com");
  });

  it("catches a handle that isn't a store instead of sending the owner to Shopify's unavailable page", async () => {
    fakeShopify();
    expect(await reason(resolveShop("wewantcoldbeer"))).toBe("shop_not_found");
  });

  it("rejects websites that aren't Shopify stores and addresses that don't resolve", async () => {
    fakeShopify();
    expect(await reason(resolveShop("example.org"))).toBe("shop_not_found");
    expect(await reason(resolveShop("nowhere.example"))).toBe("shop_not_found");
  });

  it("never probes private networks or raw IPs", async () => {
    const seen = fakeShopify();
    expect(await reason(resolveShop("intranet.example.com"))).toBe("invalid_shop");
    expect(await reason(resolveShop("http://127.0.0.1/admin"))).toBe("invalid_shop");
    expect(seen.some((u) => u.includes("intranet") || u.includes("127.0.0.1"))).toBe(false);
  });
});
