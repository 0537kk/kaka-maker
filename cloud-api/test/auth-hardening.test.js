import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const top=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'kaka-auth-hardening-'));
for(const key of Object.keys(process.env))if(key.startsWith('KAKA_'))delete process.env[key];
Object.assign(process.env,{NODE_ENV:'test',KAKA_DATA_DIR:top,KAKA_DB:path.join(top,'unused.sqlite'),
 KAKA_JWT_SECRET:crypto.randomBytes(32).toString('hex'),KAKA_AUTH_MFA_KEY:crypto.randomBytes(32).toString('hex'),
 KAKA_AI_ENC_KEY:crypto.randomBytes(32).toString('hex'),KAKA_PAYMENT_MODE:'disabled',KAKA_SMS_MODE:'dev'});
after(()=>fs.rmSync(top,{recursive:true,force:true}));
const {openDb,insertRow,row,run}=await import('../src/db.js');
const {buildApp}=await import('../src/app.js');
const {signToken,verifyToken,hashPassword}=await import('../src/auth.js');
const {prepareInitialUsers}=await import('../src/bootstrap.js');
const OLD='Synthetic-Initial-Pw!2026',NEW='Synthetic-changed-Pw!2026',TEMP='Synthetic-temporary-Pw!2026';
const A='/api/auth',M=A+'/mfa',IP='198.51.100.41';
async function fixture(t){
 const dir=fs.mkdtempSync(path.join(top,'case-')),file=path.join(dir,'test.sqlite'),db=openDb(file);
 const org=insertRow(db,'orgs',{name:'Security fixture',status:'active',balance_points:1000});
 let serial=0;const hash=hashPassword(OLD);
 const user=(role,org_id)=>{const id=insertRow(db,'users',{name:'Synthetic '+role,phone:'139'+String(crypto.randomInt(1000000,9999999))+String(++serial%10),role,org_id,status:'active',password_hash:hash});return row(db,'SELECT * FROM users WHERE id=?',[id]);};
 const platform=user('platform_admin',null),manager=user('org_admin',org),teacher=user('teacher',org),student=user('student',org);
 let app=await buildApp({db,cloudDir:path.join(dir,'cloud')});
 const oldToken=new Map([platform,manager,teacher,student].map(u=>[u.id,signToken(u)]));
 const call=(who,method,url,payload,ip=IP)=>app.inject({method,url,payload,remoteAddress:ip,headers:who?{authorization:'Bearer '+(typeof who==='string'?who:oldToken.get(who.id))}:{}});
 const login=(who,password=OLD,ip=IP)=>call(null,'POST',A+'/login',{account:typeof who==='string'?who:who.phone,password},ip);
 t.after(async()=>{await app.close();db.close();fs.rmSync(dir,{recursive:true,force:true})});
 return {db,file,dir,org,platform,manager,teacher,student,user,call,login,oldToken};
}
function error(r,status,code){assert.equal(r.statusCode,status);assert.equal(r.json().error?.code,code);}
function challenge(r,stage){
 assert.equal(r.statusCode,200);
 const d=r.json();assert.equal(d.auth_stage,stage);assert.deepEqual(d.capabilities,[]);
 assert.equal(d.requires_password_change,stage==='password_change_required');assert.equal(d.requires_mfa,stage==='mfa_required');
 assert.ok(d.token&&d.expires_in>0&&d.expires_in<=600);
 assert.equal(Object.hasOwn(d.user,'phone'),false);
 return d.token;
}
function base32(input){
 const alpha='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';let bits=0,acc=0,out=[];
 for(const ch of input){const n=alpha.indexOf(ch);assert.ok(n>=0);acc=(acc<<5)|n;bits+=5;if(bits>=8){bits-=8;out.push((acc>>bits)&255);}}
 return Buffer.from(out);
}
function otp(secret,ms){
 const counter=Buffer.alloc(8);counter.writeBigUInt64BE(BigInt(Math.floor(ms/30000)));
 const h=crypto.createHmac('sha1',base32(secret)).update(counter).digest(),off=h.at(-1)&15;
 return String((h.readUInt32BE(off)&0x7fffffff)%1000000).padStart(6,'0');
}

test('per-account/IP rate limit persists hashed failure buckets across actual service process restart',async t=>{
 const f=await fixture(t);
 for(let i=0;i<10;i++)error(await f.login(f.student,'incorrect credential'),401,'invalid_credentials');
 const limited=await f.login(f.student,OLD);error(limited,429,'too_many_attempts');assert.match(limited.headers['retry-after'],/^\d+$/);
 const r=spawnSync(process.execPath,['--input-type=module','-e',`
 const {openDb}=await import('./cloud-api/src/db.js'),{buildApp}=await import('./cloud-api/src/app.js');
 const db=openDb(process.env.KAKA_DB);const app=await buildApp({db,cloudDir:process.env.KAKA_DATA_DIR});
 const r=await app.inject({method:'POST',url:'/api/auth/login',remoteAddress:process.env.SYNTHETIC_IP,payload:{account:process.env.SYNTHETIC_ACCOUNT,password:process.env.SYNTHETIC_PASSWORD}});
 console.log(JSON.stringify({status:r.statusCode,retry:r.headers['retry-after']}));await app.close();db.close();
 `],{cwd:fileURLToPath(new URL('../..',import.meta.url)),env:{...process.env,KAKA_DB:f.file,SYNTHETIC_IP:IP,SYNTHETIC_ACCOUNT:f.student.phone,SYNTHETIC_PASSWORD:OLD},encoding:'utf8',timeout:30000});
 assert.equal(r.status,0);const result=JSON.parse(r.stdout.trim());assert.equal(result.status,429);
 const buckets=f.db.prepare('SELECT * FROM login_failure_buckets').all();
 assert.equal(buckets.length,2);
 assert.ok(buckets.every(b=>/^[0-9a-f]{64}$/.test(b.digest)));
 assert.equal(JSON.stringify(buckets).includes(f.student.phone),false);assert.equal(JSON.stringify(buckets).includes(IP),false);
});

test('shared classroom IP rejects distributed failed accounts but successful logins do not consume failure budget',async t=>{
 const f=await fixture(t),classIp='198.51.100.56';
 // Several distinct real accounts and repeated correct logins do not spend quota.
 for(const u of [f.manager,f.teacher,f.student])for(let i=0;i<4;i++)assert.equal((await f.login(u,OLD,classIp)).statusCode,200);
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM login_failure_buckets').n,0);
 for(let i=0;i<80;i++){
  const unknown='1390000'+String(i).padStart(4,'0');
  error(await f.login(unknown,'wrong synthetic',classIp),401,'invalid_credentials');
 }
 error(await f.login(f.student,OLD,classIp),429,'too_many_attempts');
 assert.equal((await f.login(f.student,OLD,'198.51.100.57')).statusCode,200);
});

test('new account must use minimum password-change ticket, then real re-login; administrator reset retires old full session',async t=>{
 const f=await fixture(t),created=await f.call(f.manager,'POST','/api/org/accounts',{name:'New synthetic child',phone:'13998765439',role:'student',password:TEMP,status:'active'});
 assert.equal(created.statusCode,201);const u=created.json().data;
 assert.equal(Number(u.must_change_password),1);
 const ticket=challenge(await f.login(u.phone,TEMP),'password_change_required');
 error(await f.call(ticket,'GET',A+'/me'),403,'password_change_required');
 error(await f.call(ticket,'POST','/api/org/ai/chat',{messages:[{role:'user',content:'hello'}]}),403,'password_change_required');
 error(await f.call(ticket,'POST',A+'/password/change',{old_password:TEMP,new_password:TEMP}),400,'weak_password');
 const changed=await f.call(ticket,'POST',A+'/password/change',{old_password:TEMP,new_password:NEW});assert.equal(changed.statusCode,200);
 assert.equal(changed.json().requires_relogin,true);
 error(await f.call(ticket,'GET',A+'/me'),401,'session_revoked');
 const full=await f.login(u.phone,NEW);assert.equal(full.statusCode,200);assert.equal(full.json().auth_stage,'authenticated');
 const reset=await f.call(f.manager,'PUT','/api/org/accounts/'+u.id,{password:TEMP});assert.equal(reset.statusCode,200);
 error(await f.call(full.json().token,'GET',A+'/me'),401,'session_revoked');
 challenge(await f.login(u.phone,TEMP),'password_change_required');
});
test('old accounts stay unlocked, production bootstrap requires initial change, handoff target cannot skip it',async t=>{
 const f=await fixture(t);
 assert.equal((await f.login(f.student)).json().auth_stage,'authenticated');
 assert.equal(row(f.db,'SELECT must_change_password FROM users WHERE id=?',[f.student.id]).must_change_password,0);
 const db=openDb(':memory:');t.after(()=>db.close());
 const env={NODE_ENV:'production',KAKA_BOOTSTRAP_ADMIN_PHONE:'13977776666',KAKA_BOOTSTRAP_ADMIN_PASSWORD:'Strong-Initial-Only-2026!'};
 const boot=prepareInitialUsers(db,path.join(f.dir,'fresh-cloud'),{env});
 assert.equal(row(db,'SELECT must_change_password FROM users WHERE id=?',[boot.user_id]).must_change_password,1);
 const cls=insertRow(f.db,'classes',{org_id:f.org,name:'Synthetic class',teacher_id:f.teacher.id,status:'active'});
 insertRow(f.db,'class_members',{class_id:cls,user_id:f.student.id});
 const series=insertRow(f.db,'course_series',{source:'official',title:'Synthetic',status:'published'}),lesson=insertRow(f.db,'lessons',{series_id:series,title:'Lesson',status:'published'});
 const meet=insertRow(f.db,'meetings',{org_id:f.org,class_id:cls,lesson_id:lesson,opened_by:f.teacher.id,title:'Lesson',state:'live'});
 const handoffPath='/api/org/meetings/'+meet+'/handoff',first=await f.call(f.teacher,'POST',handoffPath,{student_id:f.student.id});assert.equal(first.statusCode,201);
 run(f.db,'UPDATE users SET must_change_password=1 WHERE id=?',[f.student.id]);
 error(await f.call(f.teacher,'POST',handoffPath,{student_id:f.student.id}),403,'password_change_required');
 error(await f.call(null,'POST',A+'/learn-handoff/redeem',{token:first.json().data.token}),401,'invalid_handoff');
});

test('administrator opt-in TOTP is real, short tickets cannot access APIs, replay denied and recovery consumed exactly once',async t=>{
 const f=await fixture(t),fixed=Math.floor(Date.now()/30000)*30000+1000;
 let time=fixed;t.mock.method(Date,'now',()=>time);
 const status=await f.call(f.manager,'GET',M+'/status');assert.equal(status.statusCode,200);assert.equal(status.json().data.enabled,false);
 const start=await f.call(f.manager,'POST',M+'/enroll/start',{current_password:OLD});assert.equal(start.statusCode,200);
 const setup=start.json().data;assert.match(setup.secret_base32,/^[A-Z2-7]+$/);assert.equal(setup.otpauth_uri.startsWith('otpauth://totp/'),true);
 const confirmed=await f.call(f.manager,'POST',M+'/enroll/confirm',{enrollment_id:setup.enrollment_id,code:otp(setup.secret_base32,time)});
 assert.equal(confirmed.statusCode,200);const recovery=confirmed.json().recovery_codes;assert.ok(recovery.length>=6);
 assert.equal(row(f.db,'SELECT secret_ciphertext FROM auth_mfa_accounts WHERE user_id=?',[f.manager.id]).secret_ciphertext.includes(setup.secret_base32),false);
 error(await f.call(f.manager,'GET',A+'/me'),401,'session_revoked');
 time+=30000;
 const login=await f.login(f.manager),pending=challenge(login,'mfa_required');
 error(await f.call(pending,'GET',A+'/me'),403,'mfa_required');
 const verified=await f.call(pending,'POST',M+'/verify',{type:'totp',code:otp(setup.secret_base32,time)});
 assert.equal(verified.statusCode,200);assert.equal(verified.json().auth_stage,'authenticated');
 error(await f.call(pending,'POST',M+'/verify',{type:'totp',code:otp(setup.secret_base32,time)}),401,'mfa_verification_failed');
 const replay=challenge(await f.login(f.manager),'mfa_required');
 error(await f.call(replay,'POST',M+'/verify',{type:'totp',code:otp(setup.secret_base32,time)}),401,'mfa_verification_failed');
 assert.equal((await f.call(replay,'POST',M+'/verify',{type:'recovery',code:recovery[0]})).statusCode,200);
 const third=challenge(await f.login(f.manager),'mfa_required');
 error(await f.call(third,'POST',M+'/verify',{type:'recovery',code:recovery[0]}),401,'mfa_verification_failed');
 const read=await f.call(verified.json().token,'GET',M+'/status');
 assert.equal(read.statusCode,200);assert.equal(read.json().data.recovery_codes_remaining,recovery.length-1);
 assert.equal(JSON.stringify(read.json()).includes(setup.secret_base32),false);
 time+=30000;
 const disabled=await f.call(verified.json().token,'POST',M+'/disable',{current_password:OLD,factor:{type:'totp',code:otp(setup.secret_base32,time)}});
 assert.equal(disabled.statusCode,200);
 error(await f.call(verified.json().token,'GET',A+'/me'),401,'session_revoked');
 assert.equal((await f.login(f.manager)).json().auth_stage,'authenticated');
});

test('v18 migration retains established users and does not invent credentials or enrollment',async t=>{
 const {CURRENT_SCHEMA_VERSION}=await import('../src/db.js'),f=await fixture(t);
 // Construct a real pre-hardening database separately, without changing the
 // live in-memory identity represented by this fixture.
 const file=path.join(f.dir,'old-schema.sqlite');let db=openDb(file);
 const org=insertRow(db,'orgs',{name:'Legacy test organization'});
 const id=insertRow(db,'users',{phone:'13976541019',name:'Established fixture',role:'org_admin',org_id:org,password_hash:hashPassword(OLD),token_version:7});
 const before=row(db,'SELECT password_hash,token_version FROM users WHERE id=?',[id]);
 for(const name of ['auth_mfa_challenges','auth_mfa_enrollments','auth_mfa_recovery_codes','auth_mfa_accounts','login_failure_buckets'])db.exec('DROP TABLE IF EXISTS '+name);
 db.exec('ALTER TABLE users DROP COLUMN must_change_password; PRAGMA user_version=18');db.close();
 db=openDb(file);try{
  assert.equal(row(db,'PRAGMA user_version').user_version,CURRENT_SCHEMA_VERSION);
  assert.deepEqual(row(db,'SELECT password_hash,token_version FROM users WHERE id=?',[id]),before);
  assert.equal(row(db,'SELECT must_change_password FROM users WHERE id=?',[id]).must_change_password,0);
  assert.equal(row(db,'SELECT COUNT(*) n FROM auth_mfa_accounts').n,0);
 }finally{db.close();}
});
test('login failure buckets expire exactly, success clears only pair, shared-IP audit does not retain unknown account',async t=>{
 const f=await fixture(t),fixed=Date.now();let time=fixed;t.mock.method(Date,'now',()=>time);
 error(await f.login(f.student,'wrong'),401,'invalid_credentials');
 error(await f.login('13911111123','wrong'),401,'invalid_credentials');
 assert.equal((await f.login(f.student)).statusCode,200);
 assert.equal(row(f.db,"SELECT failures FROM login_failure_buckets WHERE scope='login_ip'").failures,2);
 assert.equal(row(f.db,"SELECT COUNT(*) n FROM login_failure_buckets WHERE scope='login_pair'").n,1);
 assert.equal(row(f.db,'SELECT phone FROM login_logs WHERE user_id IS NULL ORDER BY id DESC LIMIT 1').phone,null);
 for(let i=0;i<10;i++)error(await f.login(f.student,'wrong'),401,'invalid_credentials');
 time=fixed+599999;const blocked=await f.login(f.student);error(blocked,429,'too_many_attempts');assert.equal(blocked.headers['retry-after'],'1');
 time=fixed+600000;assert.equal((await f.login(f.student)).statusCode,200);
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM login_failure_buckets').n,0);
});
test('cancelled/expired setup cannot enable MFA, unconfigured key fails closed only for enabled users, plaintext production is refused',async t=>{
 const f=await fixture(t),key=process.env.KAKA_AUTH_MFA_KEY,orig=process.env.NODE_ENV;
 const fixed=Math.floor(Date.now()/30000)*30000+1000;let time=fixed;t.mock.method(Date,'now',()=>time);
 const start=async()=>{const r=await f.call(f.manager,'POST',M+'/enroll/start',{current_password:OLD});assert.equal(r.statusCode,200);return r.json().data;};
 let setup=await start();assert.equal((await f.call(f.manager,'POST',M+'/enroll/cancel',{enrollment_id:setup.enrollment_id})).statusCode,200);
 error(await f.call(f.manager,'POST',M+'/enroll/confirm',{enrollment_id:setup.enrollment_id,code:otp(setup.secret_base32,time)}),401,'mfa_verification_failed');
 setup=await start();time+=601000;
 error(await f.call(f.manager,'POST',M+'/enroll/confirm',{enrollment_id:setup.enrollment_id,code:otp(setup.secret_base32,time)}),401,'mfa_verification_failed');
 setup=await start();
 const updated=await f.call(f.manager,'POST',M+'/enroll/confirm',{enrollment_id:setup.enrollment_id,code:otp(setup.secret_base32,time)});
 assert.equal(updated.statusCode,200);
 time+=30000;
 try{
  delete process.env.KAKA_AUTH_MFA_KEY;
  error(await f.login(f.manager),503,'mfa_unavailable');
  assert.equal((await f.login(f.student)).json().auth_stage,'authenticated');
  const s=await f.call(f.platform,'GET',M+'/status');assert.equal(s.statusCode,200);assert.equal(s.json().data.available,false);
  process.env.KAKA_AUTH_MFA_KEY=key+'-wrong-key';
  error(await f.login(f.manager),503,'mfa_unavailable');
  process.env.KAKA_AUTH_MFA_KEY=key;
  const pending=challenge(await f.login(f.manager),'mfa_required');
  process.env.NODE_ENV='production';
  error(await f.call(pending,'POST',M+'/verify',{type:'totp',code:otp(setup.secret_base32,time)}),403,'auth_https_required');
  error(await f.login(f.manager),403,'auth_https_required');
  error(await f.call(f.platform,'GET',M+'/status'),403,'auth_https_required');
 }finally{process.env.NODE_ENV=orig;process.env.KAKA_AUTH_MFA_KEY=key;}
});
test('MFA setup and login challenge rate limits, pending cancellation leaves other session alive, regenerate/revoke require fresh factor',async t=>{
 const f=await fixture(t),fixed=Math.floor(Date.now()/30000)*30000+1000;let time=fixed;t.mock.method(Date,'now',()=>time);
 const setup=(await f.call(f.manager,'POST',M+'/enroll/start',{current_password:OLD})).json().data;
 const confirmed=await f.call(f.manager,'POST',M+'/enroll/confirm',{enrollment_id:setup.enrollment_id,code:otp(setup.secret_base32,time)});
 assert.equal(confirmed.statusCode,200);
 const recovery=confirmed.json().recovery_codes;
 time+=30000;
 const verify=(tok,factor)=>f.call(tok,'POST',M+'/verify',factor);
 const login=async()=>challenge(await f.login(f.manager),'mfa_required');
 const full=(await verify(await login(),{type:'totp',code:otp(setup.secret_base32,time)})).json().token;
 assert.ok(full);
 const cancel=await login();assert.equal((await f.call(cancel,'POST',A+'/logout',{})).statusCode,200);
 error(await verify(cancel,{type:'recovery',code:recovery[0]}),401,'mfa_verification_failed');
 assert.equal((await f.call(full,'GET',A+'/me')).statusCode,200);
 const pending=await login();
 for(let i=0;i<5;i++)error(await verify(pending,{type:'totp',code:'bad'}),401,'mfa_verification_failed');
 const blocked=await verify(pending,{type:'recovery',code:recovery[0]});error(blocked,429,'too_many_attempts');assert.ok(Number(blocked.headers['retry-after'])>0);
 time+=600001;
 const next=await login();assert.equal((await verify(next,{type:'recovery',code:recovery[0]})).statusCode,200);
 error(await f.call(full,'POST',M+'/recovery/regenerate',{current_password:OLD,factor:{type:'recovery',code:recovery[0]}}),401,'mfa_verification_failed');
 const regenerated=await f.call(full,'POST',M+'/recovery/regenerate',{current_password:OLD,factor:{type:'recovery',code:recovery[1]}});
 assert.equal(regenerated.statusCode,200);
 const newCodes=regenerated.json().recovery_codes;assert.equal(newCodes.length,8);assert.ok(newCodes.every(c=>!recovery.includes(c)));
 error(await f.call(full,'GET',A+'/me'),401,'session_revoked');
 const proof=await login();
 error(await verify(proof,{type:'recovery',code:recovery[2]}),401,'mfa_verification_failed');
 const fresh=await verify(proof,{type:'recovery',code:newCodes[0]});assert.equal(fresh.statusCode,200);
 const token=fresh.json().token;
 error(await f.call(token,'POST',A+'/password/change',{old_password:OLD,new_password:NEW,factor:{type:'recovery',code:newCodes[0]}}),401,'mfa_verification_failed');
 assert.equal((await f.call(token,'GET',A+'/me')).statusCode,200);
 assert.equal((await f.call(token,'POST',A+'/sessions/revoke-all',{current_password:OLD,factor:{type:'recovery',code:newCodes[1]}})).statusCode,200);
 error(await f.call(token,'GET',A+'/me'),401,'session_revoked');
});
test('administrator password reset preserves MFA; login must verify MFA before temporary password change',async t=>{
 const f=await fixture(t),fixed=Math.floor(Date.now()/30000)*30000+1000;let time=fixed;t.mock.method(Date,'now',()=>time);
 const setup=(await f.call(f.manager,'POST',M+'/enroll/start',{current_password:OLD})).json().data;
 const confirmed=await f.call(f.manager,'POST',M+'/enroll/confirm',{enrollment_id:setup.enrollment_id,code:otp(setup.secret_base32,time)});
 assert.equal(confirmed.statusCode,200);
 const originalRecovery=confirmed.json().recovery_codes;
 const reset=await f.call(f.platform,'PUT','/api/admin/users/'+f.manager.id,{password:TEMP});
 assert.equal(reset.statusCode,200);
 const pending=challenge(await f.login(f.manager,TEMP),'mfa_required');
 error(await f.call(pending,'POST',A+'/password/change',{old_password:TEMP,new_password:NEW}),403,'mfa_required');
 time+=30000;
 const verified=await f.call(pending,'POST',M+'/verify',{type:'recovery',code:originalRecovery[0]});
 const change=challenge(verified,'password_change_required');
 error(await f.call(change,'GET',A+'/me'),403,'password_change_required');
 assert.equal((await f.call(change,'POST',A+'/password/change',{old_password:TEMP,new_password:NEW})).statusCode,200);
 error(await f.call(change,'GET',A+'/me'),401,'session_revoked');
 const next=challenge(await f.login(f.manager,NEW),'mfa_required');
 const final=await f.call(next,'POST',M+'/verify',{type:'recovery',code:originalRecovery[1]});assert.equal(final.statusCode,200);assert.equal(final.json().auth_stage,'authenticated');
});
