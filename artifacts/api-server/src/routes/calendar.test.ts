import {describe,it,expect} from 'vitest';
import {canonicalZone,eventInstant,monthWindow} from './calendar';
describe('tenant calendar',()=>{
 it('normalizes the client timezone and converts local time',()=>{const z=canonicalZone('america/los_angeles');expect(eventInstant('2026-10-01T11:04',z).toISOString()).toBe('2026-10-01T18:04:00.000Z');});
 it('rejects invalid and DST gap/ambiguous times',()=>{for(const t of ['2026-02-30T12:00','2026-03-08T02:30','2026-11-01T01:30'])expect(()=>eventInstant(t,'America/Los_Angeles')).toThrow();});
 it('uses local month and exclusive next-month boundary',()=>{const w=monthWindow(new Date('2026-11-01T06:30:00Z'));expect(w.key).toBe('2026-10');expect(w.end.toISOString()).toBe('2026-11-01T07:00:00.000Z');});
 it('handles year rollover',()=>expect(monthWindow(new Date('2026-12-15T12:00Z')).end.toISOString()).toBe('2027-01-01T08:00:00.000Z'));
});
