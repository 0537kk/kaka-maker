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
const N='/api/org/guardian-notices',P='/api/guardian/notices',LEG='/api/org/notify-settings';
const message='学习摘要可查看，请登录家长摘要核对。',key=()=>crypto.randomUUID();
async function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'guardian-notices-test-')),db=openDb(path.join(dir,'test.sqlite'));
 const previous={KAKA_GUARDIAN_ENABLED:process.env.KAKA_GUARDIAN_ENABLED,KAKA_GUARDIAN_RATE_SECRET:process.env.KAKA_GUARDIAN_RATE_SECRET};
 process.env.KAKA_GUARDIAN_ENABLED='true';process.env.KAKA_GUARDIAN_RATE_SECRET=crypto.randomBytes(48).toString('hex');
 const org=insertRow(db,'orgs',{name:'Test Org',code:'NT1',balance_points:77}),other=insertRow(db,'orgs',{name:'Other Org',code:'NT2'});
 let n=0;const user=(role,org_id,name='Synthetic')=>insertRow(db,'users',{name,phone:'1399123'+String(++n).padStart(4,'0'),role,org_id,status:'active',password_hash:'fixture'});
 const admin=user('platform_admin',null),staff=user('org_admin',org),otherStaff=user('org_admin',other),teacher=user('teacher',org),a=user('student',org,'Fixture Child A'),b=user('student',org,'Private Child B'),c=user('student',other,'Cross Tenant Child');
 const app=await buildApp({db,cloudDir:path.join(dir,'cloud')});
 const call=async(auth,method,url,payload,status=200,raw=false)=>{
  const h=typeof auth==='number'?'Bearer '+signToken(row(db,'SELECT * FROM users WHERE id=?',[auth])):auth;
  const r=await app.inject({method,url,headers:h?{authorization:h}:{},...(payload===undefined?{}:{payload})});
  if(Array.isArray(status))assert.ok(status.includes(r.statusCode),r.body);else assert.equal(r.statusCode,status,r.body);return raw?r:r.json();
 };
 const parent=async(student=a,actor=staff)=>{
  const i=(await call(actor,'POST','/api/org/guardian-links',{student_id:student,relationship:'parent',consent_verified:true,scope:'learning_summary'},201)).data;
  const l=(await call(null,'POST','/api/guardian/claim',{invite_code:i.invite_code,password:'Synthetic-guardian-password!',confirm_scope:true},201)).data;
  return {link:i.id,auth:'Guardian '+l.session_token,login_id:l.login_id};
 };
 const setting=async(on,actor=staff,extra={},status=200)=>(await call(actor,'PUT',N+'/settings',{internal_enabled:on,confirm:true,...extra},status)).data;
 const pref=async(p,on,status=200,extra={})=>(await call(p.auth,'PUT',P+'/preferences',{internal_enabled:on,confirm:true,...extra},status)).data;
 const notice=async(p,request_id=key(),status=201,actor=staff,extra={})=>(await call(actor,'POST',N,{link_id:p.link,request_id,confirm:true,...extra},status)).data;
 const getNotices=async(p,query='')=>call(p.auth,'GET',P+query);
 const read=async(p,id,status=200,extra={})=>(await call(p.auth,'POST',P+'/'+id+'/read',{confirm:true,...extra},status)).data;
 t.after(async()=>{await app.close();db.close();fs.rmSync(dir,{recursive:true,force:true});for(const [k,v] of Object.entries(previous)){if(v===undefined)delete process.env[k];else process.env[k]=v;}});
 return {db,app,org,other,admin,staff,otherStaff,teacher,a,b,c,call,parent,setting,pref,notice,getNotices,read};
}
test('legacy flags are retained but never authorize actual WeChat or internal notifications',async t=>{
 const f=await fixture(t),db=f.db;
 insertRow(db,'org_notify_settings',{org_id:f.org,master_enabled:1,bound:1,schedule_time:'17:30',updated_at:'2000-01-01'});
 const legacy=(await f.call(f.staff,'GET',LEG)).data;assert.equal(legacy.bound,0);assert.equal(legacy.master_enabled,0);assert.equal(legacy.legacy_unverified,true);assert.equal(legacy.wechat_available,false);
 await f.call(f.staff,'PUT',LEG,{bound:1,master_enabled:1,schedule_time:'18:00'},409);
 assert.equal(row(db,'SELECT bound FROM org_notify_settings WHERE org_id=?',[f.org]).bound,1);
 assert.equal((await f.call(f.staff,'GET',N+'/settings')).data.internal_enabled,false);
 const p=await f.parent();
 const state={mode:'not_connected',available:false,reason:'provider_contract_not_verified'};
 assert.deepEqual((await f.call(p.auth,'GET','/api/guardian/wechat/status')).data,state);assert.deepEqual((await f.call(f.admin,'GET','/api/admin/wechat-notify/status')).data,state);
 await f.call(f.staff,'GET','/api/admin/wechat-notify/status',undefined,403);await f.call(f.staff,'GET','/api/guardian/wechat/status',undefined,401);
 await f.call(p.auth,'POST','/api/guardian/wechat/bind',{openid:'fake'},404);
 await f.call(p.auth,'POST','/api/guardian/wechat/subscribe',{openid:'fake'},404);
 assert.equal(row(db,'SELECT COUNT(*) n FROM guardian_notice_org_settings').n,0);
});
test('both explicit org enable and exact guardian opt-in required; strict roles and tenant, no free text or alternate channels',async t=>{
 const f=await fixture(t),a=await f.parent(),b=await f.parent(f.b),c=await f.parent(f.c,f.otherStaff);
 assert.deepEqual((await f.call(a.auth,'GET',P+'/preferences')).data,{internal_enabled:false,org_enabled:false,wechat_available:false});
 await f.notice(a,key(),409);await f.setting(true,f.staff,{confirm:false},400);await f.setting(true,f.teacher,{},403);await f.setting(true,f.admin,{},403);
 await f.setting(true);assert.equal((await f.call(f.staff,'GET',N+'/recipients')).total,0);
 await f.notice(a,key(),409);await f.pref(a,true,400,{confirm:false});await f.pref(a,true);await f.pref(c,true);
 const rec=await f.call(f.staff,'GET',N+'/recipients');assert.equal(rec.total,1);assert.deepEqual(rec.data[0],{link_id:a.link,student_id:f.a,student_name:'Fixture Child A',relationship:'parent'});
 await f.notice(b,key(),409);await f.notice(c,key(),404);await f.notice(a,key(),404,f.otherStaff);
 for(const extra of [{message:'Injected child name'},{text:'Injected private text'},{channel:'wechat'},{openid:'fake'},{confirm:false},{link_id:'1'}])await f.notice(a,key(),400,f.staff,extra);
 await f.call(f.teacher,'GET',N+'/recipients',undefined,403);await f.call(f.a,'GET',N,undefined,403);await f.call(f.staff,'GET',P,undefined,401);
 const n=await f.notice(a);assert.equal(n.message,message);assert.equal(n.status,'unread');
 assert.ok(!JSON.stringify(n).includes('Fixture Child A'));assert.equal((await f.getNotices(b)).total,0);assert.equal((await f.getNotices(c)).total,0);
 assert.equal(row(f.db,'SELECT balance_points FROM orgs WHERE id=?',[f.org]).balance_points,77);
});
test('strict one guardian account per notification even for same child; read scoped/idempotent, history and opt-out cancel unread only',async t=>{
 const f=await fixture(t),a=await f.parent(),sameChild=await f.parent(),b=await f.parent(f.b);
 await f.setting(true);await f.pref(a,true);await f.pref(sameChild,true);await f.pref(b,true);
 const idempotency=key(),n=await f.notice(a,idempotency);assert.equal((await f.notice(a,idempotency,200)).id,n.id);
 await f.notice(sameChild,idempotency,409);await f.notice(a,key(),429);
 assert.equal((await f.getNotices(a,'?page=1&page_size=20')).total,1);assert.equal((await f.getNotices(sameChild)).total,0);await f.read(sameChild,n.id,404);await f.read(b,n.id,404);
 await f.call(a.auth,'GET',P+'?student_id='+f.b,undefined,400);await f.read(a,n.id,400,{confirm:false});
 const read=await f.read(a,n.id);assert.equal(read.status,'read');assert.equal((await f.read(a,n.id)).read_at,read.read_at);
 const realNow=Date.now;Date.now=()=>realNow()+2*86400000;t.after(()=>{Date.now=realNow;});
 const relogin=(await f.call(null,'POST','/api/guardian/login',{login_id:a.login_id,password:'Synthetic-guardian-password!'})).data;a.auth='Guardian '+relogin.session_token;
 const n2=await f.notice(a);await f.pref(a,false);assert.equal((await f.getNotices(a)).total,0);await f.read(a,n2.id,404);
 const history=await f.call(f.staff,'GET',N);assert.equal(history.total,2);assert.equal(history.data.find(x=>x.id===n2.id).status,'cancelled');
 await f.pref(a,true);const back=await f.getNotices(a);assert.equal(back.total,1);assert.equal(back.data[0].id,n.id);
 await f.notice(a,key(),429);assert.equal((await f.notice(a,idempotency,200)).status,'read');
 const audit=await f.call(f.staff,'GET','/api/org/permission-audit-logs');assert.ok(!JSON.stringify(audit).includes('Fixture Child A'));assert.ok(!JSON.stringify(audit).includes(a.auth));assert.ok(!JSON.stringify(audit).includes(a.login_id));
});
test('institution off blocks new sending only; parent opt-out/revoke lifecycle remains isolated, no revival',async t=>{
 const f=await fixture(t),a=await f.parent();
 await f.setting(true);await f.pref(a,true);const n=await f.notice(a);await f.setting(false);await f.notice(a,key(),409);assert.equal((await f.getNotices(a)).total,1);
 await f.setting(true);
 // A student status change revokes the exact guardian link and pending notices.
 run(f.db,"UPDATE users SET status='disabled' WHERE id=?",[f.a]);assert.equal((await f.call(f.staff,'GET',N+'/recipients')).total,0);
 await f.call(a.auth,'GET',P,undefined,401);
 const old=(await f.call(f.staff,'GET',N)).data.find(x=>x.id===n.id);assert.equal(old.status,'cancelled');
 run(f.db,"UPDATE users SET status='active' WHERE id=?",[f.a]);await f.call(a.auth,'GET',P,undefined,401);
 const newParent=await f.parent();assert.equal((await f.call(newParent.auth,'GET',P+'/preferences')).data.internal_enabled,false);
 await f.notice(newParent,key(),409);
 process.env.KAKA_GUARDIAN_ENABLED='false';assert.equal((await f.call(f.staff,'GET',N+'/settings')).data.guardian_available,false);await f.setting(true,f.staff,{},503);await f.setting(false);await f.call(newParent.auth,'GET',P,undefined,503);
});
test('daily org quota counts all notices, idempotency persists even after cancellation and disable',async t=>{
 const f=await fixture(t),a=await f.parent(),b=await f.parent(f.b);await f.setting(true);await f.pref(a,true);await f.pref(b,true);
 const k=key(),n=await f.notice(a,k);
 // Synthetic historical outbound rows, including cancelled/read, must count.
 const base=row(f.db,'SELECT * FROM guardian_notices WHERE id=?',[n.id]);
 for(let i=0;i<99;i++){const {id,...v}=base;insertRow(f.db,'guardian_notices',{...v,request_digest:crypto.randomBytes(32).toString('hex')});}
 const limited=await f.call(f.staff,'POST',N,{link_id:b.link,request_id:key(),confirm:true},429,true);assert.match(limited.headers['retry-after'],/^\d+$/);
 await f.pref(a,false);await f.setting(false);assert.equal((await f.notice(a,k,200)).status,'cancelled');
 assert.equal((await f.call(f.otherStaff,'GET',N)).total,0);
});
test('v13 migration leaves prior unverified notify settings unchanged, no inferred guardian opt-in',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'notices-migrate-')),file=path.join(dir,'x.sqlite');t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let db=openDb(file);const org=insertRow(db,'orgs',{name:'Old',code:'OLDN'});insertRow(db,'org_notify_settings',{org_id:org,master_enabled:1,bound:1,schedule_time:'19:00'});db.exec('PRAGMA user_version=13');db.close();db=openDb(file);
 assert.equal(row(db,'PRAGMA user_version').user_version,CURRENT_SCHEMA_VERSION);assert.equal(row(db,'SELECT bound FROM org_notify_settings WHERE org_id=?',[org]).bound,1);
 for(const table of ['guardian_notice_org_settings','guardian_notice_preferences','guardian_notices'])assert.equal(row(db,'SELECT COUNT(*) n FROM '+table).n,0);
 db.close();
});

test('production guardian endpoints reject insecure HTTP before reading credentials or reports, untrusted forwarded proto cannot bypass',async t=>{
 const previous={NODE_ENV:process.env.NODE_ENV,KAKA_TRUST_PROXY:process.env.KAKA_TRUST_PROXY};
 process.env.KAKA_TRUST_PROXY='false';
 t.after(()=>{for(const [k,v] of Object.entries(previous)){if(v===undefined)delete process.env[k];else process.env[k]=v;}});
 const f=await fixture(t),p=await f.parent();
 const bearer='Bearer '+signToken(row(f.db,'SELECT * FROM users WHERE id=?',[f.staff]));
 process.env.NODE_ENV='production';
 assert.deepEqual((await f.call(null,'GET','/api/guardian/status')).data,{mode:'disabled',available:false});
 for(const [method,url,headers,payload] of [
  ['POST','/api/guardian/login',{'content-type':'application/json','x-forwarded-proto':'https'},'{"bad":'],
  ['POST','/api/guardian/claim',{'content-type':'application/json'},'{"bad":'],
  ['GET','/api/guardian/summary',{authorization:p.auth,'x-forwarded-proto':'https'},undefined],
  ['GET',P,{authorization:p.auth},undefined],
  ['GET',P+'/preferences',{authorization:p.auth},undefined],
  ['POST','/api/org/guardian-links',{authorization:bearer,'content-type':'application/json'},'{"bad":'],
  ['POST',N,{authorization:bearer,'content-type':'application/json'},'{"bad":'],
  ['GET',N+'/recipients',{authorization:bearer},undefined]
 ]){
  const r=await f.app.inject({method,url,headers,...(payload===undefined?{}:{payload})});
  assert.equal(r.statusCode,403,r.body);assert.equal(r.json().error.code,'guardian_https_required');assert.match(r.headers['cache-control'],/no-store/);
 }
 process.env.NODE_ENV='test';assert.equal((await f.call(p.auth,'GET','/api/guardian/summary')).data.student_name,'Fixture Child A');
});
