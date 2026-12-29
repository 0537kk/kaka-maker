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
const R='/api/org/safety-reports',A='/api/admin/safety-reports',key=()=>crypto.randomUUID();
const text='Synthetic private safety statement; do not log.';
async function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'safety-report-test-')),db=openDb(path.join(dir,'test.sqlite'));
 const previous={KAKA_GUARDIAN_ENABLED:process.env.KAKA_GUARDIAN_ENABLED,KAKA_GUARDIAN_RATE_SECRET:process.env.KAKA_GUARDIAN_RATE_SECRET};
 process.env.KAKA_GUARDIAN_ENABLED='true';process.env.KAKA_GUARDIAN_RATE_SECRET=crypto.randomBytes(48).toString('hex');
 const org=insertRow(db,'orgs',{name:'Synthetic Org',code:'SR1'}),other=insertRow(db,'orgs',{name:'Other Org',code:'SR2'});
 let n=0;const user=(role,org_id,name='Fixture person')=>insertRow(db,'users',{name,phone:'1396155'+String(++n).padStart(4,'0'),role,org_id,status:'active',password_hash:'fixture'});
 const platform=user('platform_admin',null),admin=user('org_admin',org,'Fixture manager'),foreignAdmin=user('org_admin',other),teacher=user('teacher',org,'Fixture teacher'),second=user('teacher',org,'Other teacher'),foreignTeacher=user('teacher',other),student=user('student',org,'Original child label'),peer=user('student',org,'Peer child'),foreign=user('student',other,'Foreign child');
 const cls=insertRow(db,'classes',{org_id:org,name:'Original class',teacher_id:teacher,status:'active'}),cls2=insertRow(db,'classes',{org_id:org,name:'Second class',teacher_id:second,status:'active'}),foreignCls=insertRow(db,'classes',{org_id:other,name:'Foreign class',teacher_id:foreignTeacher,status:'active'});
 const meeting=insertRow(db,'meetings',{org_id:org,class_id:cls,state:'live',opened_by:teacher});
 insertRow(db,'class_members',{class_id:cls,user_id:student});insertRow(db,'class_members',{class_id:cls,user_id:peer});insertRow(db,'class_members',{class_id:foreignCls,user_id:foreign});
 insertRow(db,'meeting_members',{meeting_id:meeting,user_id:student});
 const logs=[];const app=await buildApp({db,cloudDir:path.join(dir,'cloud'),logger:{level:'info',stream:{write:s=>logs.push(String(s))}}});
 const auth=(id,scope)=>'Bearer '+signToken(row(db,'SELECT * FROM users WHERE id=?',[id]),scope);
 async function call(who,method,url,body,status=200,scope){
  const authorization=typeof who==='number'?auth(who,scope):who;
  const res=await app.inject({method,url,headers:authorization?{authorization}:{},...(body===undefined?{}:{payload:body})});
  if(Array.isArray(status))assert.ok(status.includes(res.statusCode),res.body);else assert.equal(res.statusCode,status,res.body);
  return res.json();
 }
 const submit=async(extra={},status=201,who=student,scope)=>(await call(who,'POST',R,{request_id:key(),category:'privacy',audience:'org_only',description:text,confirm_share:true,...extra},status,scope)).data;
 const detail=async(who,id,status=200,scope)=>(await call(who,'GET',R+'/'+id,undefined,status,scope)).data;
 const action=async(who,r,action,more={},status=200)=>(await call(who,'POST',R+'/'+r.id+'/actions',{revision:r.revision,action,confirm:true,...more},status)).data;
 const list=(who,q='')=>call(who,'GET',R+q);
 const shared=()=>submit({category:'classroom',audience:'org_and_class_teacher',class_id:cls});
 t.after(async()=>{await app.close();db.close();fs.rmSync(dir,{recursive:true,force:true});for(const [k,v] of Object.entries(previous)){if(v===undefined)delete process.env[k];else process.env[k]=v;}});
 return {db,app,logs,org,other,platform,admin,foreignAdmin,teacher,second,foreignTeacher,student,peer,foreign,cls,cls2,foreignCls,meeting,auth,call,submit,detail,action,list,shared};
}
test('strict student-only private report, stable idempotency without attachments or actor impersonation, no sensitive audit leakage',async t=>{
 const f=await fixture(t),request_id=key(),r=await f.submit({request_id,class_id:f.cls});
 assert.equal(r.status,'submitted');assert.equal(r.revision,1);assert.equal(r.description,text);assert.equal(r.actions.length,1);assert.equal(r.actions[0].action,'submit');
 assert.equal(r.actions[0].message,null);assert.ok(!Object.hasOwn(r,'student_name'));assert.ok(!Object.hasOwn(r,'student_id'));assert.ok(!Object.hasOwn(r,'org_id'));
 assert.equal((await f.submit({request_id,class_id:f.cls},200)).id,r.id);
 await f.submit({request_id,class_id:f.cls,description:'changed'},409);
 for(const extra of [{confirm_share:false},{student_id:f.peer},{org_id:f.other},{teacher_id:f.second},{attachment:'blob'},{description:'a'.repeat(501)},{description:'x\u202eabc'},{category:'all'},{audience:'everyone'},{category:'privacy',audience:'org_and_class_teacher',class_id:f.cls}])await f.submit(extra,400);
 await f.submit({class_id:f.cls2},403);await f.submit({class_id:f.foreignCls},403);
 for(const who of [f.teacher,f.admin,f.platform])await f.submit({},403,who);
 const own=await f.list(f.student);assert.equal(own.total,1);assert.ok(!JSON.stringify(own).includes(text));assert.ok(!Object.hasOwn(own.data[0],'actions'));
 assert.equal((await f.list(f.peer)).total,0);await f.detail(f.peer,r.id,404);await f.detail(f.foreignAdmin,r.id,404);await f.detail(f.foreign,r.id,404);
 assert.equal((await f.list(f.teacher)).total,0);await f.detail(f.teacher,r.id,404);
 const staff=await f.detail(f.admin,r.id);assert.equal(staff.student_name,'Original child label');assert.equal(staff.student_id,f.student);assert.equal(staff.description,text);
 assert.ok(!JSON.stringify(f.logs).includes(text));
 const audits=await f.call(f.platform,'GET','/api/admin/permission-audit-logs');assert.ok(!JSON.stringify(audits).includes(text));assert.ok(!audits.data.some(x=>String(x.target_type).includes('safety_report')));
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM safety_reports').n,1);
});
test('explicit current classroom teacher only for eligible categories; scoped action lifecycle and immutable response history',async t=>{
 const f=await fixture(t),privateReport=await f.submit({category:'classroom',class_id:f.cls});
 const r=await f.shared();assert.equal(r.audience,'org_and_class_teacher');
 assert.equal((await f.list(f.teacher)).total,1);await f.detail(f.teacher,privateReport.id,404);await f.detail(f.second,r.id,404);await f.detail(f.foreignTeacher,r.id,404);
 await f.submit({category:'technical',audience:'org_and_class_teacher'},400);
 const teacher=await f.detail(f.teacher,r.id);assert.equal(teacher.description,text);assert.equal(teacher.student_id,f.student);assert.equal(teacher.can_close,false);assert.equal(teacher.can_acknowledge,true);
 await f.action(f.student,r,'acknowledge',{},403);await f.action(f.teacher,r,'close',{},403);
 await f.action(f.teacher,r,'reply',{response:''},400);await f.action(f.teacher,r,'acknowledge',{confirm:false},400);
 const ack=await f.action(f.teacher,r,'acknowledge');assert.equal(ack.status,'handling');assert.equal(ack.revision,2);await f.action(f.teacher,r,'reply',{response:'Stale response'},409);
 const replied=await f.action(f.teacher,ack,'reply',{response:'Synthetic private reply'});assert.equal(replied.status,'replied');assert.equal(replied.revision,3);
 const orgReply=await f.action(f.admin,replied,'reply',{response:'Institution follow-up'});assert.equal(orgReply.revision,4);
 const closed=await f.action(f.admin,orgReply,'close',{response:'Internal handling concluded'});assert.equal(closed.status,'closed');assert.equal(closed.revision,5);
 assert.equal(closed.can_reply,false);await f.action(f.teacher,closed,'reply',{response:'After closure'},409);await f.action(f.admin,closed,'close',{},409);
 const own=await f.detail(f.student,r.id);assert.deepEqual(own.actions.map(x=>[x.actor_role,x.action]),[['student','submit'],['teacher','acknowledge'],['teacher','reply'],['org_admin','reply'],['org_admin','close']]);
 assert.equal(own.actions[2].message,'Synthetic private reply');assert.ok(!JSON.stringify(own).includes('actor_id'));
 assert.equal((await f.list(f.admin,'?status=closed&page=1&page_size=1')).total,1);
 assert.ok(!JSON.stringify(f.logs).includes('Synthetic private reply'));
});
test('teacher audience permanently retires on reassignment, membership loss, archive or student identity change; original org retains record',async t=>{
 const f=await fixture(t),r=await f.shared();
 run(f.db,'UPDATE classes SET teacher_id=? WHERE id=?',[f.second,f.cls]);await f.detail(f.teacher,r.id,404);await f.detail(f.second,r.id,404);
 run(f.db,'UPDATE classes SET teacher_id=? WHERE id=?',[f.teacher,f.cls]);await f.detail(f.teacher,r.id,404);
 const r2=await f.shared();run(f.db,'DELETE FROM class_members WHERE class_id=? AND user_id=?',[f.cls,f.student]);await f.detail(f.teacher,r2.id,404);
 insertRow(f.db,'class_members',{class_id:f.cls,user_id:f.student});await f.detail(f.teacher,r2.id,404);
 const r3=await f.shared();run(f.db,"UPDATE classes SET status='archived' WHERE id=?",[f.cls]);run(f.db,"UPDATE classes SET status='active' WHERE id=?",[f.cls]);await f.detail(f.teacher,r3.id,404);
 const r4=await f.shared();run(f.db,"UPDATE users SET status='disabled' WHERE id=?",[f.student]);run(f.db,"UPDATE users SET status='active' WHERE id=?",[f.student]);await f.detail(f.teacher,r4.id,404);
 const r5=await f.shared();
 run(f.db,'UPDATE users SET org_id=?,name=? WHERE id=?',[f.other,'New private institution name',f.student]);
 await f.detail(f.student,r5.id,404);await f.detail(f.foreignAdmin,r5.id,404);await f.detail(f.teacher,r5.id,404);
 const original=await f.detail(f.admin,r5.id);assert.equal(original.student_name,'Original child label');assert.ok(!JSON.stringify(original).includes('New private institution name'));assert.equal((await f.list(f.admin)).total,5);
 run(f.db,'UPDATE users SET org_id=? WHERE id=?',[f.org,f.student]);await f.detail(f.teacher,r5.id,404);
 assert.ok((await f.detail(f.student,r5.id)).description===text);
});
test('strict handoff permits only exact report POST in trusted live joined class with immutable non-history receipt',async t=>{
 const f=await fixture(t),scope={meeting_id:f.meeting,class_id:f.cls},request_id=key();
 const r=await f.submit({category:'technical',audience:'org_and_class_teacher',request_id},201,f.student,scope);
 assert.equal(r.class_id,f.cls);assert.equal(r.status,'submitted');assert.ok(!Object.hasOwn(r,'description'));assert.ok(!Object.hasOwn(r,'actions'));
 await f.submit({category:'classroom',audience:'org_and_class_teacher',class_id:f.cls2},403,f.student,scope);
 await f.call(f.student,'GET',R,undefined,403,scope);await f.detail(f.student,r.id,403,scope);
 await f.call(f.student,'POST',R+'/'+r.id+'/actions',{revision:r.revision,action:'reply',response:'forged',confirm:true},403,scope);
 await f.action(f.admin,r,'reply',{response:'Sensitive later reply'});
 const replay=await f.submit({category:'technical',audience:'org_and_class_teacher',request_id},200,f.student,scope);
 assert.equal(replay.id,r.id);assert.equal(replay.status,'submitted');assert.equal(replay.revision,1);assert.ok(!JSON.stringify(replay).includes('Sensitive later reply'));
 assert.equal((await f.detail(f.student,r.id)).status,'replied');
 run(f.db,"UPDATE meetings SET state='ended' WHERE id=?",[f.meeting]);await f.submit({},401,f.student,scope);
});
test('revision CAS serializes concurrent actions; no editing/deletion or direct SQLite replace of report/history',async t=>{
 const f=await fixture(t),r=await f.shared();
 const pair=await Promise.all([f.action(f.teacher,r,'reply',{response:'Reply A'},[200,409]),f.action(f.admin,r,'close',{response:'Close B'},[200,409])]);assert.equal(pair.filter(Boolean).length,1);
 const current=await f.detail(f.admin,r.id);assert.equal(current.revision,2);assert.equal(current.actions.length,2);
 for(const method of ['PUT','PATCH','DELETE'])await f.call(f.admin,method,R+'/'+r.id,{description:'edited'},404);
 assert.throws(()=>run(f.db,'UPDATE safety_reports SET description=? WHERE id=?',['forged',r.id]));assert.throws(()=>run(f.db,'DELETE FROM safety_reports WHERE id=?',[r.id]));
 assert.throws(()=>run(f.db,'UPDATE safety_report_actions SET message=? WHERE report_id=?',['forged',r.id]));assert.throws(()=>run(f.db,'DELETE FROM safety_report_actions WHERE report_id=?',[r.id]));
 for(const [table,where] of [['safety_reports','id'],['safety_report_actions','report_id']]){
  const v=row(f.db,'SELECT * FROM '+table+' WHERE '+where+'=? LIMIT 1',[r.id]),keys=Object.keys(v);
  assert.throws(()=>run(f.db,'INSERT OR REPLACE INTO '+table+'('+keys.join(',')+') VALUES('+keys.map(()=>'?').join(',')+')',keys.map(k=>v[k])));
 }
});
test('platform only anonymous global period counts, no detail or filters, valid guardian independently denied',async t=>{
 const f=await fixture(t),actual=Date.now;
 try{Date.now=()=>actual()-40*86400000;await f.submit({description:'Forty day old private statement'});}finally{Date.now=actual;}
 const recent=await f.shared();await f.action(f.teacher,recent,'acknowledge');
 await f.submit({category:'other'},201,f.foreign);
 const s30=(await f.call(f.platform,'GET',A+'/summary?period_days=30')).data,s90=(await f.call(f.platform,'GET',A+'/summary?period_days=90')).data;
 assert.equal(s30.total,2);assert.deepEqual(s30.counts,{submitted:1,handling:1,replied:0,closed:0});assert.equal(s90.total,3);assert.equal(s90.period_days,90);
 const json=JSON.stringify(s90);assert.ok(!/student_id|student_name|org_id|class_name|description|request_id|private statement/.test(json));
 await f.call(f.platform,'GET',A+'/summary?period_days=30&org_id='+f.org,undefined,400);
 await f.call(f.platform,'GET',A+'/summary?period_days=7',undefined,400);
 await f.call(f.platform,'GET',A+'/'+recent.id,undefined,404);await f.call(f.platform,'GET',R,undefined,403);
 await f.call(f.admin,'GET',A+'/summary?period_days=30',undefined,403);
 const i=(await f.call(f.admin,'POST','/api/org/guardian-links',{student_id:f.student,relationship:'parent',consent_verified:true,scope:'learning_summary'},201)).data;
 const g=(await f.call(null,'POST','/api/guardian/claim',{invite_code:i.invite_code,password:'Synthetic-report-guardian',confirm_scope:true},201)).data;
 await f.call('Guardian '+g.session_token,'GET',R,undefined,401);await f.call('Guardian '+g.session_token,'GET',R+'/'+recent.id,undefined,401);
});
test('v15 additive migration leaves existing records unchanged and no report or unverified sharing inferred',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'safety-report-migrate-')),file=path.join(dir,'x.sqlite');t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let db=openDb(file);const org=insertRow(db,'orgs',{name:'Existing Org',code:'SRM',balance_points:77});db.exec('PRAGMA user_version=15');db.close();db=openDb(file);
 assert.equal(row(db,'PRAGMA user_version').user_version,CURRENT_SCHEMA_VERSION);assert.equal(row(db,'SELECT balance_points FROM orgs WHERE id=?',[org]).balance_points,77);assert.equal(row(db,'SELECT COUNT(*) n FROM safety_reports').n,0);assert.equal(row(db,'SELECT COUNT(*) n FROM safety_report_actions').n,0);
 insertRow(db,'safety_reports',{org_id:org,student_id:999,student_name:'Unverified fixture',request_digest:'a'.repeat(64),category:'other',audience:'org_only',description:'Imported fixture',status:'submitted',revision:1,created_ms:1,updated_ms:1});
 db.exec('PRAGMA user_version=15');db.close();assert.throws(()=>openDb(file),/学生安全报告迁移/);
 db=new DatabaseSync(file);assert.equal(row(db,'PRAGMA user_version').user_version,15);assert.equal(row(db,'SELECT COUNT(*) n FROM safety_reports').n,1);db.close();
});

test('production safety report endpoints require HTTPS before body parsing; untrusted forwarding rejected and no external delivery',async t=>{
 const prior={NODE_ENV:process.env.NODE_ENV,KAKA_TRUST_PROXY:process.env.KAKA_TRUST_PROXY};
 process.env.KAKA_TRUST_PROXY='false';t.after(()=>{for(const [k,v] of Object.entries(prior)){if(v===undefined)delete process.env[k];else process.env[k]=v;}});
 const f=await fixture(t),studentAuth=f.auth(f.student),adminAuth=f.auth(f.admin),platformAuth=f.auth(f.platform);
 const oldFetch=globalThis.fetch;let external=0;globalThis.fetch=async()=>{external++;throw new Error('Safety reports must never contact an external service');};t.after(()=>{globalThis.fetch=oldFetch;});
 const r=await f.shared();await f.action(f.admin,r,'reply',{response:'Only in-app'});
 assert.equal(external,0);assert.equal(row(f.db,'SELECT COUNT(*) n FROM inbox_messages').n,0);assert.equal(row(f.db,'SELECT COUNT(*) n FROM guardian_notices').n,0);
 process.env.NODE_ENV='production';
 for(const [method,url,authorization,payload] of [['POST',R,studentAuth,'{"broken":'],['POST',R+'/'+r.id+'/actions',adminAuth,'{"broken":'],['GET',R,studentAuth,undefined],['GET',R+'/'+r.id,adminAuth,undefined],['GET',A+'/summary?period_days=30',platformAuth,undefined]]){
  const headers={authorization,'x-forwarded-proto':'https',...(payload===undefined?{}:{'content-type':'application/json'})};
  const resp=await f.app.inject({method,url,headers,...(payload===undefined?{}:{payload})});
  assert.equal(resp.statusCode,403,resp.body);assert.equal(resp.json().error.code,'safety_report_https_required');assert.match(resp.headers['cache-control'],/no-store/);
 }
 process.env.NODE_ENV='test';assert.equal((await f.detail(f.student,r.id)).description,text);
});
