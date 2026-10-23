// Separate test entrypoint: never imported by the production build.
import { setMemberSmsVerifierForTests } from './server/member-sms-auth';
const pinned = 'tenvo_club_test_6a5b22e9f27a4252aa0747f77b9a5bdb';
if (process.env.NODE_ENV === 'production' || process.env.REPLIT_DEPLOYMENT === '1' || new URL(process.env.DATABASE_URL!).pathname !== `/${pinned}`) throw new Error('E2E SMS requires the pinned synthetic database');
const allowed = /^\+?171455501(?:2[0-9]|3[0-2])$/;
setMemberSmsVerifierForTests({
 async start(phone) { if (!allowed.test(phone)) throw new Error('Only reserved E2E phone numbers are permitted'); return {sid:'e2e-synthetic-challenge'}; },
 async check(phone,code) { return allowed.test(phone) && code === '867530' ? 'approved' : 'invalid'; }
});
await import('./index');
