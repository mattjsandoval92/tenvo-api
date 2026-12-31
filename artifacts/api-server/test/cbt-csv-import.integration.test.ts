// Spreadsheet upload against a real database, on a live (non-synthetic) business like Cold Beer.
import {randomUUID} from "node:crypto";
import {beforeAll,describe,it,expect} from "vitest";
import request from "supertest";
import bcrypt from "bcryptjs";
import {pool} from "@workspace/db";
import app from "../src/app";
import {baseUrls} from "../src/config/base-urls";
import {setGeocoder} from "../src/cbt/csv-import";

describe.runIf(process.env.CBT_TEST_DATABASE==="true")("Cold Beer bars spreadsheet upload",()=>{
  const suffix=randomUUID().slice(0,8),password="Synthetic-Csv-Upload-2026";
  const origin=new URL(baseUrls.admin).origin;
  let tenant:string,other:string;
  let owner:ReturnType<typeof request.agent>,staff:ReturnType<typeof request.agent>,outsider:ReturnType<typeof request.agent>;
  const csvPost=(agent:ReturnType<typeof request.agent>,path:string,csv:string,query:Record<string,string>={})=>
    agent.post(`/api/cbt/admin/bars/${path}`).query(query).set("Origin",origin).set("Content-Type","text/csv").send(csv);
  const SHEET=[
    "BAR NAME,City,Temp,Date Visited,Map",
    "SYNTHETIC OLD TAVERN,\"Test City, CA\",31°,12/20/2026,",
    "Synthetic New Pub,Test City,34 F,Dec 21 2026,\"https://www.google.com/maps/place/x/@33.7701,-118.1937,17z\"",
    "synthetic new pub,TEST CITY,36,12/27/2026,",
    ",Test City,30,,",
  ].join("\r\n");

  const looked:string[]=[];
  const barCount=async()=>(await pool.query("SELECT count(*)::int AS n FROM cbt_bars WHERE tenant_id=$1",[tenant])).rows[0].n;
  // Upload goes to review; approving it is what changes the directory.
  const submitAndApprove=async(csv:string,query:Record<string,string>={},body?:object)=>{
    const before=await barCount();
    const sent=(await csvPost(owner,"import-csv",csv,query).expect(201)).body;
    expect(sent).toMatchObject({status:"pending"});
    expect(await barCount()).toBe(before);
    return (await owner.post(`/api/cbt/admin/bars/csv-uploads/${sent.id}/approve`).set("Origin",origin).send(body??{}).expect(200)).body;
  };
  beforeAll(async()=>{
    // No network in tests: a fake map lookup that knows one address.
    setGeocoder(async(addresses)=>{looked.push(...addresses);return new Map(addresses.map(a=>[a.toLowerCase().replace(/[^a-z0-9]+/g," ").trim(),/1 test way/i.test(a)?{lat:33.5,lng:-117.5,matched:"1 TEST WAY, TEST CITY, CA",via:"census" as const}:null]))});
    expect((await pool.query("SELECT current_database() AS name")).rows[0].name).toMatch(/^tenvo_cbt_test_[a-f0-9]{32}$/);
    const hash=await bcrypt.hash(password,10);
    tenant=(await pool.query("INSERT INTO tenants(slug,name,features) VALUES($1,'Synthetic CSV business',$2) RETURNING id",["csv-"+suffix,JSON.stringify({coldBeer:{directory:true}})])).rows[0].id;
    other=(await pool.query("INSERT INTO tenants(slug,name,features) VALUES($1,'Synthetic other CSV business',$2) RETURNING id",["csv-other-"+suffix,JSON.stringify({coldBeer:{directory:true}})])).rows[0].id;
    await pool.query("INSERT INTO cbt_businesses(tenant_id,synthetic) VALUES($1,false),($2,false)",[tenant,other]);
    await pool.query(`INSERT INTO staff_users(tenant_id,email,name,role,password_hash) VALUES
      ($1,$3,'Synthetic CSV owner','owner',$6),($1,$4,'Synthetic CSV bartender','staff',$6),($2,$5,'Synthetic other owner','owner',$6)`,
      [tenant,other,`owner-${suffix}@example.test`,`staff-${suffix}@example.test`,`outsider-${suffix}@example.test`,hash]);
    owner=request.agent(app);staff=request.agent(app);outsider=request.agent(app);
    for(const [agent,email] of [[owner,`owner-${suffix}@example.test`],[staff,`staff-${suffix}@example.test`],[outsider,`outsider-${suffix}@example.test`]] as const)
      await agent.post("/api/staff/login").send({email,password}).expect(200);
    const old=(await pool.query("INSERT INTO cbt_bars(tenant_id,name,city,source_key) VALUES($1,'SYNTHETIC Old Tavern','Test City','directory:old') RETURNING id",[tenant])).rows[0].id;
    await pool.query("INSERT INTO cbt_readings(tenant_id,bar_id,source_key,source,temperature,unit) VALUES($1,$2,'reading:old','Synthetic fixture',29,'F')",[tenant,old]);
  });

  it("previews without saving anything",async()=>{
    const plan=(await csvPost(owner,"import-csv/preview",SHEET).expect(200)).body;
    expect(plan.mapping).toEqual(["name","city","temperature","date","coords"]);
    expect(plan.summary).toMatchObject({rows:4,newBars:1,updatedBars:0,newReadings:3,errors:1,notOnMap:0});
    expect(plan.rows[0]).toMatchObject({status:"reading",match:{name:"SYNTHETIC Old Tavern"}});
    expect(plan.rows[1]).toMatchObject({status:"new",bar:{name:"Synthetic New Pub",lat:33.7701,lng:-118.1937}});
    expect((await pool.query("SELECT count(*)::int AS n FROM cbt_bars WHERE tenant_id=$1",[tenant])).rows[0].n).toBe(1);
  });

  it("imports, and uploading the same file again adds nothing",async()=>{
    const r=await submitAndApprove(SHEET,{fileName:"ratings.csv"});
    expect(r).toEqual({newBars:1,updatedBars:0,newReadings:3,skipped:1,rows:4});
    const bars=(await owner.get("/api/cbt/admin/bars/summary").expect(200)).body.bars;
    expect(bars).toHaveLength(2);
    const pub=bars.find((b:any)=>b.name==="Synthetic New Pub");
    expect(pub).toMatchObject({city:"Test City",lat:33.7701,lng:-118.1937,temperature:36,unit:"F",readings:2,measured_at:"2026-12-27T20:00:00.000Z"});
    const old=bars.find((b:any)=>b.source_key==="directory:old");
    expect(old).toMatchObject({temperature:31,readings:2});
    const again=await submitAndApprove(SHEET);
    expect(again).toEqual({newBars:0,updatedBars:0,newReadings:0,skipped:1,rows:4});
    const feed=(await request(app).get("/api/public/csv-"+suffix+"/bars").expect(200)).body.bars;
    expect(feed.find((b:any)=>b.name==="Synthetic New Pub")).toMatchObject({lat:33.7701,reading:{temperature:36},addedAt:expect.any(String)});
    expect(feed.find((b:any)=>b.name==="SYNTHETIC Old Tavern").addedAt).toBeNull();
    const log=(await pool.query("SELECT details FROM cbt_audit WHERE tenant_id=$1 AND action='bars.csv_imported' ORDER BY id",[tenant])).rows;
    expect(log[0].details).toMatchObject({newBars:1,newReadings:3,fileName:"ratings.csv"});
  });

  it("updates a matched bar's details without renaming it",async()=>{
    const r=await submitAndApprove("Name,City,Address,Verified\nsynthetic old tavern,test city,1 Test Way,yes");
    expect(r).toMatchObject({newBars:0,updatedBars:1});
    const row=(await pool.query("SELECT name,address,verification,lat,lng FROM cbt_bars WHERE tenant_id=$1 AND source_key='directory:old'",[tenant])).rows[0];
    expect(row).toEqual({name:"SYNTHETIC Old Tavern",address:"1 Test Way, Test City",verification:"verified",lat:33.5,lng:-117.5});
    expect(looked).toContain("1 Test Way, Test City");
  });

  it("is owner-only, per business, and needs the dashboard origin",async()=>{
    await csvPost(staff,"import-csv/preview",SHEET).expect(403);
    const theirs=(await csvPost(outsider,"import-csv/preview",SHEET).expect(200)).body;
    expect(theirs.summary.newBars).toBe(2);
    await owner.post("/api/cbt/admin/bars/import-csv").set("Content-Type","text/csv").send(SHEET).expect(403);
    await request(app).post("/api/cbt/admin/bars/import-csv").set("Origin",origin).set("Content-Type","text/csv").send(SHEET).expect(401);
    expect((await pool.query("SELECT count(*)::int AS n FROM cbt_bars WHERE tenant_id=$1",[other])).rows[0].n).toBe(0);
  });

  it("holds uploads for review: list, open, discard, and no double approval",async()=>{
    const sent=(await csvPost(owner,"import-csv","Name,City,Temp\nSYNTHETIC Review Bar,Test City,33",{fileName:"review.csv"}).expect(201)).body;
    const list=(await owner.get("/api/cbt/admin/bars/csv-uploads").expect(200)).body.uploads;
    expect(list[0]).toMatchObject({id:sent.id,fileName:"review.csv",status:"pending",uploadedBy:"Synthetic CSV owner",summary:{newBars:1}});
    expect(list[0].csv).toBeUndefined();
    expect((await owner.get(`/api/cbt/admin/bars/csv-uploads/${sent.id}`).expect(200)).body.csv).toMatch(/Review Bar/);
    await staff.get("/api/cbt/admin/bars/csv-uploads").expect(403);
    await outsider.get(`/api/cbt/admin/bars/csv-uploads/${sent.id}`).expect(404);
    await outsider.post(`/api/cbt/admin/bars/csv-uploads/${sent.id}/approve`).set("Origin",origin).send({}).expect(404);
    await owner.post(`/api/cbt/admin/bars/csv-uploads/${sent.id}/discard`).set("Origin",origin).send({}).expect(200);
    await owner.post(`/api/cbt/admin/bars/csv-uploads/${sent.id}/approve`).set("Origin",origin).send({}).expect(409);
    expect((await pool.query("SELECT count(*)::int AS n FROM cbt_bars WHERE tenant_id=$1 AND name='SYNTHETIC Review Bar'",[tenant])).rows[0].n).toBe(0);
    const ok=(await csvPost(owner,"import-csv","Name,City,Temp\nSYNTHETIC Review Bar,Test City,33").expect(201)).body;
    await owner.post(`/api/cbt/admin/bars/csv-uploads/${ok.id}/approve`).set("Origin",origin).send({}).expect(200);
    await owner.post(`/api/cbt/admin/bars/csv-uploads/${ok.id}/approve`).set("Origin",origin).send({}).expect(409);
  });

  it("matches a bar written a little differently, unless the reviewer says it's a different bar",async()=>{
    const csv="Name,City,Temp\nSynthetic Old Tavern & Grill,Test City,30";
    const plan=(await csvPost(owner,"import-csv/preview",csv).expect(200)).body;
    expect(plan.rows[0]).toMatchObject({status:"reading",likely:{name:"SYNTHETIC Old Tavern",separate:false}});
    expect(plan.summary.likelyDuplicates).toBe(1);
    const apart=(await csvPost(owner,"import-csv/preview",csv,{separate:JSON.stringify([2])}).expect(200)).body;
    expect(apart.rows[0]).toMatchObject({status:"new",likely:{separate:true}});
    const before=await barCount();
    await submitAndApprove(csv);
    expect(await barCount()).toBe(before);
    await submitAndApprove(csv,{},{separate:[2],defaultUnit:"F"});
    expect(await barCount()).toBe(before+1);
  });

  it("explains bad uploads",async()=>{
    expect((await csvPost(owner,"import-csv/preview","").expect(400)).body.message).toMatch(/Upload a CSV/);
    expect((await csvPost(owner,"import-csv/preview","Notes,Other\nx,y").expect(400)).body.message).toMatch(/bar names/);
    expect((await csvPost(owner,"import-csv/preview","Name\n"+"x\n".repeat(1_100_000)).expect(413)).body.message).toMatch(/over 2 MB/);
    expect((await csvPost(owner,"import-csv/preview",SHEET,{mapping:"not json"}).expect(400)).body.message).toBe("Invalid input");
  });
});
