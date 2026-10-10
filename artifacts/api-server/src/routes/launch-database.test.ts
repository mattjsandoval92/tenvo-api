import {afterAll,describe,it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {pool} from '@workspace/db';
import {ensureLaunchFeatures} from './launch-features';
import {ensurePush} from './push';
describe('launch database constraints (transaction rolled back)',()=>{
 it('initializes additive schemas and enforces one reward per member/period',async()=>{await ensureLaunchFeatures();await ensurePush();const c=await pool.connect();try{await c.query('BEGIN');const m=(await c.query("SELECT m.id,m.tenant_id FROM members m JOIN tenants t ON t.id=m.tenant_id WHERE t.slug='hammer-burger' LIMIT 1")).rows[0];expect(m).toBeTruthy();const period='test-'+randomUUID();await c.query('INSERT INTO member_benefit_redemptions(tenant_id,member_id,benefit_key,period_key,idempotency_key) VALUES($1,$2,$3,$4,$5)',[m.tenant_id,m.id,'birthday_dessert',period,randomUUID()]);await c.query('SAVEPOINT duplicate_check');await expect(c.query('INSERT INTO member_benefit_redemptions(tenant_id,member_id,benefit_key,period_key,idempotency_key) VALUES($1,$2,$3,$4,$5)',[m.tenant_id,m.id,'birthday_dessert',period,randomUUID()])).rejects.toMatchObject({code:'23505'});await c.query('ROLLBACK TO SAVEPOINT duplicate_check');expect((await c.query('SELECT count(*) FROM member_benefit_redemptions WHERE period_key=$1',[period])).rows[0].count).toBe('1');}finally{await c.query('ROLLBACK');c.release()}},20000);
});
afterAll(async()=>{await pool.end()});
