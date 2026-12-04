// A real (non-synthetic) business: availability comes from the business's own settings, never from the
// environment or a reserved slug. Only synthetic fixtures get the sandbox's grant-everything shortcut,
// so these businesses take the same path they would in production.
import {randomUUID} from "node:crypto";
import {beforeAll,describe,it,expect} from "vitest";
import request from "supertest";
import bcrypt from "bcryptjs";
import {pool} from "@workspace/db";
import app from "../src/app";
import {authorize,capabilities,isSandbox} from "../src/cbt/core";
import {baseUrls} from "../src/config/base-urls";

describe.runIf(process.env.CBT_TEST_DATABASE==="true")("Cold Beer Tracker live business switch",()=>{
  const suffix=randomUUID().slice(0,8),password="Synthetic-Live-Switch-2026";
  const origin=new URL(baseUrls.admin).origin;
  let tenant:string,other:string;
  let admin:ReturnType<typeof request.agent>,owner:ReturnType<typeof request.agent>,outsider:ReturnType<typeof request.agent>;
  const enrol=(id:string,body:object)=>admin.put(`/api/platform/tenants/${id}/cold-beer`).send(body);
  beforeAll(async()=>{
    expect((await pool.query("SELECT current_database() AS name")).rows[0].name).toMatch(/^tenvo_cbt_test_[a-f0-9]{32}$/);
    const hash=await bcrypt.hash(password,10);
    // Deliberately not the historical "cold-beer-tracker" slug.
    tenant=(await pool.query("INSERT INTO tenants(slug,name) VALUES($1,'Synthetic live-path business') RETURNING id",["live-"+suffix])).rows[0].id;
    other=(await pool.query("INSERT INTO tenants(slug,name) VALUES($1,'Synthetic unrelated business') RETURNING id",["other-"+suffix])).rows[0].id;
    await pool.query(`INSERT INTO staff_users(tenant_id,email,name,role,password_hash) VALUES
      (NULL,$1,'Synthetic platform admin','platform_admin',$4),($2,$5,'Synthetic live owner','owner',$4),($3,$6,'Synthetic other owner','owner',$4)`,
      [`admin-${suffix}@example.test`,tenant,other,hash,`owner-${suffix}@example.test`,`outsider-${suffix}@example.test`]);
    admin=request.agent(app);owner=request.agent(app);outsider=request.agent(app);
    for(const [agent,email] of [[admin,`admin-${suffix}@example.test`],[owner,`owner-${suffix}@example.test`],[outsider,`outsider-${suffix}@example.test`]] as const)
      await agent.post("/api/staff/login").send({email,password}).expect(200);
  });

  it("runs inside the disposable database",async()=>{expect(await isSandbox()).toBe(true)});
  it("is closed to a business that has not been enrolled",async()=>{
    expect((await capabilities(tenant)).size).toBe(0);
    await expect(authorize(tenant)).rejects.toMatchObject({status:403});
    await owner.get("/api/cbt/admin/state").expect(403);
    expect((await owner.get("/api/staff/me").expect(200)).body.coldBeer).toEqual([]);
  });
  it("only a platform administrator can enrol a business",async()=>{
    await owner.put(`/api/platform/tenants/${tenant}/cold-beer`).send({enabled:true}).expect(403);
    await request(app).put(`/api/platform/tenants/${tenant}/cold-beer`).send({enabled:true}).expect(401);
  });
  it("refuses capabilities that are not live yet",async()=>{
    await enrol(tenant,{enabled:true,capabilities:{directory:true,offers:true}}).expect(400);
    await enrol(tenant,{enabled:true,capabilities:{directory:true,store:true}}).expect(400);
    await enrol(randomUUID(),{enabled:true}).expect(404);
  });
  it("opens the directory for an enrolled business and nothing else",async()=>{
    const r=await enrol(tenant,{enabled:true,website:"https://wewantcoldbeer.com",adminSections:["coldbeer","events","staff"]}).expect(200);
    expect(r.body.coldBeer).toEqual({directory:true,community:false});
    expect([...await capabilities(tenant)]).toEqual(["directory"]);
    const me=(await owner.get("/api/staff/me").expect(200)).body;
    expect(me.coldBeer).toEqual(["directory"]);expect(me.adminSections).toEqual(["coldbeer","events","staff"]);
    const bar=(await owner.post("/api/cbt/admin/bars").set("Origin",origin).send({name:"SYNTHETIC live-path bar",city:"Test City",sourceKey:"live-bar-1",lat:33.9,lng:-118}).expect(201)).body;
    await owner.post("/api/cbt/admin/readings").set("Origin",origin).send({barId:bar.id,sourceKey:"live-reading-1",source:"Synthetic fixture",temperature:28,unit:"F",measuredAt:null}).expect(201);
    const imported=await owner.post("/api/cbt/admin/import").set("Origin",origin).send([{bar:{name:"SYNTHETIC imported bar",sourceKey:"live-bar-2"},reading:{sourceKey:"live-reading-2",source:"Synthetic fixture",temperature:31,unit:"F",measuredAt:null}}]).expect(200);
    expect(imported.body).toEqual({imported:1,synthetic:false});
    const state=(await owner.get("/api/cbt/admin/state").expect(200)).body;
    expect(state.capabilities).toEqual(["directory"]);expect(state.synthetic).toBe(false);expect(state.store).toBeNull();
    expect(state.bars).toHaveLength(2);
    const directory=(await owner.get("/api/cbt/admin/directory").expect(200)).body;
    expect(directory.total).toBe(2);
    // Offers, the store and community stay closed for this business.
    await owner.post("/api/cbt/admin/offers").set("Origin",origin).send({name:"x",status:"draft",config:{}}).expect(403);
    await owner.get("/api/cbt/admin/store").expect(403);
    await owner.get("/api/cbt/staff/state").expect(403);
    await owner.get("/api/cbt/admin/moderation").expect(403);
  });
  it("lists every bar with its latest reading, and a bar's history",async()=>{
    const bars=(await owner.get("/api/cbt/admin/bars/summary").expect(200)).body.bars;
    expect(bars).toHaveLength(2);
    const live=bars.find((b:any)=>b.source_key==="live-bar-1");
    expect(live).toMatchObject({name:"SYNTHETIC live-path bar",temperature:28,unit:"F",readings:1,partner:false});
    const history=(await owner.get(`/api/cbt/admin/bars/${live.id}/readings`).expect(200)).body.readings;
    expect(history).toEqual([expect.objectContaining({temperature:28,unit:"F"})]);
    await outsider.get(`/api/cbt/admin/bars/${live.id}/readings`).expect(403);
    await request(app).get("/api/cbt/admin/bars/summary").expect(401);
  });
  it("a platform administrator inside the business acts as its owner",async()=>{
    await admin.post("/api/staff/switch-tenant").send({tenantId:tenant}).expect(204);
    expect((await admin.get("/api/cbt/admin/state").expect(200)).body.bars).toHaveLength(2);
  });
  it("keeps each business's records apart",async()=>{
    await outsider.get("/api/cbt/admin/state").expect(403);
    await enrol(other,{enabled:true}).expect(200);
    const state=(await outsider.get("/api/cbt/admin/state").expect(200)).body;
    expect(state.bars).toHaveLength(0);
    // The same source key in another business is a different bar, not an update of the first one.
    await outsider.post("/api/cbt/admin/bars").set("Origin",origin).send({name:"SYNTHETIC other bar",sourceKey:"live-bar-1"}).expect(201);
    const mine=(await owner.get("/api/cbt/admin/state").expect(200)).body.bars.find((b:{source_key:string})=>b.source_key==="live-bar-1");
    expect(mine.name).toBe("SYNTHETIC live-path bar");
  });
  it("community can be switched on separately",async()=>{
    await enrol(tenant,{enabled:true,capabilities:{directory:true,community:true}}).expect(200);
    expect([...await capabilities(tenant)].sort()).toEqual(["community","directory"]);
    await owner.get("/api/cbt/admin/moderation").expect(200);
  });
  it("an owner's settings save cannot change module settings",async()=>{
    // Reproduces the old dashboard sending the module setting back as text. Feature flags are Tenvo's now.
    const r=await owner.patch("/api/admin/settings").send({features:{coldBeer:"[object Object]",adminSections:"coldbeer",customFlag:"on"}}).expect(403);
    expect(r.body).toMatchObject({error:"PLATFORM_MANAGED_SETTING",fields:["features"]});
    let row=(await pool.query("SELECT features FROM tenants WHERE id=$1",[tenant])).rows[0].features;
    expect(row.coldBeer).toEqual({directory:true,community:true}); expect(row.adminSections).toEqual(["coldbeer","events","staff"]); expect(row.customFlag).toBeUndefined();
    // Tenvo's flag editor changes plain flags only and keeps the module settings.
    await admin.put(`/api/platform/tenants/${tenant}/settings`).send({flags:{customFlag:"on",coldBeer:"text"}}).expect(200);
    row=(await pool.query("SELECT features FROM tenants WHERE id=$1",[tenant])).rows[0].features;
    expect(row.coldBeer).toEqual({directory:true,community:true}); expect(row.adminSections).toEqual(["coldbeer","events","staff"]); expect(row.customFlag).toBe("on");
    expect([...await capabilities(tenant)].sort()).toEqual(["community","directory"]);
  });
  it("switching off closes it again and keeps the records",async()=>{
    await enrol(tenant,{enabled:false,adminSections:null}).expect(200);
    await owner.get("/api/cbt/admin/state").expect(403);
    const me=(await owner.get("/api/staff/me").expect(200)).body;
    expect(me.coldBeer).toEqual([]);expect(me.adminSections).toBeNull();
    expect((await pool.query("SELECT count(*)::int AS n FROM cbt_bars WHERE tenant_id=$1",[tenant])).rows[0].n).toBe(2);
  });
});
