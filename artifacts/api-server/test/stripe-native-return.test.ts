import {afterEach,describe,it,expect,vi} from 'vitest';
import {isAllowedNativeReturn,nativeReturnPage} from '../src/server/native-checkout-return';
import {buildDirectChargeCheckoutParams} from '../src/server/services/stripe-billing';
afterEach(()=>vi.unstubAllEnvs());
const preview='exp://brvan08-mattjsandoval-8081.exp.direct/--/checkout-return';
describe('native checkout return',()=>{
 it('allows only the exact configured sandbox preview and rejects arbitrary destinations',()=>{
  vi.stubEnv('NODE_ENV','test');vi.stubEnv('STRIPE_BILLING_TEST_MODE','true');vi.stubEnv('TENVO_NATIVE_PREVIEW_RETURN_URL',preview);
  expect(isAllowedNativeReturn(preview)).toBe(true);
  for(const value of ['https://evil.example','javascript:alert(1)',preview+'?token=secret',preview+'#hash','exp://evil.example/--/checkout-return',undefined,[],preview+'/'])expect(isAllowedNativeReturn(value)).toBe(false);
  vi.stubEnv('NODE_ENV','production');expect(isAllowedNativeReturn(preview)).toBe(false);
  expect(isAllowedNativeReturn('hammer-rewards://checkout-return')).toBe(true);
 });
 it('builds navigation-only success and cancel bridges without bearer tokens',()=>{
  const params=buildDirectChargeCheckoutParams({tenantId:'tenant',memberId:'member',planId:'plan',stripePriceId:'price',nativeReturnUrl:'hammer-rewards://checkout-return'});
  const success=new URL(params.success_url!);const cancel=new URL(params.cancel_url!);
  expect(success.pathname).toBe('/api/memberships/checkout-return');expect(success.searchParams.get('checkout')).toBe('return');
  expect(cancel.searchParams.get('checkout')).toBe('cancelled');expect(success.searchParams.get('app')).toBe('hammer-rewards://checkout-return');
  expect(success.searchParams.has('token')).toBe(false);expect(success.searchParams.has('memberId')).toBe(false);
  expect(()=>buildDirectChargeCheckoutParams({tenantId:'tenant',memberId:'member',planId:'plan',stripePriceId:'price',nativeReturnUrl:'https://evil.example'})).toThrow();
 });
 it('renders a return action without claiming payment succeeded or requiring web login',()=>{
  const html=nativeReturnPage('hammer-rewards://checkout-return',false);
  expect(html).toContain('hammer-rewards://checkout-return?checkout=return');expect(html).toContain('Do not pay again');expect(html).not.toContain('/admin');expect(html).not.toContain('<script');
 });
});
