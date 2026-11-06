import {pool} from "@workspace/db";
import bcrypt from "bcryptjs";
import {assertSandbox,type Actor} from "./core";

export async function seedSynthetic(){
  await assertSandbox();
  const hash=await bcrypt.hash("Synthetic-Cold-Beer-Only-2026",10);
  const tenant=(await pool.query("INSERT INTO tenants(slug,name,operating_mode) VALUES('cold-beer-tracker','Cold Beer Tracker · Synthetic sandbox','club') RETURNING id")).rows[0].id as string;
  await pool.query("INSERT INTO cbt_businesses(tenant_id) VALUES($1)",[tenant]);
  const staff=(await pool.query(`INSERT INTO staff_users(tenant_id,email,name,role,password_hash) VALUES
    ($1,'cbt-owner@example.test','Synthetic CBT Owner','owner',$2),
    ($1,'cbt-staff@example.test','Synthetic Location Staff','staff',$2) RETURNING id,role`,[tenant,hash])).rows;
  const members=(await pool.query(`INSERT INTO members(tenant_id,name,email) VALUES
    ($1,'Synthetic Alice','cbt-alice@example.test'),($1,'Synthetic Bob','cbt-bob@example.test'),($1,'Synthetic Moderator','cbt-mod@example.test') RETURNING id`,[tenant])).rows;
  const plan=(await pool.query("INSERT INTO plans(tenant_id,name,program,price_cents,billing_cadence,benefits) VALUES($1,'Synthetic eligibility fixture','club',0,'monthly','[]') RETURNING id",[tenant])).rows[0].id as string;
  await pool.query("INSERT INTO memberships(tenant_id,member_id,plan_id,status,payment_source,current_period_start,current_period_end) VALUES($1,$2,$3,'active','comp',now()-interval '5 years',now()+interval '5 years')",[tenant,members[0].id,plan]);
  const owner:Actor={tenantId:tenant,id:staff.find(s=>s.role==="owner").id,role:"owner"};
  const worker:Actor={tenantId:tenant,id:staff.find(s=>s.role==="staff").id,role:"staff"};
  const actors=members.map(m=>({tenantId:tenant,id:m.id,role:"member"} as Actor));
  await pool.query("INSERT INTO cbt_member_controls(tenant_id,member_id,moderator) VALUES($1,$2,true)",[tenant,actors[2].id]);
  await pool.query("INSERT INTO cbt_stores(tenant_id) VALUES($1)",[tenant]);
  return {tenant,owner,worker,members:actors,plan};
}
