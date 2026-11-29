import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {configuration,configured,decrypt,encrypt,exchange,parseRetryAfter,resetSquareRateLimitsForTests,SQUARE_SCOPES,squareJson} from "../src/server/square/provider";
beforeEach(()=>{
  vi.stubEnv("TENVO_SQUARE_DASHBOARD_URL","https://square-test.example/admin/");
  for(const environment of ["SANDBOX","PRODUCTION"]){
    vi.stubEnv(`TENVO_SQUARE_${environment}_APPLICATION_ID`,"synthetic-app");
    vi.stubEnv(`TENVO_SQUARE_${environment}_APPLICATION_SECRET`,"synthetic-secret");
    vi.stubEnv(`TENVO_SQUARE_${environment}_TOKEN_ENCRYPTION_KEY`,"a".repeat(64));
    vi.stubEnv(`TENVO_SQUARE_${environment}_REDIRECT_URI`,`https://square-test.example/api/admin/integrations/square/${environment.toLowerCase()}/callback`);
  }
});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
describe("Square provider security",()=>{
  it("uses only customer/loyalty and read-only restaurant permissions",()=>{
    expect(SQUARE_SCOPES).toEqual(["CUSTOMERS_READ","CUSTOMERS_WRITE","LOYALTY_READ","LOYALTY_WRITE","MERCHANT_PROFILE_READ","ORDERS_READ","ITEMS_READ"]);
    expect(SQUARE_SCOPES.some(s=>s.includes("PAYMENT"))).toBe(false);
  });
  it("requires distinct valid configuration for each environment",()=>{
    vi.stubEnv("TENVO_SQUARE_PRODUCTION_APPLICATION_SECRET","");
    expect(configuration("production").missing).toContain("TENVO_SQUARE_PRODUCTION_APPLICATION_SECRET");
    expect(configuration("sandbox").missing).toEqual([]);
    expect(()=>configured("production")).toThrow("setup_needed");
  });
  it.each([
    ["TENVO_SQUARE_SANDBOX_REDIRECT_URI","https://evil.example/api/admin/integrations/square/sandbox/callback"],
    ["TENVO_SQUARE_SANDBOX_REDIRECT_URI","https://square-test.example/api/admin/integrations/square/production/callback"],
    ["TENVO_SQUARE_DASHBOARD_URL","https://square-test.example/admin/?next=https://evil.example"],
    ["TENVO_SQUARE_SANDBOX_TOKEN_ENCRYPTION_KEY","bad-key"],
  ])("rejects invalid configuration %s",(name,value)=>{vi.stubEnv(name,value);expect(configuration("sandbox").missing.length).toBeGreaterThan(0);});
  it("encrypts with random IVs and authenticates tenant, merchant, token-kind, app and environment",()=>{
    const c=configured("sandbox"),value=encrypt("synthetic-token",c,"tenant-a","merchant-a","access");
    expect(value).not.toContain("synthetic-token");
    expect(encrypt("synthetic-token",c,"tenant-a","merchant-a","access")).not.toBe(value);
    expect(decrypt(value,c,"tenant-a","merchant-a","access")).toBe("synthetic-token");
    for(const [config,tenant,merchant,kind]of [[c,"tenant-b","merchant-a","access"],[c,"tenant-a","merchant-b","access"],[c,"tenant-a","merchant-a","refresh"],[configured("production"),"tenant-a","merchant-a","access"],[{...c,appId:"another"},"tenant-a","merchant-a","access"]] as const)
      expect(()=>decrypt(value,config,tenant,merchant,kind)).toThrow("authorization");
    expect(()=>decrypt(value.slice(0,-7),c,"tenant-a","merchant-a","access")).toThrow("authorization");
  });
  it("contains provider failures without leaking their response or tokens",async()=>{
    vi.stubGlobal("fetch",vi.fn(async()=>new Response(JSON.stringify({error:"sensitive-provider-diagnostic"}),{status:500})));
    await expect(squareJson(configured("sandbox"),"/v2/locations","synthetic-token")).rejects.toMatchObject({message:"provider"});
  });
  it("rejects malformed token results",async()=>{
    vi.stubGlobal("fetch",vi.fn(async()=>new Response(JSON.stringify({access_token:"synthetic"}))));
    await expect(exchange(configured("sandbox"),"synthetic-code")).rejects.toMatchObject({reason:"provider"});
  });
  it("parses Square retry guidance within safe bounds",()=>{
    const now=Date.parse("2026-11-29T12:00:00Z");
    expect(parseRetryAfter("7",now)).toBe(7);
    expect(parseRetryAfter("0",now)).toBe(1);
    expect(parseRetryAfter("99999",now)).toBe(300);
    expect(parseRetryAfter("Sun, 29 Nov 2026 12:00:45 GMT",now)).toBe(45);
    expect(parseRetryAfter(null,now)).toBe(30);
    expect(parseRetryAfter("soon",now)).toBe(30);
  });
  it("backs off per seller token after a rate limit without calling Square again",async()=>{
    resetSquareRateLimitsForTests();
    const fetchMock=vi.fn(async()=>new Response(JSON.stringify({errors:[{code:"RATE_LIMITED"}]}),{status:429,headers:{"Retry-After":"9"}}));
    vi.stubGlobal("fetch",fetchMock);
    const c=configured("production");
    await expect(squareJson(c,"/v2/locations","token-a")).rejects.toMatchObject({reason:"rate_limited",retryAfterSeconds:9});
    await expect(squareJson(c,"/v2/merchants/x","token-a")).rejects.toMatchObject({reason:"rate_limited"});
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockImplementation(async()=>new Response(JSON.stringify({locations:[]})));
    await expect(squareJson(c,"/v2/locations","token-b")).resolves.toEqual({locations:[]});
    await expect(squareJson(configured("sandbox"),"/v2/locations","token-a")).resolves.toEqual({locations:[]});
    resetSquareRateLimitsForTests();
  });
});
