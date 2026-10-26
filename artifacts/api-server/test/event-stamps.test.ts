import {describe,it,expect} from 'vitest';
import {serializeEventStamps} from '../src/server/event-stamps';
describe('member attendance timestamp serialization',()=>{
 it('converts raw PostgreSQL timestamps into an iPhone-safe ISO string',()=>{
  expect(serializeEventStamps([{eventId:'verified-event',eventTitle:'Pop-up',checkedInAt:'2026-10-26 20:00:45.223+00'}])).toEqual([{eventId:'verified-event',eventTitle:'Pop-up',checkedInAt:'2026-10-26T20:00:45.223Z'}]);
 });
 it('preserves attendance identity and handles Date values and timezone offsets',()=>{
  const result=serializeEventStamps([{eventId:'a',eventTitle:'A',checkedInAt:new Date('2026-10-26T20:00:45Z')},{eventId:'b',eventTitle:'B',checkedInAt:'2026-10-26 13:00:45-07'}]);
  expect(result.map(x=>x.checkedInAt)).toEqual(['2026-10-26T20:00:45.000Z','2026-10-26T20:00:45.000Z']);
  expect(result.map(x=>x.eventId)).toEqual(['a','b']);
 });
 it('returns no stamps for no attendance and fails closed for corrupt timestamps',()=>{
  expect(serializeEventStamps([])).toEqual([]);
  for(const checkedInAt of [null,undefined,'','not-a-date'])expect(()=>serializeEventStamps([{eventId:'a',checkedInAt}])).toThrow('Invalid attendance timestamp');
 });
});
