import {randomUUID} from 'node:crypto';
import bcrypt from 'bcryptjs';
import {beforeAll,afterAll,it,expect} from 'vitest';
import request from 'supertest';
import {eq,inArray} from 'drizzle-orm';
import {db} from '@workspace/db';
import {tenants,staffUsers} from '@workspace/db/schema';
import app from '../src/app';
import {setStaffPasswordResetMailerForTests} from '../src/server/staff-password-reset';

const suffix=randomUUID(),password=randomUUID();
let ids:string[]=[],staffIds:string[]=[];
const admin=request.agent(app),owner=request.agent(app);
const sent:Array<{email:string;url:string;businessName:string}>=[];
const tokenOf=(url:string)=>new URLSearchParams(new URL(url).hash.split('?')[1]).get('token')!;
const invitee='client-'+suffix+'@example.test';

beforeAll(async()=>{
 setStaffPasswordResetMailerForTests({async sendReset(){},async sendInvite(email,url,d){sent.push({email,url,businessName:d.businessName})}});
 const rows=await db.insert(tenants).values([{name:'Invite Bar',slug:'inv-a-'+suffix},{name:'Other Bar',slug:'inv-b-'+suffix}]).returning();ids=rows.map(t=>t.id);
 const passwordHash=await bcrypt.hash(password,10);
 const staff=await db.insert(staffUsers).values([{email:'admin-'+suffix+'@example.test',name:'Matt',role:'platform_admin',passwordHash},{email:'owner-'+suffix+'@example.test',name:'Other owner',role:'owner',tenantId:ids[1]!,passwordHash}]).returning();staffIds=staff.map(s=>s.id);
 expect((await admin.post('/api/staff/login').send({email:'admin-'+suffix+'@example.test',password})).status).toBe(200);
 expect((await owner.post('/api/staff/login').send({email:'owner-'+suffix+'@example.test',password})).status).toBe(200);
});
afterAll(async()=>{
 setStaffPasswordResetMailerForTests();
 await db.delete(staffUsers).where(eq(staffUsers.email,invitee));
 await db.delete(staffUsers).where(inArray(staffUsers.id,staffIds));
 await db.delete(tenants).where(inArray(tenants.id,ids));
});

it('only platform admins can invite an owner',async()=>{
 expect((await request(app).post(`/api/platform/tenants/${ids[0]}/invite-owner`).send({name:'Bryan',email:invitee})).status).toBe(401);
 expect((await owner.post(`/api/platform/tenants/${ids[0]}/invite-owner`).send({name:'Bryan',email:invitee})).status).toBe(403);
 expect((await admin.post(`/api/platform/tenants/${ids[0]}/invite-owner`).send({name:'',email:'nope'})).status).toBe(400);
 expect(sent).toHaveLength(0);
});

it('creates the owner, emails a one-time link, and the owner sets their own password and signs in',async()=>{
 const r=await admin.post(`/api/platform/tenants/${ids[0]}/invite-owner`).send({name:'Bryan Client',email:invitee.toUpperCase()});
 expect(r.status).toBe(201);expect(r.body.created).toBe(true);
 const row=await db.query.staffUsers.findFirst({where:eq(staffUsers.email,invitee)});
 expect(row).toMatchObject({role:'owner',tenantId:ids[0],active:true,name:'Bryan Client'});
 expect(sent.at(-1)).toMatchObject({email:invitee,businessName:'Invite Bar'});
 expect(sent.at(-1)!.url).toContain('invite=1');
 // A resend voids the first link.
 const first=tokenOf(sent.at(-1)!.url);
 const again=await admin.post(`/api/platform/tenants/${ids[0]}/invite-owner`).send({name:'Bryan Client',email:invitee});
 expect(again.status).toBe(201);expect(again.body.created).toBe(false);
 const second=tokenOf(sent.at(-1)!.url);
 const newPassword='cold-beer-'+randomUUID();
 expect((await request(app).post('/api/staff/password-reset/confirm').send({token:first,password:newPassword})).status).not.toBe(200);
 expect((await request(app).post('/api/staff/password-reset/confirm').send({token:second,password:newPassword})).status).toBe(200);
 expect((await request(app).post('/api/staff/password-reset/confirm').send({token:second,password:newPassword+'x'})).status).not.toBe(200);
 const login=request.agent(app);
 expect((await login.post('/api/staff/login').send({email:invitee,password:newPassword})).status).toBe(200);
 const me=await login.get('/api/staff/me');expect(me.body.staff.role).toBe('owner');expect(me.body.tenantId).toBe(ids[0]);
});

it('refuses an email that belongs to another business',async()=>{
 const r=await admin.post(`/api/platform/tenants/${ids[0]}/invite-owner`).send({name:'X',email:'owner-'+suffix+'@example.test'});
 expect(r.status).toBe(409);
 const other=await db.query.staffUsers.findFirst({where:eq(staffUsers.email,'owner-'+suffix+'@example.test')});
 expect(other!.tenantId).toBe(ids[1]);
});
