import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';

const temp=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'kaka-account-expiry-'));
for(const key of Object.keys(process.env))if(key.startsWith('KAKA_'))delete process.env[key];
Object.assign(process.env,{NODE_ENV:'test',KAKA_DATA_DIR:temp,KAKA_DB:path.join(temp,'unused.sqlite'),
 KAKA_JWT_SECRET:crypto.randomBytes(32).toString('hex'),KAKA_AI_ENC_KEY:crypto.randomBytes(32).toString('hex'),
 KAKA_PAYMENT_MODE:'disabled',KAKA_SMS_MODE:'dev',KAKA_GUARDIAN_ENABLED:'true',KAKA_GUARDIAN_RATE_SECRET:crypto.randomBytes(32).toString('hex')});
after(()=>fs.rmSync(temp,{recursive:true,force:true}));
const {openDb,insertRow,row,run}=await import('../src/db.js');
const {buildApp}=await import('../src/app.js');
const {signToken,verifyToken,hashPassword}=await import('../src/auth.js');
const {prepareInitialUsers}=await import('../src/bootstrap.js');
const PASSWORD='Synthetic-Account-Expiry-Only!';
const gPwd='Synthetic-Guardian-Expiry-Only!';
const iso=ms=>new Date(ms).toISOString();
const past='1900-01-01T00:00:00.000Z';

async function fixture(t){
 const db=openDb(':memory:');
 const org=insertRow(db,'orgs',{name:'Synthetic school',status:'active'});
 const other=insertRow(db,'orgs',{name:'Synthetic other school',status:'active'});
 const hash=hashPassword(PASSWORD);
 let serial=0;
 function user(role,org_id){
  const id=insertRow(db,'users',{role,org_id,phone:'139'+String(crypto.randomInt(1000000,9999999))+String(++serial),name:role,password_hash:hash,status:'active'});
  return row(db,'SELECT * FROM users WHERE id=?',[id]);
 }
 const keeper=user('platform_admin',null),platform=user('platform_admin',null),manager=user('org_admin',org),teacher=user('teacher',org),student=user('student',org),otherUser=user('org_admin',other);
 const dir=fs.mkdtempSync(path.join(temp,'case-'));
 const app=await buildApp({db,cloudDir:dir});t.after(async()=>{await app.close();db.close();fs.rmSync(dir,{recursive:true,force:true})});
 const tokens=new Map([keeper,platform,manager,teacher,student,otherUser].map(u=>[u.id,signToken(u)]));
 const request=(who,method,url,payload)=>app.inject({method,url,payload,headers:who?{authorization:'Bearer '+(typeof who==='string'?who:tokens.get(who.id))}:{}});
 const guardian=(token,method,url,payload)=>app.inject({method,url,payload,headers:token?{authorization:'Guardian '+token}:{}});
 const set=(u,date)=>run(db,'UPDATE users SET account_expires_at=? WHERE id=?',[date,u.id]);
 const login=u=>request(null,'POST','/api/auth/login',{account:u.phone,password:PASSWORD});
 return {db,org,other,keeper,platform,manager,teacher,student,otherUser,request,guardian,set,login};
}
function denied(response,code,status=403){
 assert.equal(response.statusCode,status);
 assert.equal(response.json().error?.code,code);
 assert.equal(Object.hasOwn(response.json(),'token'),false);
 assert.equal(Object.hasOwn(response.json(),'data'),false);
}

test('old JWT and new login are denied independently for every expired account, including platform administrators',async t=>{
 const f=await fixture(t),targets=[f.platform,f.manager,f.teacher,f.student];
 for(const u of targets)assert.equal((await f.request(u,'GET','/api/auth/me')).statusCode,200);
 for(const u of targets){
  f.set(u,past);
  denied(await f.request(u,'GET','/api/auth/me'),'account_expired');
  denied(await f.request(u,'GET',u.role==='platform_admin'?'/api/admin/orgs':'/api/org/classes'),'account_expired');
  denied(await f.login(u),'account_expired');
  assert.equal(row(f.db,'SELECT status FROM users WHERE id=?',[u.id]).status,'active');
 }
 assert.equal((await f.request(f.keeper,'GET','/api/admin/orgs')).statusCode,200);
 assert.equal((await f.request(f.otherUser,'GET','/api/auth/me')).statusCode,200);
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM users WHERE org_id=?',[f.org]).n,3);
});
test('invalid persisted expiry fails closed and legacy valid_until/package expiry do not govern login',async t=>{
 const f=await fixture(t);
 run(f.db,'UPDATE users SET valid_until=?,package_expire_at=? WHERE id=?',['1900-01-01','1900-01-01',f.student.id]);
 assert.equal((await f.request(f.student,'GET','/api/auth/me')).statusCode,200);
 for(const malformed of ['2026-01-01','2026-01-01T00:00:00+08:00','2026-02-30T00:00:00.000Z','']){
  f.set(f.student,malformed);
  denied(await f.request(f.student,'GET','/api/auth/me'),'account_expiry_invalid');
  denied(await f.login(f.student),'account_expiry_invalid');
 }
});

test('actual signed JWT and login expires_in are capped by account instant; no unusable JWT in final subsecond',async t=>{
 const f=await fixture(t),fixed=Math.floor(Date.now()/1000)*1000;
 t.mock.method(Date,'now',()=>fixed);
 const expires=fixed+65001;f.set(f.student,iso(expires));
 const response=await f.login(f.student);assert.equal(response.statusCode,200);
 const session=response.json(),claims=verifyToken(session.token);
 assert.equal(claims.exp,Math.floor(expires/1000));
 assert.equal(session.expires_in,65);
 assert.equal(session.user.account_expires_at,iso(expires));
 const scoped=signToken(row(f.db,'SELECT * FROM users WHERE id=?',[f.student.id]),{meeting_id:1,class_id:1});
 assert.equal(verifyToken(scoped).exp,Math.floor(expires/1000));
 assert.equal((await f.request(session.token,'GET','/api/auth/me')).json().user.account_expires_at,iso(expires));
 f.set(f.teacher,iso(fixed+600));
 denied(await f.login(f.teacher),'account_expired');
 assert.equal(row(f.db,"SELECT COUNT(*) n FROM login_logs WHERE user_id=? AND result='success'",[f.teacher.id]).n,0);
});

test('token guard inherited by AI and SMS recovery, without external calls or usable codes for expired account',async t=>{
 const f=await fixture(t);f.set(f.student,past);
 denied(await f.request(f.student,'POST','/api/org/ai/chat',{model:'kaka-chat',messages:[{role:'user',content:'Basic math'}]}),'account_expired');
 const sent=await f.request(null,'POST','/api/auth/sms/send',{phone:f.student.phone,purpose:'reset'});
 assert.equal(sent.statusCode,200);const challenge=sent.json().challenge_id;
 const stored=row(f.db,'SELECT account_id,status,code_digest FROM sms_challenges WHERE challenge_id=?',[challenge]);
 assert.deepEqual({...stored},{account_id:null,status:'suppressed',code_digest:null});
 const reset=await f.request(null,'POST','/api/auth/password/reset',{phone:f.student.phone,code:sent.json().dev_code,new_password:'Synthetic-Reset-Only!',challenge_id:challenge});
 assert.equal(reset.statusCode,400);
 assert.equal((await f.login(f.student)).statusCode,403);
});

function classroom(f){
 const cls=insertRow(f.db,'classes',{org_id:f.org,name:'Synthetic class',teacher_id:f.teacher.id,status:'active'});
 insertRow(f.db,'class_members',{class_id:cls,user_id:f.student.id});
 const series=insertRow(f.db,'course_series',{org_id:f.org,title:'Synthetic series',source:'school'});
 const lesson=insertRow(f.db,'lessons',{series_id:series,title:'Synthetic lesson'});
 const meeting=insertRow(f.db,'meetings',{org_id:f.org,class_id:cls,lesson_id:lesson,opened_by:f.teacher.id,state:'live',title:'Synthetic lesson'});
 return {cls,meeting};
}
test('handoff issue is bounded by both accounts and target expiry, redemption rechecks issuer, scoped access rechecks student',async t=>{
 const f=await fixture(t),{meeting}=classroom(f),fixed=Math.floor(Date.now()/1000)*1000;
 t.mock.method(Date,'now',()=>fixed);
 f.set(f.teacher,iso(fixed+120000));f.set(f.student,iso(fixed+180000));
 const issue=actor=>f.request(actor,'POST','/api/org/meetings/'+meeting+'/handoff',{student_id:f.student.id});
 const redeem=token=>f.request(null,'POST','/api/auth/learn-handoff/redeem',{token});
 const first=await issue(f.teacher),second=await issue(f.teacher);
 assert.equal(first.statusCode,201);assert.equal(second.statusCode,201);
 assert.equal(first.json().data.expires_at,iso(fixed+120000));
 const active=await redeem(first.json().data.token);assert.equal(active.statusCode,200);
 const scoped=active.json().token;
 assert.equal(verifyToken(scoped).exp,Math.floor((fixed+180000)/1000));
 assert.equal(active.json().expires_in,180);
 f.set(f.teacher,past);
 denied(await issue(f.teacher),'account_expired');
 denied(await redeem(second.json().data.token),'invalid_handoff',401);
 assert.equal((await f.request(scoped,'GET','/api/org/meetings/current')).statusCode,200);
 f.set(f.student,past);
 denied(await issue(f.manager),'account_expired');
 denied(await f.request(scoped,'GET','/api/auth/me'),'account_expired');
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM handoffs WHERE meeting_id=?',[meeting]).n,2);
});

test('platform bootstrap requires an active permanent platform administrator, not merely a future dated one',async t=>{
 const f=await fixture(t);
 f.set(f.keeper,'2099-12-31T00:00:00.000Z');f.set(f.platform,'2099-12-31T00:00:00.000Z');
 assert.throws(()=>prepareInitialUsers(f.db,temp,{env:{NODE_ENV:'production'}}),/总管理员/);
 f.set(f.keeper,null);
 assert.equal(prepareInitialUsers(f.db,temp,{env:{NODE_ENV:'production'}}).bootstrapped,false);
});

test('strict ISO/offset normalization, canonical storage and exact millisecond expiration',async()=>{
 const {normalizeAccountExpiry,accountExpiryError}=await import('../src/account-expiry.js');
 assert.equal(normalizeAccountExpiry(null),null);
 assert.equal(normalizeAccountExpiry('2028-02-29T08:00:00+08:00'),'2028-02-29T00:00:00.000Z');
 assert.equal(normalizeAccountExpiry('2026-01-01T00:00:00.5-14:00'),'2026-01-01T14:00:00.500Z');
 assert.equal(normalizeAccountExpiry('2026-01-01T00:00:00.010Z'),'2026-01-01T00:00:00.010Z');
 for(const invalid of [undefined,'','2026-01-01','2026-01-01T01:00:00','2026-02-29T00:00:00Z','1900-02-29T00:00:00Z','2026-01-01T24:00:00Z','2026-01-01T00:00:60Z','2026-01-01T00:00:00+14:01','2026-01-01T00:00:00-15:00','2026-01-01T00:00:00+05:60','2026-01-01T00:00:00-00:00','2026-01-01T00:00:00.0001Z',' 2026-01-01T00:00:00Z','2026-01-01T00:00:00Z\n','0000-01-01T00:00:00Z','0001-01-01T00:00:00+14:00',false,0,{}])
  assert.throws(()=>normalizeAccountExpiry(invalid),e=>e.statusCode===400&&e.code==='account_expiry_invalid');
 const value='2026-01-01T00:00:00.001Z',n=Date.parse(value);
 assert.equal(accountExpiryError({account_expires_at:value},n-1),null);
 assert.equal(accountExpiryError({account_expires_at:value},n).code,'account_expired');
 assert.equal(accountExpiryError({account_expires_at:value},n+1).code,'account_expired');
 assert.equal(accountExpiryError({account_expires_at:null},n),null);
 assert.equal(accountExpiryError({account_expires_at:'2026-01-01T08:00:00+08:00'},n).code,'account_expiry_invalid');
 assert.equal(accountExpiryError({account_expires_at:'2026-01-01T00:00:00Z'},n).code,'account_expiry_invalid');
 assert.equal(accountExpiryError({},n).code,'account_expiry_invalid');
 assert.equal(accountExpiryError({account_expires_at:null},NaN).code,'account_expiry_invalid');
});

test('independent Guardian proof and reminder eligibility stop at child expiry but preserve historical link',async t=>{
 const f=await fixture(t),G='/api/guardian',L='/api/org/guardian-links',N='/api/org/guardian-notices';
 const invite=(studentId=f.student.id)=>f.request(f.manager,'POST',L,{student_id:studentId,relationship:'guardian',consent_verified:true,scope:'learning_summary'});
 const inv=await invite(),pending=await invite();assert.equal(inv.statusCode,201);assert.equal(pending.statusCode,201);
 const claim=code=>f.guardian(null,'POST',G+'/claim',{invite_code:code,password:gPwd,confirm_scope:true});
 const claimed=await claim(inv.json().data.invite_code);assert.equal(claimed.statusCode,201);
 const parent=claimed.json().data;
 const read=url=>f.guardian(parent.session_token,'GET',G+url);
 const login=()=>f.guardian(null,'POST',G+'/login',{login_id:parent.login_id,password:gPwd});
 assert.equal((await read('/summary')).statusCode,200);
 assert.equal((await f.request(f.manager,'PUT',N+'/settings',{internal_enabled:true,confirm:true})).statusCode,200);
 assert.equal((await f.guardian(parent.session_token,'PUT',G+'/notices/preferences',{internal_enabled:true,confirm:true})).statusCode,200);
 // A distinct never-expired student remains eligible. Exercise actual
 // pagination after filtering an otherwise active but expired student.
 const separate=insertRow(f.db,'users',{org_id:f.org,role:'student',status:'active',name:'Separate synthetic',phone:'139'+String(crypto.randomInt(10000000,99999999)),password_hash:hashPassword(PASSWORD)});
 const secondInvitation=await invite(separate);assert.equal(secondInvitation.statusCode,201);
 const secondClaim=await claim(secondInvitation.json().data.invite_code);assert.equal(secondClaim.statusCode,201);
 assert.equal((await f.guardian(secondClaim.json().data.session_token,'PUT',G+'/notices/preferences',{internal_enabled:true,confirm:true})).statusCode,200);
 const firstPage=await f.request(f.manager,'GET',N+'/recipients?page=1&page_size=1'),secondPage=await f.request(f.manager,'GET',N+'/recipients?page=2&page_size=1');
 assert.equal(firstPage.json().total,2);assert.equal(firstPage.json().data.length,1);assert.equal(secondPage.json().data.length,1);
 assert.notEqual(firstPage.json().data[0].student_id,secondPage.json().data[0].student_id);
 const count=()=>f.request(f.keeper,'GET','/api/admin/guardian-links/summary?org_id='+f.org);
 const before=(await count()).json().data[0];assert.equal(before.active_count,2);assert.equal(before.pending_count,1);
 for(const value of [past,'2026-01-01T00:00:00Z']){
  f.set(f.student,value);
  denied(await read('/summary'),'guardian_auth_failed',401);
  denied(await read('/notices/preferences'),'guardian_auth_failed',401);
  denied(await read('/student-protection'),'guardian_auth_failed',401);
  denied(await login(),'guardian_auth_failed',401);
  denied(await claim(pending.json().data.invite_code),'guardian_auth_failed',401);
  const eligible=await f.request(f.manager,'GET',N+'/recipients?page=1&page_size=1');
  assert.equal(eligible.statusCode,200);assert.equal(eligible.json().total,1);assert.equal(eligible.json().data.length,1);assert.equal(eligible.json().data[0].student_id,separate);
  const afterPage=await f.request(f.manager,'GET',N+'/recipients?page=2&page_size=1');
  assert.equal(afterPage.json().total,1);assert.deepEqual(afterPage.json().data,[]);
  const historical=await f.request(f.manager,'GET',L+'?student_id='+f.student.id);
  assert.equal(historical.statusCode,200);assert.equal(historical.json().total,2);
  assert.ok(historical.json().data.every(x=>x.status==='ineligible'&&x.can_revoke));
  assert.equal((await invite()).statusCode,404);
  const notice=await f.request(f.manager,'POST',N,{link_id:inv.json().data.id,request_id:'synthetic-expiry-'+crypto.randomBytes(16).toString('hex'),confirm:true});
  assert.equal(notice.statusCode,409);
  const after=(await count()).json().data[0];assert.equal(after.active_count,1);assert.equal(after.pending_count,0);assert.equal(after.total_count,3);
 }
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM guardian_links WHERE org_id=?',[f.org]).n,3);
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM guardian_notices').n,0);
 assert.equal((await f.guardian(parent.session_token,'POST',G+'/logout')).statusCode,200);
});

function tinyPng(){
 const crc=buf=>{let c=0xffffffff;for(const b of buf){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return(c^0xffffffff)>>>0;};
 const chunk=(type,data)=>{const t=Buffer.from(type),n=Buffer.alloc(4),sum=Buffer.alloc(4);n.writeUInt32BE(data.length);sum.writeUInt32BE(crc(Buffer.concat([t,data])));return Buffer.concat([n,t,data,sum]);};
 const head=Buffer.alloc(13);head.writeUInt32BE(1);head.writeUInt32BE(1,4);head[8]=8;head[9]=6;
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',head),chunk('IDAT',zlib.deflateSync(Buffer.alloc(5))),chunk('IEND',Buffer.alloc(0))]);
}
test('anonymous HTML and PNG never expose an expired owner card, independent platform moderation remains available',async t=>{
 const f=await fixture(t),W='/api/org/cloud/works',S='/api/org/public-shares';
 const made=await f.request(f.teacher,'POST',W,{project_id:'expiry-fixture',title:'Synthetic private title'});
 assert.equal(made.statusCode,201);const w=made.json().data;
 const rv=await f.request(f.teacher,'POST',W+'/'+w.id+'/revisions',{files:[{path:'index.html',content:'<p>PRIVATE_SOURCE_SYNTHETIC</p>'}]});
 assert.equal(rv.statusCode,201);const rev=rv.json().revision;
 assert.equal((await f.request(f.teacher,'POST',W+'/'+w.id+'/publish',{revision_id:rev.id})).statusCode,200);
 const req=await f.request(f.teacher,'POST',S,{work_id:w.id,revision_id:rev.id,title:'Public geometry',description:'Public only',
  confirm_public_content:true,confirm_guardian_permission:true,confirm_image_rights:true,confirm_copyright:true,
  confirm_image_from_work:true,image_data_uri:'data:image/png;base64,'+tinyPng().toString('base64')});
 assert.equal(req.statusCode,201);const share=req.json().data;
 const review=await f.request(f.manager,'PUT',S+'/'+share.id+'/review',{revision:share.revision,status:'approved',confirm_public_safe:true});
 assert.equal(review.statusCode,200);
 const issue=await f.request(f.teacher,'POST',S+'/'+share.id+'/issue',{revision:review.json().data.revision,days:3,confirm_public_share:true});
 assert.equal(issue.statusCode,200);const publicPath=issue.json().data.public_path;
 assert.equal((await f.request(null,'GET',publicPath)).statusCode,200);
 assert.equal((await f.request(null,'GET',publicPath+'/preview.png')).statusCode,200);
 for(const value of [past,'2026-01-01T00:00:00Z']){
  f.set(f.teacher,value);
  for(const url of [publicPath,publicPath+'/preview.png']){
   const r=await f.request(null,'GET',url);assert.equal(r.statusCode,410);assert.match(r.headers['cache-control'],/no-store/);
   assert.equal(r.body.includes('Public geometry'),false);assert.equal(r.body.includes('PRIVATE_SOURCE_SYNTHETIC'),false);
  }
  const supervise=await f.request(f.keeper,'GET','/api/admin/public-shares/'+share.id);
  assert.equal(supervise.statusCode,200);assert.equal(supervise.json().data.link_state,'unavailable');assert.equal(supervise.json().data.can_revoke,true);
 }
 assert.equal(row(f.db,'SELECT status FROM works WHERE id=?',[w.id]).status,'published');
 assert.equal(row(f.db,'SELECT status FROM public_work_shares WHERE id=?',[share.id]).status,'approved');
});
