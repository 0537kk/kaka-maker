import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {openDb,row,rows,run,insertRow,CURRENT_SCHEMA_VERSION} from '../src/db.js';
import {buildApp} from '../src/app.js';
import {signToken} from '../src/auth.js';
const G='/api/guardian',L='/api/org/guardian-links',S='/api/org/guardian/status';
const password='Synthetic-family-password-123!',date=n=>new Date(Date.now()+n*86400000).toISOString(),tok=()=>crypto.randomBytes(32).toString('base64url');
async function fixture(t,{enabled=true}={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'guardian-test-')),db=openDb(path.join(dir,'test.sqlite'));
 const previous={KAKA_GUARDIAN_ENABLED:process.env.KAKA_GUARDIAN_ENABLED,KAKA_GUARDIAN_RATE_SECRET:process.env.KAKA_GUARDIAN_RATE_SECRET};
 process.env.KAKA_GUARDIAN_ENABLED=enabled?'true':'false';process.env.KAKA_GUARDIAN_RATE_SECRET=crypto.randomBytes(48).toString('hex');
 const org=insertRow(db,'orgs',{name:'Fixture Org',code:'GUARD1',balance_points:42}),other=insertRow(db,'orgs',{name:'Other Fixture Org',code:'GUARD2'});
 let n=0;const user=(role,org_id,name='Synthetic fixture')=>insertRow(db,'users',{name,phone:'1398181'+String(++n).padStart(4,'0'),role,org_id,status:'active',password_hash:'fixture'});
 const admin=user('platform_admin',null),orgAdmin=user('org_admin',org),otherAdmin=user('org_admin',other),teacher=user('teacher',org),student=user('student',org,'Bound Child'),studentB=user('student',org,'Other Child'),studentC=user('student',other,'Cross Tenant Child');
 const app=await buildApp({db,cloudDir:path.join(dir,'cloud')});
 const bearer=user=>'Bearer '+signToken(row(db,'SELECT * FROM users WHERE id=?',[user]));
 async function call(auth,method,url,payload,status=200,{ip='198.51.100.10',raw=false}={}){
  const r=await app.inject({method,url,headers:auth?{authorization:typeof auth==='number'?bearer(auth):auth}:{},remoteAddress:ip,...(payload===undefined?{}:{payload})});
  if(Array.isArray(status))assert.ok(status.includes(r.statusCode),r.body);else assert.equal(r.statusCode,status,r.body);return raw?r:r.json();
 }
 const invite=async(student_id=student,extra={},status=201,actor=orgAdmin)=>(await call(actor,'POST',L,{student_id,relationship:'parent',consent_verified:true,scope:'learning_summary',...extra},status)).data;
 const claim=async(i,extra={},status=201,opts={})=>(await call(null,'POST',G+'/claim',{invite_code:i.invite_code,password,confirm_scope:true,...extra},status,opts)).data;
 const login=async(l,extra={},status=200,opts={})=>(await call(null,'POST',G+'/login',{login_id:l.login_id,password,...extra},status,opts)).data;
 const guardian=l=>'Guardian '+l.session_token;
 const list=async(id=student,actor=orgAdmin,status=200)=>call(actor,'GET',L+'?student_id='+id,undefined,status);
 const revoke=async(i,actor=orgAdmin,extra={},status=200)=>(await call(actor,'POST',L+'/'+i.id+'/revoke',{confirm:true,...extra},status)).data;
 t.after(async()=>{await app.close();db.close();fs.rmSync(dir,{recursive:true,force:true});for(const [k,v] of Object.entries(previous)){if(v===undefined)delete process.env[k];else process.env[k]=v;}});
 return {db,app,org,other,admin,orgAdmin,otherAdmin,teacher,student,studentB,studentC,call,bearer,invite,claim,login,guardian,list,revoke};
}
test('feature disabled by default or missing rate secret, no public account/claim access or invitations',async t=>{
 const f=await fixture(t,{enabled:false});
 assert.deepEqual((await f.call(null,'GET',G+'/status')).data,{mode:'disabled',available:false});
 assert.equal((await f.call(f.orgAdmin,'GET',S)).data.available,false);
 await f.invite(f.student,{},503);await f.claim({invite_code:tok()},{},503);await f.call('Guardian '+tok(),'GET',G+'/summary',undefined,503);
 process.env.KAKA_GUARDIAN_ENABLED='true';delete process.env.KAKA_GUARDIAN_RATE_SECRET;
 assert.equal((await f.call(null,'GET',G+'/status')).data.available,false);
 await f.invite(f.student,{},503);
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM guardian_links').n,0);
});
test('invitation scoped to active own student with affirmative consent and exact scope; codes once, never in list/audit/storage',async t=>{
 const f=await fixture(t);
 await f.invite(f.student,{consent_verified:false},400);await f.invite(f.student,{scope:'all'},400);await f.invite(f.student,{relationship:'friend'},400);
 await f.invite(f.studentC,{},404);await f.invite(f.teacher,{},404);await f.invite(f.student,{},403,f.teacher);await f.invite(f.student,{},403,f.admin);
 await f.list(f.studentC,f.orgAdmin,404);await f.call(f.orgAdmin,'GET',L,undefined,400);
 const i=await f.invite();assert.equal(i.status,'pending');assert.match(i.invite_code,/^[A-Za-z0-9_-]{43}$/);assert.ok(Date.parse(i.expires_at)-Date.now()>86300000);
 const list=await f.list();assert.equal(list.total,1);assert.equal(list.data[0].id,i.id);assert.ok(!JSON.stringify(list).includes(i.invite_code));assert.ok(!Object.hasOwn(list.data[0],'invite_code'));
 const stored=rows(f.db,'SELECT * FROM guardian_links');assert.ok(!JSON.stringify(stored).includes(i.invite_code));assert.match(stored[0].invite_digest,/^[a-f0-9]{64}$/);
 const audit=await f.call(f.orgAdmin,'GET','/api/org/permission-audit-logs');assert.ok(!JSON.stringify(audit).includes(i.invite_code));assert.ok(!JSON.stringify(audit).includes('Bound Child'));
 await f.list(f.student,f.otherAdmin,404);await f.revoke(i,f.otherAdmin,{},404);
});
test('single-consume claim, private independent account/session digest and opaque header; old auth roles unchanged',async t=>{
 const f=await fixture(t),i=await f.invite();
 await f.claim(i,{confirm_scope:false},400);await f.claim(i,{password:'short'},400);
 const results=await Promise.all([f.claim(i,{},[201,401]),f.claim(i,{},[201,401])]);
 assert.equal(results.filter(Boolean).length,1);const l=results.find(Boolean);
 assert.match(l.login_id,/^[a-f0-9]{24}$/);assert.match(l.session_token,/^[A-Za-z0-9_-]{43}$/);assert.equal(l.student_name,'Bound Child');assert.ok(Date.parse(l.expires_at)-Date.now()>28700000);
 const list=await f.list();assert.equal(list.data[0].status,'active');assert.equal(list.data[0].expires_at,null);
 for(const table of ['guardian_links','guardian_accounts','guardian_sessions','guardian_rate_events']){
  const blob=JSON.stringify(rows(f.db,'SELECT * FROM '+table));
  for(const privateValue of [i.invite_code,l.login_id,l.session_token,password,'198.51.100.10'])assert.ok(!blob.includes(privateValue),table);
 }
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM guardian_accounts').n,1);
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM guardian_sessions').n,1);
 const me=(await f.call(f.guardian(l),'GET',G+'/me')).data;assert.equal(me.student_name,'Bound Child');assert.equal(me.scope,'learning_summary');
 await f.call(f.bearer(f.student),'GET',G+'/me',undefined,401);await f.call('Bearer '+l.session_token,'GET','/api/auth/me',undefined,401);await f.call(f.guardian(l),'GET','/api/org/works',undefined,401);
 await f.call(f.guardian(l),'GET','/api/org/ai/runtime-config',undefined,[401,404]);await f.call(f.guardian(l),'GET',G+'/summary?student_id='+f.studentB,undefined,400);
 await f.claim(i,{},401);
});
test('expired invitation and revoked credentials fail generically; disabled switch denies and revocation still allowed',async t=>{
 const f=await fixture(t),old=await f.invite();
 run(f.db,'UPDATE guardian_links SET invite_expires_ms=? WHERE id=?',[Date.now()-1,old.id]);await f.claim(old,{},401);
 assert.equal((await f.list()).data.find(x=>x.id===old.id).status,'expired');
 const active=await f.invite(),session=await f.claim(active),relogin=await f.login(session);assert.notEqual(relogin.session_token,session.session_token);
 await f.call(f.guardian(session),'POST',G+'/logout',{},200);await f.call(f.guardian(session),'GET',G+'/summary',undefined,401);await f.call(f.guardian(relogin),'GET',G+'/summary');
 process.env.KAKA_GUARDIAN_ENABLED='false';await f.call(f.guardian(relogin),'GET',G+'/summary',undefined,503);await f.login(session,{},503);await f.invite(f.student,{},503);
 const r=await f.revoke(active);assert.equal(r.status,'revoked');process.env.KAKA_GUARDIAN_ENABLED='true';
 const error=await f.call(f.guardian(relogin),'GET',G+'/summary',undefined,401);const loginError=await f.call(null,'POST',G+'/login',{login_id:session.login_id,password},401);assert.equal(error.error.code,loginError.error.code);
 const another=await f.invite();assert.notEqual(another.id,active.id);
});
test('scope/lifecycle immediately retires invitation and sessions without resurrection after student status/tenant/org changes',async t=>{
 const f=await fixture(t),i=await f.invite(),session=await f.claim(i),pending=await f.invite();
 run(f.db,"UPDATE users SET status='disabled' WHERE id=?",[f.student]);
 await f.call(f.guardian(session),'GET',G+'/summary',undefined,401);await f.claim(pending,{},401);
 run(f.db,"UPDATE users SET status='active' WHERE id=?",[f.student]);await f.login(session,{},401);await f.claim(pending,{},401);
 const fresh=await f.claim(await f.invite());run(f.db,'UPDATE users SET org_id=? WHERE id=?',[f.other,f.student]);await f.call(f.guardian(fresh),'GET',G+'/summary',undefined,401);
 run(f.db,'UPDATE users SET org_id=? WHERE id=?',[f.org,f.student]);await f.call(f.guardian(fresh),'GET',G+'/summary',undefined,401);
 const next=await f.claim(await f.invite());run(f.db,"UPDATE orgs SET status='suspended' WHERE id=?",[f.org]);await f.call(f.guardian(next),'GET',G+'/summary',undefined,401);
 run(f.db,"UPDATE orgs SET status='active' WHERE id=?",[f.org]);await f.call(f.guardian(next),'GET',G+'/summary',undefined,401);
});
test('bounded aggregate last 90 days attendance and recipient latest statuses only, never other child/cross tenant/private raw data',async t=>{
 const f=await fixture(t),db=f.db;
 const cls=insertRow(db,'classes',{org_id:f.org,name:'Private Class',teacher_id:f.teacher}),cross=insertRow(db,'classes',{org_id:f.other,name:'Cross Private Class'});
 function meeting(org_id,class_id,who,when){
  const m=insertRow(db,'meetings',{org_id,class_id,state:'ended',title:'Raw meeting private',started_at:when});
  run(db,'INSERT INTO meeting_members(meeting_id,user_id,joined_at) VALUES(?,?,?)',[m,who,when]);
  return m;
 }
 meeting(f.org,cls,f.student,date(-1));meeting(f.org,cls,f.student,date(-92));meeting(f.org,cls,f.studentB,date(-1));meeting(f.other,cross,f.student,date(-1));meeting(f.org,cross,f.student,date(-1));meeting(f.org,cls,f.student,date(1));
 function assignment(org_id,class_id,student_id,when,status,attempts=[]){
  const a=insertRow(db,'assignments',{org_id,class_id,created_by:f.teacher,title:'Private assignment title',instructions:'Private instruction text',status,created_at:when,published_at:status==='draft'?null:when});
  const rec=insertRow(db,'assignment_recipients',{assignment_id:a,org_id,student_id,assigned_at:when});
  attempts.forEach((status,j)=>insertRow(db,'assignment_submissions',{recipient_id:rec,org_id,assignment_id:a,student_id,attempt_no:j+1,request_id:crypto.randomUUID(),work_id:1,work_revision_id:1,work_title:'Private source work',note:'Private note',feedback:'Private feedback',submitted_at:when,status}));
 }
 for(const [status,attempts] of [['published',[]],['published',['returned','submitted']],['closed',['reviewed']],['published',['returned']]])assignment(f.org,cls,f.student,date(-1),status,attempts);
 assignment(f.org,cls,f.studentB,date(-1),'published',['reviewed']);assignment(f.other,cross,f.student,date(-1),'published',['reviewed']);assignment(f.org,cross,f.student,date(-1),'published',['reviewed']);assignment(f.org,cls,f.student,date(-91),'published',['reviewed']);assignment(f.org,cls,f.student,date(1),'published',['reviewed']);assignment(f.org,cls,f.student,date(-1),'draft',['reviewed']);
 const l=await f.claim(await f.invite()),s=(await f.call(f.guardian(l),'GET',G+'/summary')).data;
 assert.equal(s.student_name,'Bound Child');assert.equal(s.period_days,90);assert.equal(s.attendance.attended_count,1);
 assert.deepEqual(s.assignments,{received_count:4,submitted_count:1,reviewed_count:1,returned_count:1,not_submitted_count:1});
 assert.ok(!/private|other child|cross tenant|feedback|phone|class_id|work_id|student_id/i.test(JSON.stringify(s)));
 assert.equal(row(db,'SELECT balance_points FROM orgs WHERE id=?',[f.org]).balance_points,42);
 const counts=await f.call(f.admin,'GET','/api/admin/guardian-links/summary');assert.ok(!/Bound Child|login_id|student_id|password|session_token/.test(JSON.stringify(counts)));
});
test('persistent per login ID, IP and generic unknown failure apply before verifier; invitation quota, session expiry and rate headers',async t=>{
 const f=await fixture(t),i=await f.invite(),l=await f.claim(i);
 const unknown='a'.repeat(24),bad=await f.call(null,'POST',G+'/login',{login_id:unknown,password:'wrong-password'},401);
 const wrong=await f.call(null,'POST',G+'/login',{login_id:l.login_id,password:'wrong-password'},401);assert.deepEqual(wrong,bad);
 for(let j=0;j<4;j++)await f.call(null,'POST',G+'/login',{login_id:unknown,password:'wrong-password'},401,{ip:'198.51.100.'+(11+j)});
 const limited=await f.call(null,'POST',G+'/login',{login_id:unknown,password:'wrong-password'},429,{ip:'198.51.100.99',raw:true});assert.match(limited.headers['retry-after'],/^\d+$/);
 assert.ok(row(f.db,'SELECT COUNT(*) n FROM guardian_rate_events').n>=6);
 run(f.db,'UPDATE guardian_sessions SET expires_ms=?',[Date.now()-1]);await f.call(f.guardian(l),'GET',G+'/summary',undefined,401);
 for(let j=0;j<4;j++)await f.invite();await f.invite(f.student,{},409);
});
test('v12 migration additive and no pre-existing guardian identity invented',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'guardian-migration-')),file=path.join(dir,'x.sqlite');t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let db=openDb(file);const org=insertRow(db,'orgs',{name:'Old Org',code:'GM',balance_points:77});db.exec('PRAGMA user_version=12');db.close();db=openDb(file);
 assert.equal(row(db,'PRAGMA user_version').user_version,CURRENT_SCHEMA_VERSION);assert.equal(row(db,'SELECT balance_points FROM orgs WHERE id=?',[org]).balance_points,77);assert.equal(row(db,'SELECT COUNT(*) n FROM guardian_links').n,0);db.close();
});

test('old active guardian authorization stays revocable despite long invitation history',async t=>{
 const f=await fixture(t),i=await f.invite();await f.claim(i);const now=Date.now();
 // Synthetic imported history after the active link. Even when presentation
 // history is bounded, a still-authorized old link must never be hidden.
 for(let j=0;j<201;j++)insertRow(f.db,'guardian_links',{org_id:f.org,student_id:f.student,issued_by:f.orgAdmin,scope:'learning_summary',relationship:'parent',consent_verified:1,status:'revoked',created_ms:now,invite_expires_ms:now+86400000,revoked_ms:now});
 const list=await f.list();assert.equal(list.total,202);assert.ok(list.data.some(x=>x.id===i.id&&x.can_revoke&&x.status==='active'));
 await f.revoke(i);assert.equal(row(f.db,'SELECT status FROM guardian_links WHERE id=?',[i.id]).status,'revoked');
});

test('rate admission persists across independent database connections and enforces shared IP/global/day windows',async t=>{
 const f=await fixture(t),unknown='b'.repeat(24);
 for(let j=0;j<5;j++)await f.call(null,'POST',G+'/login',{login_id:unknown,password:'bad-password' },401,{ip:'203.0.113.'+(10+j)});
 const file=rows(f.db,'PRAGMA database_list').find(x=>x.name==='main').file,db2=openDb(file),app2=await buildApp({db:db2});
 try{
  const limit=await app2.inject({method:'POST',url:G+'/login',remoteAddress:'203.0.113.99',payload:{login_id:unknown,password:'bad-password'}});
  assert.equal(limit.statusCode,429);assert.match(limit.headers['retry-after'],/^\d+$/);
 }finally{await app2.close();db2.close();}
 const {guardianConfig,guardianRateKey}=await import('../src/guardian-security.js'),config=guardianConfig(),now=Date.now();
 const ip=guardianRateKey(config,'ip','203.0.113.40');
 for(let j=0;j<30;j++)insertRow(f.db,'guardian_rate_events',{action:'claim',identity_digest:crypto.randomBytes(32).toString('hex'),ip_digest:ip,created_ms:now});
 await f.call(null,'POST',G+'/login',{login_id:'c'.repeat(24),password:'bad-password'},429,{ip:'203.0.113.40'});
 for(let j=0;j<300;j++)insertRow(f.db,'guardian_rate_events',{action:'login',identity_digest:crypto.randomBytes(32).toString('hex'),ip_digest:crypto.randomBytes(32).toString('hex'),created_ms:now});
 await f.call(null,'POST',G+'/login',{login_id:'d'.repeat(24),password:'bad-password'},429,{ip:'203.0.113.99'});
 // Daily admission remains bounded even if all attempts are outside 15min.
 run(f.db,'DELETE FROM guardian_rate_events');
 const login='e'.repeat(24),digest=crypto.createHash('sha256').update('kaka-guardian-login-id-v1\0'+login).digest('hex'),identity=guardianRateKey(config,'login',digest);
 for(let j=0;j<20;j++)insertRow(f.db,'guardian_rate_events',{action:'login',identity_digest:identity,ip_digest:crypto.randomBytes(32).toString('hex'),created_ms:now-3600000-j});
 await f.call(null,'POST',G+'/login',{login_id:login,password:'bad-password'},429,{ip:'203.0.113.99'});
});
test('revoked invitations consume the same persistent student daily issuance quota',async t=>{
 const f=await fixture(t);
 for(let j=0;j<10;j++)await f.revoke(await f.invite());
 const result=await f.call(f.orgAdmin,'POST',L,{student_id:f.student,relationship:'guardian',consent_verified:true,scope:'learning_summary'},429,{raw:true});
 assert.match(result.headers['retry-after'],/^\d+$/);assert.equal(row(f.db,'SELECT COUNT(*) n FROM guardian_links').n,10);
});

test('guardian logout can revoke exact session while global service is OFF, re-enable never restores it',async t=>{
 const f=await fixture(t),a=await f.claim(await f.invite()),b=await f.login(a);
 process.env.KAKA_GUARDIAN_ENABLED='false';
 await f.call(f.guardian(a),'GET',G+'/summary',undefined,503);
 await f.call(f.guardian(a),'POST',G+'/logout',{},200);
 await f.call(f.bearer(f.orgAdmin),'POST',G+'/logout',{},401);
 await f.call('Guardian '+tok(),'POST',G+'/logout',{},401);
 await f.call(f.guardian(b),'POST',G+'/logout?student_id='+f.student,{},400);
 process.env.KAKA_GUARDIAN_ENABLED='true';
 await f.call(f.guardian(a),'GET',G+'/me',undefined,401);
 await f.call(f.guardian(b),'GET',G+'/me');
});
