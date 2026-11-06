import {randomUUID,createHash,createHmac} from "node:crypto";
import {beforeAll,afterAll,describe,it,expect} from "vitest";
import request from "supertest";
import {pool} from "@workspace/db";
import app from "../src/app";
import {seedSynthetic} from "../src/cbt/synthetic";
import {barInput,directory,saveBar,saveReading} from "../src/cbt/directory";
import {assignStaff,enrollPartner,periodKey,redeemOffer,saveLocation,saveOffer,offerConfig} from "../src/cbt/offers";
import * as community from "../src/cbt/community";
import * as shop from "../src/cbt/shopify";
import {authorize,type Actor} from "../src/cbt/core";
import {baseUrls} from "../src/config/base-urls";

describe.runIf(process.env.CBT_TEST_DATABASE==="true")("Cold Beer Tracker isolated database",()=>{
  let f:Awaited<ReturnType<typeof seedSynthetic>>,foreign:Actor,barId:string,locationId:string,secondLocation:string;
  let ownerAgent:ReturnType<typeof request.agent>,staffAgent:ReturnType<typeof request.agent>,memberToken:string,foreignToken:string;
  const origin=new URL(baseUrls.admin).origin;
  const config=()=>({planIds:[f.plan],startsAt:"2020-01-01T00:00:00Z",endsAt:"2040-01-01T00:00:00Z",
    timezone:"America/Los_Angeles",period:"day",resetHour:4,networkCap:2,locationCap:1});
  const attempt=(offerId:string,overrides:object={})=>({offerId,memberId:f.members[0].id,locationId,requestKey:randomUUID(),confirmed:true,...overrides});
  async function offer(overrides:object={}){return saveOffer(f.owner,{name:"SYNTHETIC test offer",config:{...config(),...overrides},status:"test"})}
  beforeAll(async()=>{
    process.env.CBT_SHOPIFY_MOCK="true";f=await seedSynthetic();
    const t=(await pool.query("INSERT INTO tenants(slug,name) VALUES($1,'Synthetic other business') RETURNING id",["other-"+randomUUID()])).rows[0].id;
    const m=(await pool.query("INSERT INTO members(tenant_id,name) VALUES($1,'Synthetic other member') RETURNING id",[t])).rows[0].id;
    foreign={tenantId:t,id:m,role:"member"};
    const bar=await saveBar(f.owner,{name:"SYNTHETIC Taproom",city:"Test City",sourceKey:"fixture-bar",lat:33,lng:-117});
    barId=bar.id;await enrollPartner(f.owner,barId,true);
    locationId=(await saveLocation(f.owner,{barId,name:"Synthetic North"})).id;
    secondLocation=(await saveLocation(f.owner,{barId,name:"Synthetic South"})).id;
    await assignStaff(f.owner,{staffId:f.worker.id,locationId,assigned:true});
    const token=randomUUID()+randomUUID();memberToken=token;
    await pool.query("INSERT INTO member_sessions(tenant_id,member_id,token_hash,expires_at) VALUES($1,$2,$3,now()+interval '1 day')",[f.tenant,f.members[0].id,createHash("sha256").update(token).digest("hex")]);
    foreignToken=randomUUID()+randomUUID();
    await pool.query("INSERT INTO member_sessions(tenant_id,member_id,token_hash,expires_at) VALUES($1,$2,$3,now()+interval '1 day')",[foreign.tenantId,foreign.id,createHash("sha256").update(foreignToken).digest("hex")]);
    ownerAgent=request.agent(app);staffAgent=request.agent(app);
    for(const [agent,email] of [[ownerAgent,"cbt-owner@example.test"],[staffAgent,"cbt-staff@example.test"]] as const)
      await agent.post("/api/staff/login").send({email,password:"Synthetic-Cold-Beer-Only-2026"}).expect(200);
  });
  afterAll(async()=>{delete process.env.CBT_SHOPIFY_MOCK;});
  it("is a disposable synthetic database, not the shared preview",async()=>{
    expect((await pool.query("SELECT current_database() AS name")).rows[0].name).toMatch(/^tenvo_cbt_test_[a-f0-9]{32}$/);
  });
  it("denies other tenants and does not expose sandbox feature without auth",async()=>{
    await expect(authorize(foreign.tenantId)).rejects.toMatchObject({status:403});
    await request(app).get("/api/cbt/admin/state").expect(401);
    await request(app).get("/api/cbt/member/directory").expect(401);
  });
  it("enforces owner/staff roles and mutation origin",async()=>{
    await staffAgent.get("/api/cbt/admin/state").expect(403);
    await ownerAgent.post("/api/cbt/admin/bars").set("Origin","https://attacker.example").send({}).expect(403);
    await staffAgent.post("/api/cbt/admin/bars").set("Origin",origin).send({name:"Denied",sourceKey:"denied"}).expect(403);
    await ownerAgent.get("/api/cbt/admin/state").expect(200);
  });
  it("exposes member directory but denies member staff confirmation",async()=>{
    await request(app).get("/api/cbt/member/directory").auth(memberToken,{type:"bearer"}).expect(200);
    await request(app).post("/api/cbt/staff/redemptions").auth(memberToken,{type:"bearer"}).send({}).expect(401);
    for(const path of ["/member/directory","/member/posts","/member/store/catalog"])
      await request(app).get("/api/cbt"+path).auth(foreignToken,{type:"bearer"}).set("X-Tenant-Id",f.tenant).expect(403);
  });
  it("keeps unrated and unlocated bars searchable; no implicit partnership",async()=>{
    await saveBar(f.owner,{name:"SYNTHETIC Unknown",city:"Elsewhere",sourceKey:"unknown-bar"});
    const rows=await directory(f.members[0],{name:"Unknown"});
    expect(rows.items[0]).toMatchObject({lat:null,lng:null,temperature:null,partner:false});
    await expect(saveBar(f.worker,{name:"Forbidden",sourceKey:"x"})).rejects.toMatchObject({status:403});
  });
  it("preserves unknown unit/date and imports idempotently",async()=>{
    const input={barId,sourceKey:"reading-import-1",source:"Synthetic initial source",temperature:4,unit:null,measuredAt:null};
    const a=await saveReading(f.owner,input),b=await saveReading(f.owner,input);
    expect(a.id).toBe(b.id);expect(a.unit).toBeNull();expect(a.measured_at).toBeNull();
    await expect(saveReading(f.owner,{...input,temperature:5})).rejects.toMatchObject({status:409});
  });
  it("searches distance/city/name/converted temperature and paginates without persisting precise searches",async()=>{
    await saveReading(f.owner,{barId,sourceKey:"fahrenheit",source:"Synthetic",temperature:32,unit:"F",measuredAt:"2026-01-01T00:00:00Z"});
    const r=await directory(f.members[0],{lat:33,lng:-117,radiusKm:1,city:"Test",name:"Tap",minTemp:-1,maxTemp:1,pageSize:1});
    expect(r.items).toHaveLength(1);expect(r.items[0].distance_km).toBeCloseTo(0);
    expect((await directory(f.members[0],{name:"Unknown",lat:33,lng:-117})).items[0].distance_km).toBeNull();
    expect(barInput.safeParse({name:"x",sourceKey:"x",lat:3}).success).toBe(false);
    expect((await pool.query("SELECT count(*)::int AS n FROM cbt_audit WHERE action LIKE '%search%'")).rows[0].n).toBe(0);
  });
  it("requires explicit partner enrollment before location creation",async()=>{
    const b=await saveBar(f.owner,{name:"SYNTHETIC Not a partner",sourceKey:"unpartner"});
    await expect(saveLocation(f.owner,{barId:b.id,name:"x"})).rejects.toMatchObject({status:400});
    await expect(assignStaff(f.owner,{staffId:foreign.id,locationId,assigned:true})).rejects.toMatchObject({status:404});
  });
  it("never redeems draft offers or unassigned staff locations",async()=>{
    const draft=await saveOffer(f.owner,{name:"Synthetic draft",config:config()});
    await expect(redeemOffer(f.owner,attempt(draft.id))).rejects.toMatchObject({status:409});
    const o=await offer();
    await expect(redeemOffer(f.worker,attempt(o.id,{locationId:secondLocation}))).rejects.toMatchObject({status:403});
    await expect(redeemOffer(f.members[0],attempt(o.id))).rejects.toMatchObject({status:403});
    await expect(redeemOffer(f.owner,attempt(o.id,{memberId:foreign.id}))).rejects.toMatchObject({status:404});
  });
  it("checks eligibility server-side, not the presented member ID alone",async()=>{
    const o=await offer();
    await expect(redeemOffer(f.owner,attempt(o.id,{memberId:f.members[1].id}))).rejects.toMatchObject({status:403});
    await expect(redeemOffer(f.owner,{...attempt(o.id),confirmed:false})).rejects.toThrow();
  });
  it("serializes twenty concurrent attempts across locations against a network cap",async()=>{
    const o=await offer({networkCap:1,locationCap:1});
    const all=await Promise.allSettled(Array.from({length:20},(_,i)=>redeemOffer(f.owner,attempt(o.id,{locationId:i%2?secondLocation:locationId}))));
    expect(all.filter(x=>x.status==="fulfilled")).toHaveLength(1);
    expect((await pool.query("SELECT count(*)::int AS n FROM cbt_redemptions WHERE offer_id=$1",[o.id])).rows[0].n).toBe(1);
  });
  it("replays concurrent duplicate confirmations exactly once and rejects changed retry payloads",async()=>{
    const o=await offer(),v=attempt(o.id);const r=await Promise.all([redeemOffer(f.worker,v),redeemOffer(f.worker,v)]);
    expect(r[0].id).toBe(r[1].id);expect(r[1].balance.networkRemaining).toBe(1);
    await expect(redeemOffer(f.owner,{...v,locationId:secondLocation})).rejects.toMatchObject({status:409});
  });
  it("enforces local cap independently while allowing another location in the network",async()=>{
    const o=await offer();await redeemOffer(f.owner,attempt(o.id));
    await expect(redeemOffer(f.owner,attempt(o.id))).rejects.toMatchObject({status:409});
    expect((await redeemOffer(f.owner,attempt(o.id,{locationId:secondLocation}))).balance.networkRemaining).toBe(0);
  });
  it("resets at local configured hour and respects exclusive validity end",async()=>{
    const o=await offer({networkCap:1,locationCap:1});
    const before=new Date("2026-11-01T11:59:59Z"),after=new Date("2026-11-01T12:00:00Z");
    await redeemOffer(f.owner,attempt(o.id),before);
    await expect(redeemOffer(f.owner,attempt(o.id),before)).rejects.toMatchObject({status:409});
    await redeemOffer(f.owner,attempt(o.id),after);
    expect(periodKey(before,offerConfig.parse(config()))).not.toBe(periodKey(after,offerConfig.parse(config())));
    await expect(redeemOffer(f.owner,attempt(o.id),new Date(config().endsAt))).rejects.toMatchObject({status:409});
    await expect(redeemOffer(f.owner,attempt(o.id),new Date("2019-12-31T23:59:59Z"))).rejects.toMatchObject({status:409});
  });
  it("handles DST repeated hour without inventing a second allowance",()=>{
    const c=offerConfig.parse({...config(),resetHour:1});
    expect(periodKey(new Date("2026-11-01T08:30:00Z"),c)).toBe(periodKey(new Date("2026-11-01T09:30:00Z"),c));
    expect(periodKey(new Date("2026-11-02T20:00:00Z"),{...c,period:"week"})).toBe("2026-11-02");
    expect(periodKey(new Date("2026-11-15T20:00:00Z"),{...c,period:"month"})).toBe("2026-11-01");
  });
  it("audit receipts exist and redeemed test offers cannot silently reset their rules",async()=>{
    const o=await offer();await redeemOffer(f.owner,attempt(o.id));
    await expect(saveOffer(f.owner,{id:o.id,name:"Changed",config:config(),status:"test"})).rejects.toMatchObject({status:409});
    expect((await pool.query("SELECT count(*)::int AS n FROM cbt_audit WHERE tenant_id=$1 AND action='offer.redeemed'",[f.tenant])).rows[0].n).toBeGreaterThan(0);
  });
  it("allows own edits, denies reply ownership and preserves safe plain text",async()=>{
    const p=await community.createPost(f.members[0],{body:"SYNTHETIC <script>alert(1)</script>",topic:"test"});
    const reply=await community.createPost(f.members[1],{body:"SYNTHETIC reply",parentId:p.id});
    expect((await community.getPost(f.members[0],p.id)).body).toContain("<script>");
    await expect(community.editPost(f.members[0],reply.id,"takeover")).rejects.toMatchObject({status:403});
    await community.editPost(f.members[1],reply.id,"SYNTHETIC edited reply");
    await community.editPost(f.members[1],reply.id,null);
    await expect(community.getPost(f.members[0],reply.id)).rejects.toMatchObject({status:404});
  });
  it("hides entire ancestor subtree through direct views and reply feeds, then restores only hidden content",async()=>{
    const p=await community.createPost(f.members[1],{body:"SYNTHETIC parent"});
    const r=await community.createPost(f.members[0],{body:"SYNTHETIC child",parentId:p.id});
    await community.report(f.members[0],p.id,"Synthetic report");
    expect((await community.moderationQueue(f.members[2],{})).items.some(x=>x.id===p.id)).toBe(true);
    await expect(community.moderate(f.members[0],p.id,{action:"hide",reason:"x"})).rejects.toMatchObject({status:403});
    await community.moderate(f.members[2],p.id,{action:"hide",reason:"Synthetic review"});
    await expect(community.getPost(f.members[0],r.id)).rejects.toMatchObject({status:404});
    await expect(community.feed(f.members[0],{parentId:p.id})).rejects.toMatchObject({status:404});
    await community.moderate(f.owner,p.id,{action:"restore",reason:"Synthetic cleared"});
    expect((await community.getPost(f.members[0],r.id)).id).toBe(r.id);
    await community.moderate(f.owner,p.id,{action:"remove",reason:"Synthetic removal"});
    await expect(community.moderate(f.owner,p.id,{action:"restore",reason:"No"})).rejects.toMatchObject({status:409});
    await expect(community.moderate(f.owner,p.id,{action:"hide",reason:"No resurrection"})).rejects.toMatchObject({status:409});
    await expect(community.getPost(f.members[0],r.id)).rejects.toMatchObject({status:404});
  });
  it("blocks authors in both directions, including their ancestor threads",async()=>{
    const p=await community.createPost(f.members[1],{body:"SYNTHETIC blocked"});
    const r=await community.createPost(f.members[0],{body:"SYNTHETIC nested",parentId:p.id});
    await community.block(f.members[0],f.members[1].id,true);
    await expect(community.getPost(f.members[0],r.id)).rejects.toMatchObject({status:404});
    await expect(community.getPost(f.members[1],r.id)).rejects.toMatchObject({status:404});
    expect((await community.feed(f.members[0],{})).items.some(x=>x.id===p.id)).toBe(false);
    await community.block(f.members[0],f.members[1].id,false);
  });
  it("enforces suspensions, moderation assignment, reactions and content limits",async()=>{
    await community.controlMember(f.owner,f.members[1].id,{suspendedUntil:"2040-01-01T00:00:00Z",reason:"Synthetic suspension"});
    await expect(community.createPost(f.members[1],{body:"blocked"})).rejects.toMatchObject({status:403});
    await expect(community.controlMember(f.members[2],f.members[0].id,{moderator:true,reason:"No"})).rejects.toMatchObject({status:403});
    await community.controlMember(f.owner,f.members[1].id,{suspendedUntil:null,reason:"Synthetic restore"});
    await expect(community.createPost(f.members[1],{body:"x".repeat(3001)})).rejects.toThrow();
    const p=await community.createPost(f.members[1],{body:"SYNTHETIC reaction"});
    await community.react(f.members[2],p.id,"cheers");await community.react(f.members[2],p.id,"like");
    expect((await pool.query("SELECT count(*)::int AS n FROM cbt_reactions WHERE post_id=$1",[p.id])).rows[0].n).toBe(1);
    await community.react(f.members[2],p.id,null);
  });
  it("returns honest disconnected Shopify and does not start a global authorization",async()=>{
    expect((await shop.storeStatus(f.owner)).status).toBe("disconnected");
    await expect(shop.products(f.members[0])).rejects.toMatchObject({status:409});
    await ownerAgent.post("/api/cbt/admin/store/authorize").set("Origin",origin).send({}).expect(409);
  });
  it("uses scoped mock products/variants and owner selection; rejects unavailable variants",async()=>{
    await shop.installMock(f.owner,shop.syntheticAdapter());
    expect((await shop.products(f.members[0])).items).toHaveLength(0);
    await expect(shop.selectProducts(f.worker,["synthetic-mug"])).rejects.toMatchObject({status:403});
    await shop.selectProducts(f.owner,["synthetic-mug"]);
    expect((await shop.products(f.members[0])).items[0].variants).toHaveLength(2);
    await expect(shop.createCart(f.members[0],[{variantId:"synthetic-mug-sold-out",quantity:1}])).rejects.toMatchObject({status:409});
  });
  it("isolates cart owners and prevents cross-tenant cart access",async()=>{
    const cart=await shop.createCart(f.members[0],[{variantId:"synthetic-mug-blue",quantity:1}]);
    expect((await shop.checkout(f.members[0],cart.id)).mock).toBe(true);
    await expect(shop.checkout(f.members[1],cart.id)).rejects.toMatchObject({status:404});
    await expect(shop.checkout(foreign,cart.id)).rejects.toMatchObject({status:403});
    await shop.disconnect(f.owner);
    await expect(shop.checkout(f.members[0],cart.id)).rejects.toMatchObject({status:409});
  });
  it("verifies raw webhook signatures and exact store domain; revocation invalidates carts",async()=>{
    await shop.installMock(f.owner,shop.syntheticAdapter());await shop.selectProducts(f.owner,["synthetic-mug"]);
    const body=Buffer.from('{"synthetic":true}'),sig=createHmac("sha256","synthetic-webhook-only").update(body).digest("base64");
    await expect(shop.webhook(f.tenant,"other.myshopify.com","app/uninstalled",body,sig)).rejects.toMatchObject({status:401});
    await expect(shop.webhook(f.tenant,"cbt-synthetic.myshopify.com","app/uninstalled",body,"bad")).rejects.toMatchObject({status:401});
    await request(app).post("/api/cbt/shopify-webhooks/"+f.tenant).set("Content-Type","application/json").set("x-shopify-shop-domain","cbt-synthetic.myshopify.com")
      .set("x-shopify-topic","app/uninstalled").set("x-shopify-hmac-sha256",sig).send(body.toString()).expect(200);
    expect((await shop.storeStatus(f.owner)).status).toBe("revoked");
  });
  it("enforces reasonable posting rate limits",async()=>{
    await pool.query("DELETE FROM cbt_rate_limits WHERE tenant_id=$1",[f.tenant]);
    const results=[];
    for(let i=0;i<13;i++)results.push(await community.createPost(f.members[0],{body:"SYNTHETIC rate test "+i}).then(()=>200,e=>e.status));
    expect(results.filter(x=>x===200)).toHaveLength(12);expect(results[12]).toBe(429);
  });
  it("rejects cross-tenant content targets and unauthorized moderation through actual routes",async()=>{
    const foreignPost=await request(app).get("/api/cbt/member/posts/"+randomUUID()).auth(foreignToken,{type:"bearer"});
    expect(foreignPost.status).toBe(403);
    await request(app).get("/api/cbt/member/moderation").auth(memberToken,{type:"bearer"}).expect(403);
    await staffAgent.get("/api/cbt/admin/moderation").expect(403);
    await expect(community.createPost(f.members[2],{body:"SYNTHETIC invalid parent",parentId:randomUUID()})).rejects.toMatchObject({status:404});
  });
  it("enforces reply depth and paginates topic feeds",async()=>{
    let p=await community.createPost(f.members[2],{body:"SYNTHETIC depth root",topic:"depth"});
    for(let i=0;i<7;i++)p=await community.createPost(f.members[2],{body:"SYNTHETIC depth "+i,parentId:p.id});
    await expect(community.createPost(f.members[2],{body:"SYNTHETIC too deep",parentId:p.id})).rejects.toMatchObject({status:400});
    const r=await community.feed(f.members[2],{topic:"depth",pageSize:1});
    expect(r.items).toHaveLength(1);expect(r.items[0].topic).toBe("depth");
    expect((await community.feed(f.members[2],{topic:"depth",page:2,pageSize:1})).items).toHaveLength(0);
  });
});
