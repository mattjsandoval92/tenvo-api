import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exchangeInstagramCode } from "../src/server/instagram-provider";
beforeEach(() => {
  vi.stubEnv("TENVO_INSTAGRAM_APP_ID", "123");
  vi.stubEnv("TENVO_INSTAGRAM_APP_SECRET", "synthetic-secret");
  vi.stubEnv("TENVO_INSTAGRAM_TOKEN_ENCRYPTION_KEY", "11".repeat(32));
  vi.stubEnv("TENVO_INSTAGRAM_REDIRECT_URI", "https://tenvo.app/api/admin/socials/instagram/callback");
  vi.stubEnv("TENVO_INSTAGRAM_DASHBOARD_URL", "https://tenvo.app/admin/");
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });
function provider(short: unknown) {
  const responses = [short, {access_token:"synthetic-long", expires_in:5184000}, {user_id:"201", username:"madeby.resident"}];
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(responses.shift()), {status:200})));
}
describe("Instagram token response variants", () => {
  it.each([false, true])("accepts wrapped string and flat safe numeric IDs: %s", async numeric => {
    const token = {access_token:"synthetic-short", user_id:numeric ? 101 : "101", permissions:"instagram_business_basic"};
    provider(numeric ? token : {data:[token]});
    expect(await exchangeInstagramCode("synthetic-code")).toMatchObject({appUserId:"101", accountId:"201", username:"madeby.resident"});
  });
  it.each(["instagram_business_basic, other", ["instagram_business_basic"]])("accepts granted permission formats: %s", async permissions => {
    provider({access_token:"synthetic-short", user_id:"101", permissions});
    await expect(exchangeInstagramCode("synthetic-code")).resolves.toMatchObject({appUserId:"101"});
  });
  it.each([-1, 1.5, {}, null, "invalid"])("rejects invalid or unsafe IDs: %s", async user_id => {
    vi.spyOn(console,"warn").mockImplementation(() => {});
    provider({access_token:"synthetic-short", user_id, permissions:"instagram_business_basic"});
    await expect(exchangeInstagramCode("synthetic-code")).rejects.toMatchObject({reason:"authorization"});
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("still rejects missing basic permission", async () => {
    vi.spyOn(console,"warn").mockImplementation(() => {});
    provider({access_token:"synthetic-short", user_id:101, permissions:"instagram_business_manage_messages"});
    await expect(exchangeInstagramCode("synthetic-code")).rejects.toMatchObject({reason:"authorization"});
  });
});

it("preserves an unquoted account ID above JavaScript integer precision", async () => {
  const raw = '{"access_token":"synthetic-short","user_id":17841400012345679,"permissions":"instagram_business_basic"}';
  const responses = [raw, JSON.stringify({access_token:"synthetic-long",expires_in:5184000}), JSON.stringify({user_id:"201",username:"madeby.resident"})];
  vi.stubGlobal("fetch",vi.fn(async () => new Response(responses.shift(),{status:200})));
  await expect(exchangeInstagramCode("synthetic-code")).resolves.toMatchObject({appUserId:"17841400012345679"});
});
