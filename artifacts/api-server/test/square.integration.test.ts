import {randomUUID} from "node:crypto";
import {afterAll,afterEach,beforeAll,beforeEach,describe,expect,it,vi} from "vitest";
import request from "supertest";
import {pool} from "@workspace/db";
import app from "../src/app";
import {seedSynthetic} from "../src/cbt/synthetic";
import {baseUrls} from "../src/config/base-urls";
import {beginSquare,completeSquare,consumeSquareState,disconnectSquare,refreshSquare,renewSquareConnections,selectSquareLocations,squareState} from "../src/server/square/connections";
import {SQUARE_SCOPES} from "../src/server/square/provider";

describe.runIf(process.env.SQUARE_TEST_DATABASE==="true")("Square isolated seller authorization",()=>{
  let f:Awaited<ReturnType<typeof seedSynthetic>>,otherTenant:string;
  let owner:ReturnType<typeof request.agent>,worker:ReturnType<typeof request.agent>,manager:ReturnType<typeof request.agent>,otherOwner:ReturnType<typeof request.agent>,platform:ReturnType<typeof request.agent>;
  const origin=new URL(baseUrls.admin).origin,route="/api/admin/integrations/square/sandbox";
  let merchant="merchant-synthetic",scopes:string[],failPath="",failStatus=500,renewCalls=0,revokeCalls=0,appId="synthetic-sandbox-app",ambiguousPhone=false;
  const expiry=()=>new Date(Date.now()+30*86400000).toISOString();
  const mockFetch=vi.fn(async(input:any,init:any)=>{
    const url=new URL(String(input));
    if(url.pathname===failPath)return new Response(JSON.stringify({errors:[{code:failStatus===401?"ACCESS_TOKEN_REVOKED":"INTERNAL_SERVER_ERROR",detail:"DO_NOT_EXPOSE_PROVIDER_DETAIL"}]}),{status:failStatus});
    let data:any;
    if(url.pathname==="/oauth2/token"){
      const body=JSON.parse(init.body);if(body.grant_type==="refresh_token")renewCalls++;
      data={access_token:"synthetic-access-"+renewCalls,refresh_token:"synthetic-refresh-"+renewCalls,merchant_id:merchant,expires_at:expiry()};
    }else if(url.pathname==="/oauth2/token/status")data={merchant_id:merchant,client_id:appId,scopes,expires_at:expiry()};
    else if(url.pathname.startsWith("/v2/merchants/"))data={merchant:{id:merchant,business_name:"Synthetic seller"}};
    else if(url.pathname==="/v2/locations")data={locations:[{id:"active-a",name:"Synthetic North",status:"ACTIVE",merchant_id:merchant},{id:"active-b",name:"Synthetic South",status:"ACTIVE",merchant_id:merchant},{id:"inactive",name:"Closed",status:"INACTIVE",merchant_id:merchant}]};
    else if(url.pathname==="/v2/loyalty/programs/main")data={program:{
      id:"synthetic-program",status:"ACTIVE",location_ids:["active-a"],
      accrual_rules:[{accrual_type:"SPEND",points:1,spend_data:{amount_money:{amount:1000,currency:"USD"}}}],
      reward_tiers:[{id:"tier-100",name:"$5 Off",points:100,pricing_rule_reference:{object_id:"pricing-1",catalog_version:2}}],
      expiration_policy:"NEVER",
    }};
    else if(url.pathname==="/v2/loyalty/programs/synthetic-program/promotions")data={loyalty_promotions:[{
      id:`promotion-${url.searchParams.get("status")}`,name:"Synthetic Double Points",
      status:url.searchParams.get("status"),incentive:{points:2},available_time:{start_at:"2026-11-01T00:00:00Z"},
    }]};
    else if(url.pathname==="/v2/loyalty/accounts/search"){
      const phone=JSON.parse(init.body).query.mappings[0].phone_number;
      const matches=phone==="+15555550123"?[
        {id:"account-one",program_id:"synthetic-program",mapping:{phone_number:phone}},
        ...(ambiguousPhone?[{id:"account-two",program_id:"synthetic-program",mapping:{phone_number:phone}}]:[]),
      ]:[];
      data={loyalty_accounts:matches};
    }
    else if(url.pathname==="/v2/loyalty/accounts/account-one")data={loyalty_account:{
      id:"account-one",program_id:"synthetic-program",customer_id:"customer-one",
      mapping:{phone_number:"+15555550123"},balance:420,lifetime_points:800,
      expiring_point_deadlines:[{expires_at:"2027-01-01T00:00:00Z",points:25}],
    }};
    else if(url.pathname==="/v2/customers/customer-one")data={customer:{id:"customer-one",first_name:"Sample",last_name:"Customer"}};
    else if(url.pathname==="/v2/loyalty/events/search"){
      const accountFilter=JSON.parse(init.body).query.filter.loyalty_account_filter.loyalty_account_id;
      data={events:accountFilter==="account-one"?[
        {id:"event-earn",type:"ACCUMULATE_POINTS",loyalty_account_id:"account-one",location_id:"active-a",created_at:"2026-11-18T12:00:00Z",accumulate_points:{points:25,order_id:"order-one"}},
        {id:"event-earn",type:"ACCUMULATE_POINTS",loyalty_account_id:"account-one",location_id:"active-a",created_at:"2026-11-18T12:00:00Z",accumulate_points:{points:25,order_id:"order-one"}},
        {id:"event-other-location",type:"REDEEM_REWARD",loyalty_account_id:"account-one",location_id:"active-b",created_at:"2026-11-18T11:00:00Z",redeem_reward:{points:100}},
        {id:"event-other-account",type:"ACCUMULATE_POINTS",loyalty_account_id:"account-two",location_id:"active-a",created_at:"2026-11-18T10:00:00Z",accumulate_points:{points:500}},
      ]:[]};
    }
    else if(url.pathname==="/v2/loyalty/rewards/search"){
      const accountId=JSON.parse(init.body).query.loyalty_account_id;
      data={rewards:accountId==="account-one"?[
        {id:"reward-one",loyalty_account_id:"account-one",reward_tier_id:"tier-100",points:100,status:"ISSUED",created_at:"2026-11-18T12:00:00Z"},
        {id:"reward-other-account",loyalty_account_id:"account-two",reward_tier_id:"tier-100",points:100,status:"ISSUED"},
      ]:[]};
    }
    else if(url.pathname==="/v2/orders/order-one")data={order:{
      id:"order-one",customer_id:"customer-one",location_id:"active-a",created_at:"2026-11-18T12:00:00Z",
      state:"COMPLETED",total_money:{amount:2500,currency:"USD"},
      line_items:[{name:"Burger",quantity:"1",total_money:{amount:2500,currency:"USD"}}],
    }};
    else if(url.pathname==="/v2/catalog/object/pricing-1")data={object:{
      id:"pricing-1",pricing_rule_data:{discount_id:"discount-1",match_products_id:"product-set"},
    },related_objects:[
      {id:"discount-1",discount_data:{discount_type:"FIXED_PERCENTAGE",percentage:"10"}},
      {id:"product-set",product_set_data:{all_products:true}},
    ]};
    else if(url.pathname==="/oauth2/revoke"){revokeCalls++;data={success:true};}
    else throw Error("Unexpected mocked endpoint");
    return new Response(JSON.stringify(data));
  });
  async function start(agent=owner){
    const result=await agent.post(route+"/connect").set("Origin",origin).send({}).expect(200);
    return new URL(result.body.authorizationUrl).searchParams.get("state")!;
  }
  async function connect(){
    const state=await start();
    const result=await owner.get(route+"/callback").query({state,code:"synthetic-code"}).expect(303);
    expect(result.headers.location).toContain("square=connected");
    return squareState(f.tenant,"sandbox");
  }
  beforeAll(async()=>{
    expect((await pool.query("SELECT current_database() AS name")).rows[0].name).toMatch(/^tenvo_cbt_test_[a-f0-9]{32}$/);
    f=await seedSynthetic();
    otherTenant=(await pool.query("INSERT INTO tenants(slug,name,operating_mode) VALUES($1,'Synthetic second restaurant','club') RETURNING id",["square-other-"+randomUUID()])).rows[0].id;
    const hash=(await pool.query("SELECT password_hash FROM staff_users WHERE id=$1",[f.owner.id])).rows[0].password_hash;
    await pool.query(`INSERT INTO staff_users(tenant_id,email,name,role,password_hash) VALUES
      ($1,'square-manager@example.test','Synthetic manager','manager',$3),
      ($2,'square-other@example.test','Synthetic other owner','owner',$3),
      (NULL,'square-platform@example.test','Synthetic platform','platform_admin',$3)`,[f.tenant,otherTenant,hash]);
    owner=request.agent(app);worker=request.agent(app);manager=request.agent(app);otherOwner=request.agent(app);platform=request.agent(app);
    for(const [agent,email]of [[owner,"cbt-owner@example.test"],[worker,"cbt-staff@example.test"],[manager,"square-manager@example.test"],[otherOwner,"square-other@example.test"],[platform,"square-platform@example.test"]] as const)
      await agent.post("/api/staff/login").send({email,password:"Synthetic-Cold-Beer-Only-2026"}).expect(200);
  });
  beforeEach(async()=>{
    await pool.query("TRUNCATE square_oauth_states,tenant_square_connections");
    scopes=[...SQUARE_SCOPES];merchant="merchant-synthetic";failPath="";failStatus=500;renewCalls=0;revokeCalls=0;appId="synthetic-sandbox-app";ambiguousPhone=false;
    vi.stubEnv("TENVO_SQUARE_DASHBOARD_URL",origin+"/admin/");
    for(const env of ["SANDBOX","PRODUCTION"]){
      vi.stubEnv(`TENVO_SQUARE_${env}_APPLICATION_ID`,`synthetic-${env.toLowerCase()}-app`);
      vi.stubEnv(`TENVO_SQUARE_${env}_APPLICATION_SECRET`,"synthetic-secret");
      vi.stubEnv(`TENVO_SQUARE_${env}_TOKEN_ENCRYPTION_KEY`,"b".repeat(64));
      vi.stubEnv(`TENVO_SQUARE_${env}_REDIRECT_URI`,origin+`/api/admin/integrations/square/${env.toLowerCase()}/callback`);
    }
    mockFetch.mockClear();vi.stubGlobal("fetch",mockFetch);
  });
  afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
  afterAll(async()=>{await pool.end();});
  it("requires staff session and rejects manager/staff connect, refresh, selection, disconnect and callbacks",async()=>{
    await request(app).get(route).expect(401);
    for(const agent of [worker,manager]){
      await agent.get(route).expect(403);
      for(const suffix of ["/connect","/refresh","/disconnect","/loyalty/lookup"])await agent.post(route+suffix).set("Origin",origin).send({phone:"5555550123"}).expect(403);
      await agent.put(route+"/selection").set("Origin",origin).send({}).expect(403);
      await agent.get(route+"/callback").query({state:"bad"}).expect(403);
    }
    expect(mockFetch).not.toHaveBeenCalled();
  });
  it("requires selected tenant context for platform admins",async()=>{
    await platform.get(route).expect(403);
    await platform.post("/api/staff/switch-tenant").send({tenantId:f.tenant}).expect(204);
    const state=await start(platform);
    await platform.get(route+"/callback").query({state,code:"synthetic"}).expect(303);
    expect((await squareState(f.tenant,"sandbox")).status).toBe("connected");
    await platform.post("/api/staff/switch-tenant").send({tenantId:otherTenant}).expect(204);
    expect((await platform.get(route).expect(200)).body.merchant).toBeNull();
  });
  it("rejects missing/foreign Origin on mutations",async()=>{
    await owner.post(route+"/connect").send({}).expect(403);
    await owner.post(route+"/connect").set("Origin","https://attacker.example").send({}).expect(403);
    expect(mockFetch).not.toHaveBeenCalled();
  });
  it("reports missing application setup without fake connection or provider calls",async()=>{
    vi.stubEnv("TENVO_SQUARE_SANDBOX_APPLICATION_SECRET","");
    const status=await owner.get(route).expect(200);
    expect(status.body).toMatchObject({status:"setup_needed",configured:false,merchant:null,rewardsActive:false});
    expect(status.body.setupNeeded).toContain("TENVO_SQUARE_SANDBOX_APPLICATION_SECRET");
    await owner.post(route+"/connect").set("Origin",origin).send({}).expect(503);
    expect(mockFetch).not.toHaveBeenCalled();
  });
  it("builds real least-privilege sandbox authorization URL and stores only hashed state/session",async()=>{
    const state=await start(),row=(await pool.query("SELECT * FROM square_oauth_states")).rows[0];
    expect(row.state_hash).not.toBe(state);expect(row.state_hash).toHaveLength(64);expect(row.session_hash).toHaveLength(64);
    expect(new Date(row.expires_at).getTime()-Date.now()).toBeLessThanOrEqual(600000);
    expect(mockFetch).not.toHaveBeenCalled();
  });
  it("completes server-side code exchange and never returns credentials",async()=>{
    const state=await connect();
    expect(state).toMatchObject({status:"connected",merchant:{id:merchant},rewardsActive:false,loyalty:{status:"select_locations"}});
    const db=(await pool.query("SELECT * FROM tenant_square_connections")).rows[0];
    expect(db.access_ciphertext).toMatch(/^v1\./);expect(db.refresh_ciphertext).toMatch(/^v1\./);
    const result=await owner.get(route).expect(200);
    expect(JSON.stringify(result.body)).not.toMatch(/synthetic-access|synthetic-refresh|ciphertext|synthetic-secret/);
  });
  it("returns a denial message without exchanging code or connecting",async()=>{
    const state=await start();
    const result=await owner.get(route+"/callback").query({state,error:"access_denied",error_description:"DO_NOT_EXPOSE"}).expect(303);
    expect(result.headers.location).toContain("square=denied");expect(result.headers.location).not.toContain("DO_NOT_EXPOSE");
    expect((await squareState(f.tenant,"sandbox")).status).toBe("disconnected");expect(mockFetch).not.toHaveBeenCalled();
    await owner.get(route+"/callback").query({state,code:"synthetic"}).expect(400);
  });
  it("rejects wrong session, owner and tenant callback; headers cannot select another tenant",async()=>{
    const state=await start();
    await otherOwner.get(route+"/callback").query({state,code:"synthetic"}).expect(400);
    const second=request.agent(app);await second.post("/api/staff/login").send({email:"cbt-owner@example.test",password:"Synthetic-Cold-Beer-Only-2026"}).expect(200);
    await second.get(route+"/callback").query({state,code:"synthetic"}).expect(400);
    await owner.get(route).set("X-Tenant-Id",otherTenant).expect(200);
    expect(mockFetch).not.toHaveBeenCalled();
    await owner.get(route+"/callback").query({state,code:"synthetic"}).expect(303);
    expect((await squareState(otherTenant,"sandbox")).merchant).toBeNull();
  });
  it("rejects expired state without provider calls",async()=>{
    const state=await start();await pool.query("UPDATE square_oauth_states SET expires_at=now()-interval '1 minute'");
    await owner.get(route+"/callback").query({state,code:"synthetic"}).expect(400);expect(mockFetch).not.toHaveBeenCalled();
  });
  it("rejects replay after successful callback",async()=>{
    const state=await start();await owner.get(route+"/callback").query({state,code:"synthetic"}).expect(303);
    mockFetch.mockClear();await owner.get(route+"/callback").query({state,code:"synthetic"}).expect(400);expect(mockFetch).not.toHaveBeenCalled();
  });
  it("allows only one concurrent callback to exchange the authorization code",async()=>{
    const state=await start(),responses=await Promise.all([
      owner.get(route+"/callback").query({state,code:"synthetic"}),
      owner.get(route+"/callback").query({state,code:"synthetic"}),
    ]);
    expect(responses.map(r=>r.status).sort()).toEqual([303,400]);
    expect(mockFetch.mock.calls.filter(([url])=>new URL(String(url)).pathname==="/oauth2/token")).toHaveLength(1);
  });
  it("invalidates replaced authorization starts and old callbacks after disconnect",async()=>{
    const old=await start(),current=await start();
    await owner.get(route+"/callback").query({state:old,code:"synthetic"}).expect(400);
    let status=await squareState(f.tenant,"sandbox");
    await disconnectSquare(f.tenant,"sandbox",status.generation);
    await owner.get(route+"/callback").query({state:current,code:"synthetic"}).expect(400);
    expect(mockFetch).not.toHaveBeenCalled();
  });
  it("rejects already-consumed in-flight callback if disconnected before completion",async()=>{
    const url=await beginSquare(f.tenant,f.owner.id,"session-a","sandbox"),state=new URL(url).searchParams.get("state")!;
    const generation=await consumeSquareState(f.tenant,f.owner.id,"session-a","sandbox",state);
    await disconnectSquare(f.tenant,"sandbox",generation);
    await expect(completeSquare(f.tenant,f.owner.id,"sandbox",generation,"synthetic")).rejects.toMatchObject({reason:"invalid_state"});
    expect(mockFetch).not.toHaveBeenCalled();
  });
  it("separates test/live state and credentials",async()=>{
    const state=await start();
    await owner.get("/api/admin/integrations/square/production/callback").query({state,code:"synthetic"}).expect(400);
    await connect();expect((await squareState(f.tenant,"production")).merchant).toBeNull();
    await owner.get("/api/admin/integrations/square/bogus").expect(404);
    expect(mockFetch.mock.calls.every(([url])=>new URL(String(url)).host==="connect.squareupsandbox.com")).toBe(true);
  });
  it("validates merchant identity against token introspection",async()=>{
    appId="wrong-application";const state=await start();
    const result=await owner.get(route+"/callback").query({state,code:"synthetic"}).expect(303);
    expect(result.headers.location).toContain("square=failed");expect((await squareState(f.tenant,"sandbox")).merchant).toBeNull();
  });
  it("rejects credentials granting payment creation or other unrequested privileges",async()=>{
    scopes.push("PAYMENTS_WRITE");const state=await start();
    const result=await owner.get(route+"/callback").query({state,code:"synthetic"}).expect(303);
    expect(result.headers.location).toContain("square=failed");expect((await squareState(f.tenant,"sandbox")).merchant).toBeNull();
  });
  it("reports reduced permissions truthfully, never rewards active",async()=>{
    scopes=scopes.filter(s=>s!=="LOYALTY_WRITE");await connect();
    const status=await squareState(f.tenant,"sandbox");
    expect(status.missingPermissions).toContain("LOYALTY_WRITE");expect(status.loyalty.status).toBe("permission_missing");expect(status.rewardsActive).toBe(false);
  });
  it("only saves active locations owned by the verified merchant and rejects stale generations",async()=>{
    const state=await connect();
    for(const [merchantId,locationIds]of [["foreign",["active-a"]],[merchant,["foreign-location"]],[merchant,["inactive"]]] as const)
      await owner.put(route+"/selection").set("Origin",origin).send({merchantId,locationIds,generation:state.generation}).expect(400);
    await owner.put(route+"/selection").set("Origin",origin).send({merchantId:merchant,locationIds:["active-a"],generation:state.generation-1}).expect(409);
    const saved=await owner.put(route+"/selection").set("Origin",origin).send({merchantId:merchant,locationIds:["active-a"],generation:state.generation}).expect(200);
    expect(saved.body.selectedLocationIds).toEqual(["active-a"]);expect(saved.body.loyalty.status).toBe("available");
    const outside=await selectSquareLocations(f.tenant,"sandbox",merchant,["active-b"],state.generation);expect(outside.loyalty.status).toBe("location_not_in_program");
  });
  it("prevents one active merchant from being attached to two restaurants",async()=>{
    await connect();const state=await start(otherOwner);
    const result=await otherOwner.get(route+"/callback").query({state,code:"synthetic"}).expect(303);
    expect(result.headers.location).toContain("square=failed");expect((await squareState(otherTenant,"sandbox")).merchant).toBeNull();
  });
  it("automatically renews due credentials once under concurrent status refresh",async()=>{
    await connect();await pool.query("UPDATE tenant_square_connections SET expires_at=now()-interval '1 hour'");
    const states=await Promise.all([refreshSquare(f.tenant,"sandbox"),refreshSquare(f.tenant,"sandbox")]);
    expect(renewCalls).toBe(1);expect(states.every(s=>s.status==="connected")).toBe(true);
  });
  it("background renewal handles due connections without changing entitlements",async()=>{
    await connect();const before=(await pool.query("SELECT count(*) AS n FROM memberships")).rows[0].n;
    await pool.query("UPDATE tenant_square_connections SET token_issued_at=now()-interval '8 days'");
    await renewSquareConnections();expect(renewCalls).toBe(1);
    expect((await pool.query("SELECT count(*) AS n FROM memberships")).rows[0].n).toBe(before);
    expect((await pool.query("SELECT operating_mode FROM tenants WHERE id=$1",[f.tenant])).rows[0].operating_mode).toBe("club");
  });
  it("automatically detects revoked authorization during scheduled status checks",async()=>{
    await connect();
    await pool.query("UPDATE tenant_square_connections SET last_checked_at=now()-interval '2 hours'");
    failPath="/oauth2/token/status";failStatus=401;
    await renewSquareConnections();
    expect((await squareState(f.tenant,"sandbox")).status).toBe("needs_reconnect");
    expect(renewCalls).toBe(0);
  });
  it("handles expired refresh credentials without claiming a connected account",async()=>{
    await connect();await pool.query("UPDATE tenant_square_connections SET expires_at=now()-interval '1 hour'");
    failPath="/oauth2/token";failStatus=401;
    const status=await refreshSquare(f.tenant,"sandbox");
    expect(status).toMatchObject({status:"needs_reconnect",error:"authorization",rewardsActive:false});
  });
  it("handles provider revocation by invalidating credentials and requiring reconnect",async()=>{
    await connect();failPath="/oauth2/token/status";failStatus=401;
    const state=await refreshSquare(f.tenant,"sandbox");expect(state.status).toBe("needs_reconnect");
    const row=(await pool.query("SELECT access_ciphertext,refresh_ciphertext FROM tenant_square_connections")).rows[0];
    expect(row).toEqual({access_ciphertext:null,refresh_ciphertext:null});
  });
  it("does not lose rotated refresh credentials when a later status read fails",async()=>{
    await connect();await pool.query("UPDATE tenant_square_connections SET expires_at=now()-interval '1 hour'");
    failPath="/v2/locations";const state=await refreshSquare(f.tenant,"sandbox");expect(state.status).toBe("error");expect(renewCalls).toBe(1);
    failPath="";expect((await refreshSquare(f.tenant,"sandbox")).status).toBe("connected");expect(renewCalls).toBe(1);
  });
  it("does not expose raw provider failures in callback messages",async()=>{
    failPath="/oauth2/token";const state=await start();
    const result=await owner.get(route+"/callback").query({state,code:"synthetic"}).expect(303);
    expect(result.headers.location).toContain("square=failed");expect(result.text).not.toContain("DO_NOT_EXPOSE");
  });
  it("shows no-program Loyalty readiness without starting a subscription",async()=>{
    failPath="/v2/loyalty/programs/main";failStatus=404;await connect();
    const state=await squareState(f.tenant,"sandbox");
    const saved=await selectSquareLocations(f.tenant,"sandbox",merchant,["active-a"],state.generation);
    expect(saved.loyalty.status).toBe("no_program");expect(saved.rewardsActive).toBe(false);
    expect(mockFetch.mock.calls.filter(([url,init])=>String(url).includes("/v2/")&&init.method!=="GET")).toHaveLength(0);
  });
  it("looks up the exact Square account and returns deduplicated selected-location data only",async()=>{
    const status=await connect();
    await owner.put(route+"/selection").set("Origin",origin).send({merchantId:merchant,locationIds:["active-a"],generation:status.generation}).expect(200);
    mockFetch.mockClear();
    const result=await owner.post(route+"/loyalty/lookup").set("Origin",origin).send({phone:"(555) 555-0123"}).expect(200);
    expect(result.body).toMatchObject({
      source:"square",
      customer:{name:"Sample Customer",phoneLastFour:"0123"},
      account:{balance:420,lifetimePoints:800},
      program:{status:"available",selectedLocations:[{id:"active-a",name:"Synthetic North"}]},
      availableRewards:[{id:"reward-one",tierId:"tier-100",status:"ISSUED"}],
      purchases:{status:"available",orders:[{id:"order-one",locationId:"active-a",totalMoney:{amount:2500,currency:"USD"}}]},
    });
    expect(result.body.activity).toHaveLength(1);
    expect(result.body.activity[0]).toMatchObject({id:"event-earn",points:25,orderId:"order-one"});
    expect(result.body.program.accrualRules[0]).toMatchObject({accrualType:"SPEND",points:1});
    expect(result.body.program.rewardTiers[0]).toMatchObject({name:"$5 Off",points:100,definition:{discountType:"FIXED_PERCENTAGE"}});
    expect(result.body.program.promotions.map((promotion:any)=>promotion.status).sort()).toEqual(["ACTIVE","SCHEDULED"]);
    expect(result.body.notes.join(" ")).toContain("Tenvo does not earn");
    const retried=await owner.post(route+"/loyalty/lookup").set("Origin",origin).send({phone:"5555550123"}).expect(200);
    expect(retried.body.activity.map((event:any)=>event.id)).toEqual(result.body.activity.map((event:any)=>event.id));
    expect(retried.body.account.balance).toBe(result.body.account.balance);
    const readOnlyPostPaths=new Set([
      "/oauth2/token/status",
      "/v2/loyalty/accounts/search",
      "/v2/loyalty/events/search",
      "/v2/loyalty/rewards/search",
    ]);
    const writes=mockFetch.mock.calls.filter(([url,init])=>{
      const path=new URL(String(url)).pathname;
      return init.method!=="GET"&&!(init.method==="POST"&&readOnlyPostPaths.has(path));
    });
    expect(writes).toHaveLength(0);
    expect(JSON.stringify(result.body)).not.toMatch(/synthetic-access|synthetic-refresh|ciphertext|synthetic-secret/);
  });
  it("rejects invalid and unmatched phone numbers without reusing earlier customer data",async()=>{
    const status=await connect();
    await owner.put(route+"/selection").set("Origin",origin).send({merchantId:merchant,locationIds:["active-a"],generation:status.generation}).expect(200);
    mockFetch.mockClear();
    await owner.post(route+"/loyalty/lookup").set("Origin",origin).send({phone:"not a phone"}).expect(400);
    expect(mockFetch).not.toHaveBeenCalled();
    await owner.post(route+"/loyalty/lookup").set("Origin",origin).send({phone:"5555550123"}).expect(200);
    const notFound=await owner.post(route+"/loyalty/lookup").set("Origin",origin).send({phone:"555-555-0199"}).expect(404);
    expect(notFound.body).toMatchObject({reason:"not_found"});
    expect(JSON.stringify(notFound.body)).not.toContain("Sample Customer");
    expect(mockFetch.mock.calls.some(([url])=>new URL(String(url)).pathname==="/v2/loyalty/accounts/search")).toBe(true);
  });
  it("refuses ambiguous phone mappings without exposing a Square account",async()=>{
    const status=await connect();
    await owner.put(route+"/selection").set("Origin",origin).send({merchantId:merchant,locationIds:["active-a"],generation:status.generation}).expect(200);
    ambiguousPhone=true;
    const result=await owner.post(route+"/loyalty/lookup").set("Origin",origin).send({phone:"5555550123"}).expect(409);
    expect(result.body).toMatchObject({reason:"ambiguous_customer"});
    expect(result.body.message).not.toContain("account-one");
    expect(mockFetch.mock.calls.some(([url])=>new URL(String(url)).pathname==="/v2/loyalty/accounts/account-one")).toBe(false);
  });
  it("does not let another tenant read the connected restaurant's Square data",async()=>{
    const status=await connect();
    await owner.put(route+"/selection").set("Origin",origin).send({merchantId:merchant,locationIds:["active-a"],generation:status.generation}).expect(200);
    mockFetch.mockClear();
    await otherOwner.post(route+"/loyalty/lookup").set("Origin",origin).send({phone:"5555550123"}).expect(409);
    expect(mockFetch).not.toHaveBeenCalled();
  });
  it("returns a safe temporary error when Square read calls fail",async()=>{
    const status=await connect();
    await owner.put(route+"/selection").set("Origin",origin).send({merchantId:merchant,locationIds:["active-a"],generation:status.generation}).expect(200);
    failPath="/v2/loyalty/accounts/search";
    const result=await owner.post(route+"/loyalty/lookup").set("Origin",origin).send({phone:"5555550123"}).expect(502);
    expect(result.body.message).toContain("Square could not complete this read");
    expect(JSON.stringify(result.body)).not.toContain("DO_NOT_EXPOSE_PROVIDER_DETAIL");
  });
  it("keeps the current balance available when promotion or linked-order reads are partial",async()=>{
    const status=await connect();
    await owner.put(route+"/selection").set("Origin",origin).send({merchantId:merchant,locationIds:["active-a"],generation:status.generation}).expect(200);
    failPath="/v2/loyalty/programs/synthetic-program/promotions";
    let result=await owner.post(route+"/loyalty/lookup").set("Origin",origin).send({phone:"5555550123"}).expect(200);
    expect(result.body.account.balance).toBe(420);
    expect(result.body.program.promotionsStatus).toBe("temporarily_unavailable");
    failPath="/v2/orders/order-one";
    result=await owner.post(route+"/loyalty/lookup").set("Origin",origin).send({phone:"5555550123"}).expect(200);
    expect(result.body.account.balance).toBe(420);
    expect(result.body.purchases.status).toBe("partial");
    expect(result.body.purchases.orders).toEqual([]);
  });
  it("requires explicit disconnect confirmation and current generation",async()=>{
    const status=await connect();
    await owner.post(route+"/disconnect").set("Origin",origin).send({generation:status.generation}).expect(400);
    await owner.post(route+"/disconnect").set("Origin",origin).send({confirmed:true,generation:status.generation-1}).expect(409);
    expect(revokeCalls).toBe(0);
  });
  it("revokes and clears credentials/pending states only for current restaurant/environment",async()=>{
    const status=await connect();await beginSquare(otherTenant,f.owner.id,"other","production");
    const result=await owner.post(route+"/disconnect").set("Origin",origin).send({confirmed:true,generation:status.generation}).expect(200);
    expect(result.body).toMatchObject({status:"disconnected",merchant:null,selectedLocationIds:[],rewardsActive:false});expect(revokeCalls).toBe(1);
    expect((await pool.query("SELECT count(*)::int AS n FROM square_oauth_states WHERE tenant_id=$1",[otherTenant])).rows[0].n).toBe(1);
  });
  it("does not claim disconnect success if Square revocation fails",async()=>{
    const status=await connect();failPath="/oauth2/revoke";
    await owner.post(route+"/disconnect").set("Origin",origin).send({confirmed:true,generation:status.generation}).expect(502);
    expect((await squareState(f.tenant,"sandbox")).status).toBe("connected");
  });
  it("reconnect replaces seller identity and clears old location choices",async()=>{
    let status=await connect();await selectSquareLocations(f.tenant,"sandbox",merchant,["active-a"],status.generation);
    merchant="merchant-replacement";status=await connect();
    expect(status.merchant?.id).toBe("merchant-replacement");expect(status.selectedLocationIds).toEqual([]);
  });
});
