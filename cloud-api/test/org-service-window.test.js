import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';

// Every DB/blob and credential belongs to this process's synthetic temporary data.
const temp=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'kaka-service-window-'));
for(const key of Object.keys(process.env))if(key.startsWith('KAKA_'))delete process.env[key];
Object.assign(process.env,{NODE_ENV:'test',KAKA_DATA_DIR:temp,KAKA_DB:path.join(temp,'unused.sqlite'),
 KAKA_JWT_SECRET:crypto.randomBytes(32).toString('hex'),KAKA_AI_ENC_KEY:crypto.randomBytes(32).toString('hex'),
 KAKA_PAYMENT_MODE:'disabled',KAKA_SMS_MODE:'disabled',KAKA_GUARDIAN_ENABLED:'true',KAKA_GUARDIAN_RATE_SECRET:crypto.randomBytes(32).toString('hex')});
after(()=>fs.rmSync(temp,{recursive:true,force:true}));
const {openDb,insertRow,row,run}=await import('../src/db.js');
const {buildApp}=await import('../src/app.js');
const {signToken,hashPassword}=await import('../src/auth.js');
const PASSWORD='Synthetic-Org-Window-Only!';

async function fixture(t){
 const db=openDb(':memory:');
 const org=insertRow(db,'orgs',{name:'Synthetic school',status:'active',contract_start:null,contract_end:null});
 const other=insertRow(db,'orgs',{name:'Synthetic other school',status:'active'});
 const hash=hashPassword(PASSWORD);
 function user(role,org_id,index){
  const seed=crypto.randomInt(1000000,9999999);
  const id=insertRow(db,'users',{role,org_id,phone:'139'+String(seed)+index,name:role,password_hash:hash,status:'active'});
  return row(db,'SELECT * FROM users WHERE id=?',[id]);
 }
 const platform=user('platform_admin',null,1),manager=user('org_admin',org,2),teacher=user('teacher',org,3),student=user('student',org,4),otherUser=user('org_admin',other,5);
 const app=await buildApp({db,cloudDir:path.join(temp,'cloud')});
 t.after(async()=>{await app.close();db.close()});
 const tokens=new Map([platform,manager,teacher,student,otherUser].map(u=>[u.id,signToken(u)]));
 const request=(who,method,url,payload)=>app.inject({method,url,payload,headers:who?{authorization:'Bearer '+(typeof who==='string'?who:tokens.get(who.id))}:{}});
 const update=(start,end)=>run(db,'UPDATE orgs SET contract_start=?,contract_end=? WHERE id=?',[start,end,org]);
 const guardianRequest=(token,method,url,payload)=>app.inject({method,url,payload,headers:token?{authorization:'Guardian '+token}:{}});
 return {db,org,other,platform,manager,teacher,student,otherUser,request,guardianRequest,update};
}
function expectDenied(response,code,status=403){
 assert.equal(response.statusCode,status);
 assert.equal(response.json().error?.code,code);
 assert.equal(Object.hasOwn(response.json(),'token'),false);
 assert.equal(Object.hasOwn(response.json(),'data'),false);
}
for(const [start,end,code] of [
 [null,'1900-01-01','org_service_expired'],
 ['2999-01-01',null,'org_service_not_started'],
 ['2026-02-30',null,'org_service_window_invalid'],
 ['2099-12-31','2000-01-01','org_service_window_invalid']
]){
 test(code+' blocks all institutional roles at login and after a previously valid login; platform and other org stay available',async t=>{
  const f=await fixture(t);
  for(const role of [f.manager,f.teacher,f.student]){
   assert.equal((await f.request(role,'GET','/api/auth/me')).statusCode,200);
   assert.equal((await f.request(role,'GET','/api/org/classes')).statusCode,200);
  }
  // Direct synthetic change simulates the time gate without token_version revocation;
  // production admin mutation independently revokes tokens when dates are changed.
  f.update(start,end);
  for(const role of [f.manager,f.teacher,f.student]){
   expectDenied(await f.request(role,'GET','/api/auth/me'),code);
   expectDenied(await f.request(role,'GET','/api/org/classes'),code);
   expectDenied(await f.request(null,'POST','/api/auth/login',{account:role.phone,password:PASSWORD}),code);
  }
  assert.equal((await f.request(f.platform,'GET','/api/auth/me')).statusCode,200);
  assert.equal((await f.request(f.platform,'GET','/api/admin/orgs/'+f.org)).statusCode,200);
  assert.equal((await f.request(f.otherUser,'GET','/api/auth/me')).statusCode,200);
  assert.equal(row(f.db,'SELECT COUNT(*) AS n FROM users WHERE org_id=?',[f.org]).n,3);
  assert.equal(row(f.db,'SELECT status FROM orgs WHERE id=?',[f.org]).status,'active');
 });
}

test('closed service window stops classroom handoff issue, redemption and existing scoped session without deleting classroom data',async t=>{
 const f=await fixture(t);
 const cls=insertRow(f.db,'classes',{org_id:f.org,name:'Synthetic class',teacher_id:f.teacher.id,status:'active'});
 insertRow(f.db,'class_members',{class_id:cls,user_id:f.student.id});
 const series=insertRow(f.db,'course_series',{org_id:f.org,title:'Synthetic series',source:'school'});
 const lesson=insertRow(f.db,'lessons',{series_id:series,title:'Synthetic lesson'});
 const meeting=insertRow(f.db,'meetings',{org_id:f.org,class_id:cls,lesson_id:lesson,opened_by:f.teacher.id,state:'live',title:'Synthetic lesson'});
 const issue=()=>f.request(f.teacher,'POST','/api/org/meetings/'+meeting+'/handoff',{student_id:f.student.id});
 const redeem=token=>f.request(null,'POST','/api/auth/learn-handoff/redeem',{token});
 const firstIssue=await issue(), secondIssue=await issue();
 assert.equal(firstIssue.statusCode,201);assert.equal(secondIssue.statusCode,201);
 const first=await redeem(firstIssue.json().data.token);
 assert.equal(first.statusCode,200);
 const scoped=first.json().token;
 assert.equal((await f.request(scoped,'GET','/api/auth/me')).statusCode,200);
 f.update(null,'1900-01-01');
 expectDenied(await f.request(scoped,'GET','/api/auth/me'),'org_service_expired');
 expectDenied(await f.request(scoped,'GET','/api/org/meetings/current'),'org_service_expired');
 expectDenied(await issue(),'org_service_expired');
 expectDenied(await redeem(secondIssue.json().data.token),'invalid_handoff',401);
 assert.equal(row(f.db,'SELECT state FROM meetings WHERE id=?',[meeting]).state,'live');
 assert.equal(row(f.db,'SELECT COUNT(*) AS n FROM class_members WHERE class_id=?',[cls]).n,1);
 assert.equal(row(f.db,'SELECT COUNT(*) AS n FROM handoffs WHERE meeting_id=?',[meeting]).n,2);
});

test('service-window validator supports null and exact empty open sides and Gregorian leap dates only',async()=>{
 const {validateOrgServiceWindow}=await import('../src/org-service-window.js');
 assert.deepEqual(validateOrgServiceWindow(undefined,''),{contract_start:null,contract_end:null});
 assert.deepEqual(validateOrgServiceWindow('2028-02-29',null),{contract_start:'2028-02-29',contract_end:null});
 assert.deepEqual(validateOrgServiceWindow(null,'0001-01-01'),{contract_start:null,contract_end:'0001-01-01'});
 assert.deepEqual(validateOrgServiceWindow('2000-02-29','2000-02-29'),{contract_start:'2000-02-29',contract_end:'2000-02-29'});
 for(const bad of ['2026-02-29','1900-02-29','2026-2-01','2026-04-31','0000-01-01','2026-00-01','2026-01-00','2026-13-01','2026-01-01\n',' 2026-01-01',' ','2026-01-01T00:00:00Z',0,true,{},[]]){
  assert.throws(()=>validateOrgServiceWindow(bad,null),e=>e.statusCode===400&&e.code==='org_service_window_invalid');
  assert.throws(()=>validateOrgServiceWindow(null,bad),e=>e.statusCode===400&&e.code==='org_service_window_invalid');
 }
 assert.throws(()=>validateOrgServiceWindow('2026-12-31','2026-01-01'),e=>e.statusCode===400&&e.code==='org_service_window_invalid');
});

test('Shanghai service start and end days are inclusive at exact UTC boundaries in any machine timezone',async()=>{
 const {orgServiceError}=await import('../src/org-service-window.js');
 const org={contract_start:'2026-01-01',contract_end:'2026-01-01'};
 const before=process.env.TZ;
 try{
  for(const tz of ['UTC','America/Los_Angeles','Asia/Tokyo']){
   process.env.TZ=tz;
   assert.equal(orgServiceError(org,new Date('2025-12-31T15:59:59.999Z')).code,'org_service_not_started');
   assert.equal(orgServiceError(org,new Date('2025-12-31T16:00:00.000Z')),null);
   assert.equal(orgServiceError(org,new Date('2026-01-01T15:59:59.999Z')),null);
   assert.equal(orgServiceError(org,new Date('2026-01-01T16:00:00.000Z')).code,'org_service_expired');
   assert.equal(orgServiceError({contract_start:null,contract_end:null},new Date('2026-01-01T16:00:00Z')),null);
   assert.equal(orgServiceError({contract_start:'',contract_end:''},new Date('2026-01-01T16:00:00Z')),null);
  }
 }finally{if(before===undefined)delete process.env.TZ;else process.env.TZ=before}
 assert.equal(orgServiceError({contract_start:'2026-02-30',contract_end:null},Date.now()).code,'org_service_window_invalid');
 assert.equal(orgServiceError({contract_start:null,contract_end:null},new Date(NaN)).code,'org_service_window_invalid');
 assert.equal(orgServiceError(null,Date.now()).code,'org_service_window_invalid');
 assert.equal(orgServiceError({},Date.now()).code,'org_service_window_invalid');
});

test('independent Guardian claim/login/existing summary and preferences fail closed during unavailable service windows',async t=>{
 const f=await fixture(t),G='/api/guardian',L='/api/org/guardian-links';
 const invitation=()=>f.request(f.manager,'POST',L,{student_id:f.student.id,relationship:'guardian',consent_verified:true,scope:'learning_summary'});
 const first=await invitation(),pending=await invitation();
 assert.equal(first.statusCode,201);assert.equal(pending.statusCode,201);
 const pwd='Synthetic-Guardian-Window-Only!';
 const claim=code=>f.guardianRequest(null,'POST',G+'/claim',{invite_code:code,password:pwd,confirm_scope:true});
 const activeResponse=await claim(first.json().data.invite_code);
 assert.equal(activeResponse.statusCode,201);
 const active=activeResponse.json().data;
 const login=()=>f.guardianRequest(null,'POST',G+'/login',{login_id:active.login_id,password:pwd});
 const read=url=>f.guardianRequest(active.session_token,'GET',G+url);
 assert.equal((await read('/summary')).statusCode,200);
 assert.equal((await read('/notices/preferences')).statusCode,200);
 const eligible=(await f.request(f.platform,'GET','/api/admin/guardian-links/summary?org_id='+f.org)).json().data[0];
 assert.equal(eligible.pending_count,1);assert.equal(eligible.active_count,1);
 for(const [start,end] of [[null,'1900-01-01'],['2999-01-01',null],['2026-02-30',null]]){
  f.update(start,end);
  expectDenied(await read('/summary'),'guardian_auth_failed',401);
  expectDenied(await read('/notices/preferences'),'guardian_auth_failed',401);
  expectDenied(await read('/student-protection'),'guardian_auth_failed',401);
  expectDenied(await login(),'guardian_auth_failed',401);
  expectDenied(await claim(pending.json().data.invite_code),'guardian_auth_failed',401);
 }
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM guardian_links WHERE org_id=?',[f.org]).n,2);
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM guardian_accounts').n,1);
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM guardian_sessions').n,1);
 const summary=await f.request(f.platform,'GET','/api/admin/guardian-links/summary?org_id='+f.org);
 assert.equal(summary.statusCode,200);
 assert.equal(summary.json().data[0].total_count,2);
 assert.equal(summary.json().data[0].active_count,0);assert.equal(summary.json().data[0].pending_count,0);
 // Logout is a safe revocation, not a data access or new grant.
 assert.equal((await f.guardianRequest(active.session_token,'POST',G+'/logout')).statusCode,200);
});

function tinyPng(){
 const crc=buf=>{let c=0xffffffff;for(const b of buf){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return(c^0xffffffff)>>>0;};
 const chunk=(type,data)=>{const t=Buffer.from(type),n=Buffer.alloc(4),sum=Buffer.alloc(4);n.writeUInt32BE(data.length);sum.writeUInt32BE(crc(Buffer.concat([t,data])));return Buffer.concat([n,t,data,sum]);};
 const head=Buffer.alloc(13);head.writeUInt32BE(1);head.writeUInt32BE(1,4);head[8]=8;head[9]=6;
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',head),chunk('IDAT',zlib.deflateSync(Buffer.alloc(5))),chunk('IEND',Buffer.alloc(0))]);
}
test('anonymous public work HTML and PNG are unavailable during service gaps while platform moderation history remains',async t=>{
 const f=await fixture(t),W='/api/org/cloud/works',S='/api/org/public-shares';
 const made=await f.request(f.teacher,'POST',W,{project_id:'window-fixture',title:'Synthetic private title'});
 assert.equal(made.statusCode,201);const w=made.json().data;
 const rv=await f.request(f.teacher,'POST',W+'/'+w.id+'/revisions',{files:[{path:'index.html',content:'<p>PRIVATE_SOURCE_SYNTHETIC</p>'}]});
 assert.equal(rv.statusCode,201);const rev=rv.json().revision;
 assert.equal((await f.request(f.teacher,'POST',W+'/'+w.id+'/publish',{revision_id:rev.id})).statusCode,200);
 const png=tinyPng();
 const req=await f.request(f.teacher,'POST',S,{work_id:w.id,revision_id:rev.id,title:'Public geometry',description:'Public only',
  confirm_public_content:true,confirm_guardian_permission:true,confirm_image_rights:true,confirm_copyright:true,
  confirm_image_from_work:true,image_data_uri:'data:image/png;base64,'+png.toString('base64')});
 assert.equal(req.statusCode,201);const share=req.json().data;
 const review=await f.request(f.manager,'PUT',S+'/'+share.id+'/review',{revision:share.revision,status:'approved',confirm_public_safe:true});
 assert.equal(review.statusCode,200);
 const issue=await f.request(f.teacher,'POST',S+'/'+share.id+'/issue',{revision:review.json().data.revision,days:3,confirm_public_share:true});
 assert.equal(issue.statusCode,200);const publicPath=issue.json().data.public_path;
 assert.equal((await f.request(null,'GET',publicPath)).statusCode,200);
 assert.equal((await f.request(null,'GET',publicPath+'/preview.png')).statusCode,200);
 for(const [start,end] of [[null,'1900-01-01'],['2999-01-01',null],['2026-02-30',null]]){
  f.update(start,end);
  for(const url of [publicPath,publicPath+'/preview.png']){
   const r=await f.request(null,'GET',url);
   assert.equal(r.statusCode,410);
   assert.match(r.headers['cache-control'],/no-store/);
   assert.equal(r.body.includes('Public geometry'),false);
   assert.equal(r.body.includes('PRIVATE_SOURCE_SYNTHETIC'),false);
  }
  const supervise=await f.request(f.platform,'GET','/api/admin/public-shares/'+share.id);
  assert.equal(supervise.statusCode,200);assert.equal(supervise.json().data.link_state,'unavailable');
  assert.equal(supervise.json().data.can_revoke,true);
 }
 assert.equal(row(f.db,'SELECT status FROM works WHERE id=?',[w.id]).status,'published');
 assert.equal(row(f.db,'SELECT status FROM public_work_shares WHERE id=?',[share.id]).status,'approved');
 assert.equal(row(f.db,'SELECT COUNT(*) AS n FROM work_revisions WHERE work_id=?',[w.id]).n,1);
});
