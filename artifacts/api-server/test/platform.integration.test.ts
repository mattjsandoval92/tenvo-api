import {randomUUID} from 'node:crypto';
import bcrypt from 'bcryptjs';
import {beforeAll,afterAll,it,expect} from 'vitest';
import request from 'supertest';
import {eq,inArray} from 'drizzle-orm';
import {db} from '@workspace/db';
import {tenants,staffUsers,members} from '@workspace/db/schema';
import app from '../src/app';
const suffix=randomUUID(),password=randomUUID();
let ids:string[]=[],staffIds:string[]=[];
const admin=request.agent(app),owner=request.agent(app);
beforeAll(async()=>{
 const rows=await db.insert(tenants).values([{name:'Milestone A',slug:'ms-a-'+suffix},{name:'Milestone B',slug:'ms-b-'+suffix}]).returning();ids=rows.map(t=>t.id);
 const passwordHash=await bcrypt.hash(password,10);
 const staff=await db.insert(staffUsers).values([{email:'admin-'+suffix+'@example.test',name:'Test admin',role:'platform_admin',passwordHash},{email:'owner-'+suffix+'@example.test',name:'Test owner',role:'owner',tenantId:ids[0]!,passwordHash}]).returning();staffIds=staff.map(s=>s.id);
 await db.insert(members).values([{tenantId:ids[0]!,email:'member-'+suffix+'@example.test',name:'Only A'},{tenantId:ids[1]!,email:'member-'+suffix+'@example.test',name:'Only B'}]);
 expect((await admin.post('/api/staff/login').send({email:'admin-'+suffix+'@example.test',password})).status).toBe(200);
 expect((await owner.post('/api/staff/login').send({email:'owner-'+suffix+'@example.test',password})).status).toBe(200);
});
afterAll(async()=>{await db.delete(tenants).where(inArray(tenants.id,ids));await db.delete(staffUsers).where(inArray(staffUsers.id,staffIds));});
it('allows an unscoped platform admin session but rejects unscoped tenant data',async()=>{
 expect((await admin.get('/api/staff/me')).status).toBe(200);
 expect((await admin.get('/api/admin/members')).status).toBe(403);
 const result=await admin.get('/api/platform/tenants');expect(result.status).toBe(200);
 expect(result.body.tenants.find((t:{id:string})=>t.id===ids[0]).members).toBe(1);
});
it('rejects owner and anonymous platform access and tenant switching',async()=>{
 expect((await request(app).get('/api/platform/tenants')).status).toBe(401);
 expect((await owner.get('/api/platform/tenants')).status).toBe(403);
 expect((await owner.post('/api/platform/tenants').send({name:'Forbidden',slug:'forbidden'})).status).toBe(403);
 expect((await owner.post('/api/staff/switch-tenant').send({tenantId:ids[1]})).status).toBe(403);
 const result=await owner.get('/api/admin/members').set('X-Tenant-Id',ids[1]!).query({tenantId:ids[1]});expect(result.status).toBe(200);
 expect(JSON.stringify(result.body)).toContain('Only A');expect(JSON.stringify(result.body)).not.toContain('Only B');
});
it('creates an empty tenant and isolates admin context after switching',async()=>{
 const result=await admin.post('/api/platform/tenants').send({name:'New test client',slug:'ms-new-'+suffix});expect(result.status).toBe(201);ids.push(result.body.tenant.id);
 expect((await admin.post('/api/staff/switch-tenant').send({tenantId:ids[1]})).status).toBe(204);
 const data=await admin.get('/api/admin/members');expect(JSON.stringify(data.body)).toContain('Only B');expect(JSON.stringify(data.body)).not.toContain('Only A');
});

it('scopes the dashboard overview to the authenticated tenant', async()=>{
 expect((await request(app).get('/api/admin/overview')).status).toBe(401);
 const result=await owner.get('/api/admin/overview').set('X-Tenant-Id',ids[1]!).query({tenantId:ids[1]});
 expect(result.status).toBe(200);
 expect(result.body.tenant.name).toBe('Milestone A');
 expect(result.body.metrics).toEqual({members:1,memberships:0,redemptions:0,staff:1});
 expect(result.body.members.map((m:{name:string})=>m.name)).toEqual(['Only A']);
 expect(result.body.activity).toEqual([]);
 const switched=await admin.get('/api/admin/overview');
 expect(switched.body.tenant.name).toBe('Milestone B');
 expect(switched.body.members.map((m:{name:string})=>m.name)).toEqual(['Only B']);
});
