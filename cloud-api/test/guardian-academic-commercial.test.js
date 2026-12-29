import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'guardian-academic-'));
for(const k of Object.keys(process.env))if(k.startsWith('KAKA_'))delete process.env[k];
Object.assign(process.env,{NODE_ENV:'test',KAKA_DATA_DIR:tmp,KAKA_DB:path.join(tmp,'fixture.sqlite'),KAKA_JWT_SECRET:crypto.randomBytes(48).toString('hex'),KAKA_GUARDIAN_ENABLED:'true',KAKA_GUARDIAN_RATE_SECRET:crypto.randomBytes(48).toString('hex'),KAKA_PAYMENT_MODE:'disabled',KAKA_SMS_MODE:'disabled'});
after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
const {openDb,row,rows,run,insertRow,CURRENT_SCHEMA_VERSION}=await import('../src/db.js');
const {buildApp}=await import('../src/app.js');const {signToken}=await import('../src/auth.js');
const P='/api/org/guardian-academic-permissions',A='/api/guardian/academic-permission',S='/api/guardian/academic-summary',R='/api/org/guardian-academic-summary',C='/api/admin/commercial/channels/status',date=n=>new Date(n).toISOString();
async function fixture(t){
 let clock=Math.floor(Date.now()/60000)*60000;t.mock.method(Date,'now',()=>clock);
 const db=openDb(':memory:'),org=insertRow(db,'orgs',{name:'Synthetic guardian org',balance_points:300}),foreign=insertRow(db,'orgs',{name:'Private other org'});
 let i=0;const u=(role,org_id,name)=>insertRow(db,'users',{org_id,role,name,phone:'13800002'+String(++i).padStart(3,'0'),status:'active',password_hash:'fixture'});
 const admin=u('org_admin',org,'Admin fixture'),teacher=u('teacher',org,'PRIVATE_TEACHER'),student=u('student',org,'Bound fixture'),peer=u('student',org,'PRIVATE_PEER'),other=u('org_admin',foreign,'Foreign'),platform=u('platform_admin',null,'Platform');
 const cls=insertRow(db,'classes',{org_id:org,name:'PRIVATE_CLASS',teacher_id:teacher});for(const id of [student,peer])insertRow(db,'class_members',{class_id:cls,user_id:id});
 const series=insertRow(db,'course_series',{source:'official',title:'PRIVATE_COURSE'}),lesson=insertRow(db,'lessons',{series_id:series,title:'PRIVATE_LESSON'});
 const app=await buildApp({db,cloudDir:path.join(tmp,'cloud')});t.after(async()=>{await app.close();db.close();});
 const call=async(actor,method,url,payload,status=200)=>{const r=await app.inject({method,url,headers:actor?{authorization:typeof actor==='string'?actor:'Bearer '+signToken(row(db,'SELECT * FROM users WHERE id=?',[actor]))}:{},...(payload===undefined?{}:{payload})});assert.equal(r.statusCode,status,r.body);return r.json().data??r.json();};
 async function invite(id=student){const l=await call(admin,'POST','/api/org/guardian-links',{student_id:id,scope:'learning_summary',relationship:'parent',consent_verified:true},201);const s=await call(null,'POST','/api/guardian/claim',{invite_code:l.invite_code,password:'Synthetic guardian fixture password 2026!',confirm_scope:true},201);return {id:l.id,token:'Guardian '+s.session_token};}
 async function classFact(){
  const start=clock+3600000,end=start+3600000;
  for(const [id,n] of [[student,7],[peer,30]])await call(admin,'POST','/api/org/academic/lesson-credits/grants',{student_id:id,units:n,reason:'PRIVATE_GRANT_REASON',request_id:'fixture-guardian-grant-'+id,confirm:true},201);
  const session=await call(admin,'POST','/api/org/academic/sessions',{request_id:'fixture-guardian-session-01',class_id:cls,teacher_id:teacher,lesson_id:lesson,start_at:date(start),end_at:date(end),room_label:'PRIVATE_ROOM',lesson_units:2,confirm:true},201);
  clock=end+1000;const current=await call(teacher,'GET','/api/org/academic/sessions/'+session.id);
  const a=await call(teacher,'PUT','/api/org/academic/sessions/'+session.id+'/attendance',{revision:current.revision,rows:[{student_id:student,status:'late',note:'PRIVATE_ATTENDANCE'},{student_id:peer,status:'present'}],confirm:true});
  await call(admin,'POST','/api/org/academic/sessions/'+session.id+'/settle',{revision:a.revision,request_id:'fixture-guardian-settle-01',confirm:true});
 }
 return {db,app,org,foreign,admin,teacher,student,peer,platform,other,call,invite,classFact};
}
test('real academic settlement and guardian dual consent: no legacy expansion, one child only, report immutable aggregate and separate revocation',async t=>{
 const f=await fixture(t);await f.classFact();const a=await f.invite(),b=await f.invite(f.peer);
 const old=await f.call(a.token,'GET','/api/guardian/summary');assert.equal(old.scope,'learning_summary');assert.equal(Object.hasOwn(old,'academic'),false);
 const initial=await f.call(a.token,'GET',A);assert.equal(initial.available,false);assert.equal(initial.revision,0);
 await f.call(a.token,'GET',S,undefined,403);
 await f.call(a.token,'PUT',A,{enabled:true,revision:0,confirm:true},409);
 const gbody={enabled:true,revision:0,confirm:true,guardian_permission_verified:true};
 await f.call(f.other,'PUT',P+'/'+a.id,gbody,404);await f.call(f.teacher,'PUT',P+'/'+a.id,gbody,403);
 const org=await f.call(f.admin,'PUT',P+'/'+a.id,gbody);assert.equal(org.org_authorized,true);assert.equal(org.available,false);
 await f.call(a.token,'GET',S,undefined,403);
 await f.call(a.token,'PUT',A,{enabled:true,revision:0,confirm:true},409);
 const active=await f.call(a.token,'PUT',A,{enabled:true,revision:org.revision,confirm:true});assert.equal(active.available,true);
 const report=await f.call(a.token,'GET',S);assert.deepEqual(report.attendance,{total:1,present:0,late:1,absent:0,excused:0,makeup_attended:0});
 assert.deepEqual(report.lesson_credits,{has_records:true,consumed_units:2,remaining_units:5});assert.doesNotMatch(JSON.stringify(report),/PRIVATE_|peer|phone|teacher_id|student_id|reason|session_id|balance_points/i);
 assert.deepEqual((await f.call(f.admin,'GET',R+'?student_id='+f.student)),report);
 await f.call(f.teacher,'GET',R+'?student_id='+f.student,undefined,403);await f.call(f.other,'GET',R+'?student_id='+f.student,undefined,404);
 await f.call(f.admin,'GET',S,undefined,401);await f.call(b.token,'GET',S,undefined,403);await f.call(a.token,'GET',S+'?student_id='+f.peer,undefined,400);
 const revoked=await f.call(a.token,'PUT',A,{enabled:false,revision:active.revision,confirm:true});assert.equal(revoked.available,false);assert.equal(revoked.org_authorized,true);
 await f.call(a.token,'GET',S,undefined,403);assert.equal((await f.call(a.token,'GET','/api/guardian/summary')).scope,'learning_summary');
 const reenabled=await f.call(a.token,'PUT',A,{enabled:true,revision:revoked.revision,confirm:true});
 const removed=await f.call(f.admin,'PUT',P+'/'+a.id,{enabled:false,revision:reenabled.revision,confirm:true});assert.equal(removed.guardian_authorized,false);
 const again=await f.call(f.admin,'PUT',P+'/'+a.id,{...gbody,revision:removed.revision});assert.equal(again.guardian_authorized,false);await f.call(a.token,'GET',S,undefined,403);
 assert.equal(row(f.db,'SELECT balance_points FROM orgs WHERE id=?',[f.org]).balance_points,300);
 assert.doesNotMatch(JSON.stringify(rows(f.db,'SELECT * FROM guardian_academic_events')),/PRIVATE_|token|password|reason/i);
});
test('independent base link revocation continues to retire the extension; commercial readiness platform only, never fake external channel',async t=>{
 const f=await fixture(t),a=await f.invite();
 const x=await f.call(f.admin,'PUT',P+'/'+a.id,{enabled:true,revision:0,confirm:true,guardian_permission_verified:true});await f.call(a.token,'PUT',A,{enabled:true,revision:x.revision,confirm:true});
 await f.call(f.admin,'POST','/api/org/guardian-links/'+a.id+'/revoke',{confirm:true});await f.call(a.token,'GET',S,undefined,401);
 assert.deepEqual(Object.values(row(f.db,'SELECT org_authorized,guardian_authorized FROM guardian_academic_permissions WHERE link_id=?',[a.id])),[0,0]);
 const another=await f.invite();assert.equal((await f.call(another.token,'GET',A)).available,false);
 const channels=await f.call(f.platform,'GET',C);assert.equal(channels.external_verification,'not_performed');assert.equal(channels.wechat_subscription.available,false);assert.equal(channels.wechat_subscription.reason,'provider_contract_not_verified');assert.equal(channels.sms.mode,'disabled');assert.equal(channels.payment.mode,'disabled');assert.equal(channels.payment.refunds_enabled,false);
 await f.call(f.admin,'GET',C,undefined,403);await f.call(a.token,'GET',C,undefined,401);
 assert.doesNotMatch(JSON.stringify(channels),/secret|appid|merchant_id|api_key|token|openid|url/i);
});

test('legacy v26 guardian links migrate without any new authorization, no channel status treats dev as formal readiness',async t=>{
 const file=path.join(tmp,'old-v26-fixture.sqlite');let db=openDb(file);
 const org=insertRow(db,'orgs',{name:'Legacy fixture'}),admin=insertRow(db,'users',{org_id:org,role:'org_admin',name:'Legacy admin',phone:'13800002991',password_hash:'fixture'}),student=insertRow(db,'users',{org_id:org,role:'student',name:'Legacy student',phone:'13800002992',password_hash:'fixture'});
 const link=insertRow(db,'guardian_links',{org_id:org,student_id:student,issued_by:admin,relationship:'parent',scope:'learning_summary',consent_verified:1,status:'pending',invite_digest:'0'.repeat(64),created_ms:Date.now(),invite_expires_ms:Date.now()+86400000});
 const old=row(db,'SELECT * FROM guardian_links WHERE id=?',[link]);
 db.exec('DROP TRIGGER guardian_academic_base_revoke; DROP TABLE guardian_academic_events; DROP TABLE guardian_academic_permissions; PRAGMA user_version=30');db.close();db=openDb(file);
 try{assert.equal(row(db,'PRAGMA user_version').user_version,CURRENT_SCHEMA_VERSION);assert.deepEqual(row(db,'SELECT * FROM guardian_links WHERE id=?',[link]),old);assert.equal(row(db,'SELECT COUNT(*) n FROM guardian_academic_permissions').n,0);
  const {commercialChannelsStatus}=await import('../src/routes/guardian-academic.js');const prev=process.env.NODE_ENV;
  process.env.KAKA_SMS_MODE='dev';process.env.KAKA_PAYMENT_MODE='dev';
  try{const demo=commercialChannelsStatus(db);assert.equal(demo.sms.mode,'dev');assert.equal(demo.sms.configuration_ready,false);assert.equal(demo.payment.mode,'dev');assert.equal(demo.payment.configuration_ready,false);assert.equal(demo.payment.simulation_allowed,true);
   process.env.NODE_ENV='production';const prod=commercialChannelsStatus(db);assert.equal(prod.sms.mode,'disabled');assert.equal(prod.payment.mode,'disabled');assert.equal(prod.payment.simulation_allowed,false);assert.equal(prod.wechat_subscription.available,false);
  }finally{process.env.NODE_ENV=prev;process.env.KAKA_SMS_MODE='disabled';process.env.KAKA_PAYMENT_MODE='disabled';}
 }finally{db.close();}
});
