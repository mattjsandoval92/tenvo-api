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
  let merchant="merchant-synthetic",scopes:string[],failPath="",failStatus=500,renewCalls=0,revokeCalls=0,appId="synthetic-sandbox-app";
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
    else if(url.pathname==="/v2/loyalty/programs/main")data={program:{id:"synthetic-program",status:"ACTIVE",location_ids:["active-a"]}};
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
    scopes=[...SQUARE_SCOPES];merchant="merchant-synthetic";failPath="";failStatus=500;renewCalls=0;revokeCalls=0;appId="synthetic-sandbox-app";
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
      for(const suffix of ["/connect","/refresh","/disconnect"])await agent.post(route+suffix).set("Origin",origin).send({}).expect(403);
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
