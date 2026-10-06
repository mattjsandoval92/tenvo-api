import { Router } from "express";
import { pool } from "@workspace/db";
import { requireMember, type AuthenticatedMemberRequest } from "../middlewares/auth";
export const signupRouter = Router();
export async function ensureSignupPreferences() {
 await pool.query(`CREATE TABLE IF NOT EXISTS member_signup_preferences (
 member_id uuid PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 email text, marketing_sms boolean NOT NULL DEFAULT false,
 marketing_email boolean NOT NULL DEFAULT false, birthday_burger boolean NOT NULL DEFAULT false,
 birthday date, consent_version text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now())`);
}
signupRouter.post('/me/signup', requireMember, async (req: AuthenticatedMemberRequest, res, next) => {
 const b=req.body;
 if (!req.member.phoneVerifiedAt) {res.status(400).json({message:'Verify your phone before completing signup.'});return;}
 if (!b || typeof b.name!=='string' || b.name.trim().length<2 || b.name.trim().length>80 ||
 ['marketingSms','marketingEmail','birthdayBurger'].some(k=>typeof b[k]!=='boolean') || b.consentVersion!=='signup-2026-10-06-v1') {
 res.status(400).json({message:'Please check your name and preference selections.'});return;
 }
 const email=typeof b.email==='string'?b.email.trim().toLowerCase():'';
 if ((email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) || email.length>254 || (b.marketingEmail&&!email)) {res.status(400).json({message:'Enter a valid email for email offers.'});return;}
 let birthday: string|null=null;
 if(b.birthdayBurger){
 const v=b.birthday;
 const date=typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)?new Date(v+'T00:00:00Z'):null;
 if(!date || !Number.isFinite(date.getTime()) || date.toISOString().slice(0,10)!==v || v>new Date().toISOString().slice(0,10) || Number(v.slice(0,4))<1900){res.status(400).json({message:'Enter a valid birthday.'});return;}
 birthday=v;
 }
 const client=await pool.connect();
 try {
 await client.query('BEGIN');
 await client.query('SELECT id FROM members WHERE id=$1 AND tenant_id=$2 FOR UPDATE',[req.memberId,req.tenantId]);
 // Retrying a completed signup never replaces previously saved consent choices.
 const saved=await client.query(`INSERT INTO member_signup_preferences(member_id,tenant_id,email,marketing_sms,marketing_email,birthday_burger,birthday,consent_version)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(member_id) DO NOTHING RETURNING member_id`,[req.memberId,req.tenantId,email||null,b.marketingSms,b.marketingEmail,b.birthdayBurger,birthday,b.consentVersion]);
 if(saved.rowCount) await client.query('UPDATE members SET name=$1,updated_at=now() WHERE id=$2 AND tenant_id=$3',[b.name.trim(),req.memberId,req.tenantId]);
 await client.query('COMMIT');res.json({saved:true});
 } catch(e){await client.query('ROLLBACK');next(e);}finally{client.release();}
});
signupRouter.get('/me/signup',requireMember,async(req:AuthenticatedMemberRequest,res,next)=>{
 try{const result=await pool.query('SELECT email,marketing_sms,marketing_email,birthday_burger,birthday,consent_version,recorded_at FROM member_signup_preferences WHERE member_id=$1 AND tenant_id=$2',[req.memberId,req.tenantId]);res.json({preferences:result.rows[0]||null});}catch(e){next(e);}
});
