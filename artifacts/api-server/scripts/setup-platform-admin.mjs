// Run interactively in the API environment. Never pass passwords as arguments.
import {createRequire} from 'node:module';
import {createInterface, emitKeypressEvents} from 'node:readline';
const requireDb=createRequire(new URL('../../../lib/db/package.json',import.meta.url));
const requireApi=createRequire(new URL('../package.json',import.meta.url));
const {Pool}=requireDb('pg');
const bcrypt=requireApi('bcryptjs');
const email='mattjsandoval92@gmail.com';
if(!process.stdin.isTTY||!process.stdout.isTTY) throw new Error('Use an interactive terminal. Piped passwords are not accepted.');
if(!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL securely to the intended database before running setup.');
const ask=prompt=>new Promise(resolve=>{const rl=createInterface({input:process.stdin,output:process.stdout});rl.question(prompt,value=>{rl.close();resolve(value)});});
async function secret(prompt){
 process.stdout.write(prompt);emitKeypressEvents(process.stdin);process.stdin.setRawMode(true);process.stdin.resume();
 return new Promise((resolve,reject)=>{
  let value='';
  function done(error){process.stdin.off('keypress',key);process.stdin.setRawMode(false);process.stdin.pause();process.stdout.write('\n');if(error)reject(error);else resolve(value);}
  function key(text,k={}){if(k.ctrl&&k.name==='c')return done(new Error('Canceled.'));if(k.name==='return')return done();if(k.name==='backspace'){value=Array.from(value).slice(0,-1).join('');return;}if(!k.ctrl&&!k.meta&&text&&!/[\x00-\x1f\x7f]/.test(text))value+=text;}
  process.stdin.on('keypress',key);
 });
}
let pool;
try{
 console.log(`This creates ${email} as a platform admin with access to ALL client workspaces.\nIt uses this terminal's DATABASE_URL. Replit's development and production databases are separate.\nIt will not change any existing account. No password or database URL will be printed.`);
 const confirmed=await ask('After verifying the intended database, type CREATE PLATFORM ADMIN: ');
 if(confirmed!=='CREATE PLATFORM ADMIN')throw new Error('Canceled.');
 let password=await secret('Choose a password (hidden, 12+ characters): ');
 let repeat=await secret('Repeat password (hidden): ');
 if(password!==repeat)throw new Error('Passwords did not match. No account created.');
 if(password.length<12||Buffer.byteLength(password,'utf8')>72)throw new Error('Use at least 12 characters and no more than 72 UTF-8 bytes. No account created.');
 const hash=await bcrypt.hash(password,12);password='';repeat='';
 pool=new Pool({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:10000});
 const result=await pool.query("INSERT INTO staff_users (email,name,role,password_hash,active,tenant_id) VALUES ($1,$2,'platform_admin',$3,true,NULL) ON CONFLICT (email) DO NOTHING RETURNING id",[email,'Matt Sandoval',hash]);
 if(!result.rowCount)throw new Error('An account with this email already exists. Nothing was changed; use the existing login or a reviewed recovery flow.');
 console.log('Admin created. Sign in at https://multi-tenant-membership-api.replit.app/admin/ using the password you chose.');
}catch(error){console.error(error instanceof Error&& !('code' in error)?error.message:'Database operation failed. No credentials were printed; check database connectivity and schema.');process.exitCode=1;}finally{if(pool)await pool.end();}
