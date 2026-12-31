// A fresh database per run; never reads/copies customer tables or updates shared schemas.
import {createRequire} from "node:module";
import {randomUUID} from "node:crypto";
import {readFile,readdir} from "node:fs/promises";
import {spawn} from "node:child_process";
const root = new URL("../../",import.meta.url).pathname;
const {Client} = createRequire(root+"lib/db/package.json")("pg");
let source, target, child, created=false;
const name = "tenvo_cbt_test_"+randomUUID().replaceAll("-","");
function run(command,args,env,cwd=root) {
  return new Promise((resolve,reject)=>{
    child=spawn(command,args,{env,cwd,stdio:["ignore","pipe","pipe"]});
    const redact=x=>String(x).replaceAll(target.href,"[isolated database]").replaceAll(source.href,"[development database]")
      .replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/gi,"[database URL]");
    child.stdout.on("data",x=>process.stdout.write(redact(x)));
    child.stderr.on("data",x=>process.stderr.write(redact(x)));
    child.on("exit",code=>code===0?resolve():reject(new Error("Child command failed")));
    child.on("error",()=>reject(new Error("Child command could not start")));
  });
}
let admin;
async function main(){
  if(process.env.NODE_ENV==="production"||process.env.REPLIT_DEPLOYMENT==="1")throw Error("Production runtime refused; no writes.");
  source=new URL(process.env.DATABASE_URL);
  if(!["127.0.0.1","localhost","helium"].includes(source.hostname))throw Error("Local isolated database cannot be guaranteed; no writes.");
  const adminUrl=new URL(source);adminUrl.pathname="/postgres";
  admin=new Client({connectionString:adminUrl.href});await admin.connect();
  const role=await admin.query("SELECT rolcreatedb,rolsuper FROM pg_roles WHERE rolname=current_user");
  if(!role.rows[0]?.rolcreatedb&&!role.rows[0]?.rolsuper)throw Error("No CREATE DATABASE permission; no writes.");
  target=new URL(source);target.pathname="/"+name;
  await admin.query(`CREATE DATABASE "${name}" TEMPLATE template0`);created=true;
  console.log("Created new empty isolated database "+name);
  const env={...process.env,DATABASE_URL:target.href,CBT_ISOLATED_DATABASE:name,NODE_ENV:"test",RUN_SEED_ON_BOOT:"false",DEV_ECHO_AUTH_CODE:"false",SHIFT4_ENABLED:"false"};
  for(const k of Object.keys(env))if(/SECRET|TOKEN|PASSWORD|STRIPE|TAPPASS|INSTAGRAM|TWILIO|RESEND|REPL_IDENTITY|WEB_REPL_RENEWAL|REPLIT_CONNECTORS_HOSTNAME/i.test(k)&&k!=="DATABASE_URL")delete env[k];
  env.SESSION_SECRET="synthetic-cbt-only-"+randomUUID();
  await run("pnpm",["run","push"],env,root+"lib/db");
  const c=new Client({connectionString:target.href});await c.connect();
  try{
    if((await c.query("SELECT current_database() AS name")).rows[0].name!==name)throw Error("Isolation identity mismatch");
    for(const f of (await readdir(root+"lib/db/migrations")).filter(f=>f.endsWith(".sql")).sort()){
      try{await c.query(await readFile(root+"lib/db/migrations/"+f,"utf8"))}catch(e){throw Error("Disposable migration "+f+" failed ("+e.code+")")}
    }
  }finally{await c.end()}
  if(process.argv.includes("--serve")){
    await run("pnpm",["--filter","@workspace/scripts","exec","tsx","../artifacts/api-server/src/cbt/seed-run.ts"],env);
    env.NODE_ENV="development";env.PORT=process.env.PORT??"8080";
    const origin="https://"+process.env.REPLIT_DEV_DOMAIN;
    env.APP_BASE_URL=origin;env.ADMIN_BASE_URL=origin;env.API_BASE_URL=origin;
    // Nonsecret synthetic login password is supplied via secure project UI only if requested.
    console.log("Synthetic isolated preview only. Stop this runner to drop its database.");
    await run("node",["--enable-source-maps","dist/index.mjs"],env,root+"artifacts/api-server");
  }else{
    env.CBT_TEST_DATABASE="true";env.CLUB_TEST_DATABASE="true";
    const suites=process.argv.includes("--rewards-only")?["rewards-test.integration.test.ts"]:process.argv.includes("--payments-only")?["owner-payments.test.ts","owner-payments.integration.test.ts","payments-format.test.ts","payment-filters.test.ts"]:process.argv.includes("--square-only")?["square.integration.test.ts","square-provider.test.ts","square-live-ui.test.tsx","instagram-provider.test.ts"]:process.argv.includes("--cbt-only")?["cbt.integration.test.ts","cbt-live-business.integration.test.ts","cbt-csv-import.integration.test.ts","cbt-csv-import.test.ts","public-feeds.integration.test.ts","announcements-updates.integration.test.ts","shopify.integration.test.ts","owner-invite.integration.test.ts","staff-password-reset.integration.test.ts","platform.integration.test.ts","view-as-owner.integration.test.ts"]:
      ["cbt.integration.test.ts","cbt-live-business.integration.test.ts","cbt-csv-import.integration.test.ts","cbt-csv-import.test.ts","public-feeds.integration.test.ts","announcements-updates.integration.test.ts","entitlements.integration.test.ts","club.integration.test.ts","club-tiers.integration.test.ts","club-owner-stripe-billing.test.ts","club-owner-stripe-billing-route.test.ts","club-plan-readiness.test.ts","phase4.integration.test.ts","../src/routes/launch-features.test.ts","tenant-modules.integration.test.ts","view-as-owner.integration.test.ts","media-rsvp-video.integration.test.ts","deletion-page.integration.test.ts","pos-purchases.integration.test.ts","brand-manager.test.ts","stripe-merchant-boundary.test.ts"];
    for(const file of suites){
      const source=await readFile(root+"artifacts/api-server/test/"+file,"utf8");
      for(const [,flag] of source.matchAll(/process\.env\.([A-Z][A-Z0-9_]*_TEST_DATABASE)\s*===\s*["']true["']/g))env[flag]="true";
    }
    await run("pnpm",["exec","vitest","run","--maxWorkers=1",...suites.map(s=>"test/"+s)],env,root+"artifacts/api-server");
    // This legacy constraint suite expects a Hammer member already present.
    // Run it AFTER the tier installer suite, which requires owning the exact slug itself.
    if(!process.argv.includes("--cbt-only")&&!process.argv.includes("--square-only")&&!process.argv.includes("--payments-only")&&!process.argv.includes("--rewards-only")){
    const fixture=new Client({connectionString:target.href});await fixture.connect();
    try{
      const hammer=(await fixture.query("INSERT INTO tenants(slug,name,operating_mode) VALUES('hammer-burger','Synthetic Hammer regression fixture','club') ON CONFLICT(slug) DO UPDATE SET name=excluded.name RETURNING id")).rows[0].id;
      await fixture.query("INSERT INTO members(tenant_id,name,email) VALUES($1,'Synthetic Hammer member','synthetic-hammer@example.test')",[hammer]);
    }finally{await fixture.end()}
    await run("pnpm",["exec","vitest","run","src/routes/launch-database.test.ts"],env,root+"artifacts/api-server");
    }
  }
}
for(const signal of ["SIGTERM","SIGINT"])process.on(signal,()=>child?.kill("SIGTERM"));
try{await main()}catch(e){console.error(e.code?"Isolation/setup failure ("+e.code+"); no shared/production writes.":e.message);process.exitCode=1}
finally{if(created){await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);console.log("Dropped disposable database "+name)}await admin?.end()}
