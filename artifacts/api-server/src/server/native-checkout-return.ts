// Navigation only: these URLs never confer authentication or paid status.
export function isAllowedNativeReturn(value: unknown): value is string {
 if(typeof value !== "string" || value.length > 500) return false;
 const release = "hammer-rewards://checkout-return";
 if(value === release) return true;
 if(process.env.NODE_ENV === "production" || process.env.STRIPE_BILLING_TEST_MODE !== "true") return false;
 // Dedicated simulator builds may return only within the pinned synthetic database.
 if(value === "hammer-rewards-e2e://checkout-return" && process.env.REPLIT_DEPLOYMENT !== "1") {
  try { return new URL(process.env.DATABASE_URL || "").pathname === "/tenvo_club_test_6a5b22e9f27a4252aa0747f77b9a5bdb"; } catch { return false; }
 }
 const configured = process.env.TENVO_NATIVE_PREVIEW_RETURN_URL;
 if(!configured || value !== configured) return false;
 try { const u=new URL(value); return ["exp:","exps:"].includes(u.protocol) && !u.username && !u.password && !u.search && !u.hash && u.pathname === "/--/checkout-return"; } catch { return false; }
}
export function nativeReturnPage(appUrl: string, cancelled: boolean): string {
 const u=new URL(appUrl); u.searchParams.set("checkout",cancelled?"cancelled":"return");
 const href=u.href.replace(/&/g,"&amp;").replace(/"/g,"&quot;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Return to Hammer Burger</title><style>body{margin:0;background:#111;color:#fff;font:17px/1.5 system-ui,sans-serif;min-height:100vh;display:grid;place-items:center}main{max-width:420px;padding:28px}h1{font-size:32px;line-height:1.1}a{display:block;background:#f1d123;color:#111;text-align:center;padding:16px;border-radius:2px;text-decoration:none;font-weight:700;margin:24px 0}small{color:#bbb}</style></head><body><main><h1>BACK TO HAMMER BURGER</h1><p>'+(cancelled?'Checkout was closed. Return to your app to see your membership.':'Return to your app to check payment confirmation and view your member card.')+'</p><a href="'+href+'">Open app</a><small>If the app does not open, close this window and return to it manually. Do not pay again. Your membership is updated only after payment is confirmed.</small></main></body></html>';
}
