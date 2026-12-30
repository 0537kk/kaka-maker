import {legacyAcceptedSyntheticVideo} from './support/media-review-fixtures.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {openDb,row,rows,run,insertRow,CURRENT_SCHEMA_VERSION} from '../src/db.js';
import {buildApp} from '../src/app.js';
import {signToken} from '../src/auth.js';
import {saveProviderConfig,saveModelBinding,runtimeConfigForClient} from '../src/ai-provider.js';
const P='/api/org/student-protection',S='/api/org/public-shares',W='/api/org/cloud/works',H='/api/org/ai/hermes/v1/chat/completions';
const fakeBase='http://127.0.0.1:48505/synthetic',chat={model:'kaka-chat',messages:[{role:'user',content:'Synthetic text question'}],max_tokens:16};
const declarations={confirm_public_content:true,confirm_authorized_content:true,confirm_image_rights:true,confirm_copyright:true};
async function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'student-safety-')),db=openDb(path.join(dir,'test.sqlite'));
 const old={KAKA_AI_ENC_KEY:process.env.KAKA_AI_ENC_KEY,KAKA_GUARDIAN_ENABLED:process.env.KAKA_GUARDIAN_ENABLED},fetch=globalThis.fetch;
 process.env.KAKA_AI_ENC_KEY='synthetic-test-key-only';process.env.KAKA_GUARDIAN_ENABLED='false';
 const org=insertRow(db,'orgs',{name:'Synthetic School',code:'PS1',balance_points:1000}),other=insertRow(db,'orgs',{name:'Other School',code:'PS2',balance_points:1000});
 let n=0;const u=(role,org_id)=>insertRow(db,'users',{name:'Synthetic '+ ++n,phone:'1392345'+String(n).padStart(4,'0'),role,org_id,status:'active',password_hash:'fixture'});
 const platform=u('platform_admin',null),admin=u('org_admin',org),teacher=u('teacher',org),student=u('student',org),peer=u('student',org),foreign=u('student',other),foreignAdmin=u('org_admin',other);
 for(const [name,modality] of [['kaka-chat','chat'],['kaka-image','image'],['kaka-video','video'],['kaka-voice','audio']])insertRow(db,'ai_models',{name,provider:'kaka',base_url:'mock://kaka-demo',modality,input_price:1,output_price:2,price_per_call:2,enabled:1,is_default:name==='kaka-chat'?1:0});
 const cls=insertRow(db,'classes',{org_id:org,teacher_id:teacher,name:'Fixture class'}),course=insertRow(db,'course_series',{source:'official',title:'Fixture course'}),lesson=insertRow(db,'lessons',{series_id:course,title:'Fixture lesson'});
 const meeting=insertRow(db,'meetings',{org_id:org,class_id:cls,lesson_id:lesson,opened_by:teacher,state:'live',cap_per_student:100});
 insertRow(db,'class_members',{class_id:cls,user_id:student});insertRow(db,'meeting_members',{meeting_id:meeting,user_id:student});
 const app=await buildApp({db,cloudDir:path.join(dir,'cloud')}),calls=[];
 globalThis.fetch=async(url,o)=>{
  assert.ok(String(url).startsWith(fakeBase),'Only synthetic mock provider');assert.equal(o.redirect,'error','Never follow real content redirects');
  const body=o.body?JSON.parse(o.body):null;calls.push({url:String(url),body});
  if(String(url).endsWith('/images/generations'))return Response.json({data:[{url:'https://fixture.invalid/image.png'}]});
  if(String(url).endsWith('/contents/generations/tasks'))return Response.json({id:'fixture-task',status:'queued'});
  if(String(url).endsWith('/contents/generations/tasks/fixture-task'))return Response.json({status:'succeeded',content:{video_url:'https://fixture.invalid/video.mp4'}});
  if(String(url).endsWith('/contents/generations'))return Response.json({content:{audio_url:'https://fixture.invalid/audio.wav'}});
  return Response.json({choices:[{message:{content:'Synthetic answer'}}],usage:{prompt_tokens:100,completion_tokens:20}});
 };
 t.after(async()=>{globalThis.fetch=fetch;for(const [k,v] of Object.entries(old)){if(v===undefined)delete process.env[k];else process.env[k]=v;}await app.close();db.close();fs.rmSync(dir,{recursive:true,force:true});});
 const token=(who,scope)=>'Bearer '+signToken(row(db,'SELECT * FROM users WHERE id=?',[who]),scope);
 const call=async(who,method,url,body,status=200,scope)=>{
  const r=await app.inject({method,url,headers:who?{authorization:typeof who==='number'?token(who,scope):who}:{},...(body===undefined?{}:{payload:body})});
  assert.equal(r.statusCode,status,r.body);return r.json();
 };
 const consent=async(scope,granted=true,extra={},expected=200,who=admin,child=student)=>(await call(who,'POST',P+'/'+child+'/consent',{scope,granted,confirm:true,...(granted?{institution_authorization_confirmed:true}:{}),...extra},expected)).data;
 const own=async(who=student,scope)=>(await call(who,'GET',P+'/me',undefined,200,scope)).data;
 const configure=()=>{
  saveProviderConfig(db,{provider:'deepseek',base_url:fakeBase+'/chat',api_key:'synthetic-key-chat',upstream_model:'deepseek-chat',default_model:'kaka-chat',enabled:true});
  for(const [name,actual,kind] of [['kaka-image','seedream-test','image'],['kaka-video','seedance-test','video'],['kaka-voice','seedaudio-test','audio']])saveModelBinding(db,{id:row(db,'SELECT id FROM ai_models WHERE name=?',[name]).id,provider:'doubao',base_url:fakeBase+'/media',api_key:'synthetic-media-key',upstream_model:actual,enabled:true,price_per_call:2});
  saveModelBinding(db,{id:row(db,"SELECT id FROM ai_models WHERE name='kaka-code'").id,provider:'doubao',base_url:fakeBase+'/media',upstream_model:'fixture-chat-code',confirm_chat_compatible:true,enabled:true,input_price:1,output_price:2});
 };
 const usage=()=>row(db,'SELECT COUNT(*) n FROM usage_records').n,bal=()=>row(db,'SELECT balance_points FROM orgs WHERE id=?',[org]).balance_points;
 const work=async(owner=student)=>{
  const w=(await call(owner,'POST',W,{project_id:'fixture-project-'+owner,title:'Synthetic source work'},201)).data;
  const revision=(await call(owner,'POST',W+'/'+w.id+'/revisions',{files:[{path:'index.html',content:'<p>Safe fixture</p>'}]},201)).revision;
  await call(owner,'POST',W+'/'+w.id+'/publish',{revision_id:revision.id});
  return {w,revision};
 };
 const share=async(owner,w,revision,expected=201)=>(await call(owner,'POST',S,{work_id:w.id,revision_id:revision.id,title:'Static creative sample',description:'A fictional scene',...declarations},expected)).data;
 const approve=async(s,expected=200)=>(await call(admin,'PUT',S+'/'+s.id+'/review',{revision:s.revision,status:'approved',confirm_public_safe:true},expected)).data;
 const issue=async(owner,s,expected=200)=>(await call(owner,'POST',S+'/'+s.id+'/issue',{revision:s.revision,days:3,confirm_public_share:true},expected)).data;
 return {db,app,org,other,platform,admin,teacher,student,peer,foreign,foreignAdmin,cls,meeting,token,call,consent,own,configure,calls,usage,bal,work,share,approve,issue};
}
test('default deny, exact independent institutional authorization and role/tenant/retired endpoint, handoff status',async t=>{
 const f=await fixture(t);let s=await f.own();
 assert.deepEqual(Object.keys(s.scopes).sort(),['external_ai','media_upload','public_share']);for(const x of Object.values(s.scopes))assert.deepEqual(x,{granted:false,status:'not_granted',verified_at:null,expires_at:null,revoked_at:null});
 const hand={meeting_id:f.meeting,class_id:f.cls};assert.deepEqual(await f.own(f.student,hand),s);
 await f.consent('external_ai',true,{institution_authorization_confirmed:false},400);await f.consent('external_ai',true,{confirm:false},400);await f.consent('all',true,{},400);
 await f.consent('external_ai',true,{},404,f.foreignAdmin);await f.consent('external_ai',true,{},403,f.teacher);await f.consent('external_ai',true,{},403,f.platform);await f.consent('external_ai',true,{},403,f.student);
 s=await f.consent('external_ai');assert.equal(s.student_id,f.student);assert.equal(s.scopes.external_ai.granted,true);assert.equal(Date.parse(s.scopes.external_ai.expires_at)-Date.parse(s.scopes.external_ai.verified_at),365*86400000);assert.equal(s.scopes.media_upload.granted,false);assert.equal(s.scopes.public_share.granted,false);
 assert.equal((await f.own(f.peer)).scopes.external_ai.granted,false);
 await f.call(f.foreignAdmin,'GET',P+'?student_id='+f.student,undefined,404);await f.call(f.teacher,'GET',P+'?student_id='+f.student,undefined,403);await f.call(f.student,'GET',P+'/me?student_id='+f.peer,undefined,400);
 // The retired endpoint must not be reachable, even by a normal valid student.
 await f.call(f.student,'GET','/api/guardian/student-protection',undefined,404);
 await f.call(null,'GET','/api/guardian/student-protection',undefined,404);
 // Neither the old flag by itself nor mixed old and new declarations is accepted.
 await f.call(f.admin,'POST',P+'/'+f.student+'/consent',{scope:'media_upload',granted:true,confirm:true,guardian_permission_verified:true},400);
 await f.consent('media_upload',true,{guardian_permission_verified:true},400);
 await f.consent('media_upload',true,{guardian_identity:'untrusted'},400);
 assert.equal((await f.own()).scopes.media_upload.granted,false);
 assert.equal((await f.consent('external_ai',false)).scopes.external_ai.status,'revoked');assert.equal((await f.own()).scopes.external_ai.granted,false);
 assert.equal((await f.own()).scopes.public_share.granted,false);
});
test('previous valid institution-recorded scope survives decoupling without expanding or reviving other scopes',async t=>{
 const f=await fixture(t),at=Date.now()-60_000;
 // Same persisted v14 proof as before the API field rename. No online account,
 // session, approval or new write is involved.
 insertRow(f.db,'student_safety_consents',{org_id:f.org,student_id:f.student,scope:'external_ai',status:'granted',revision:1,verified_by:f.admin,verified_ms:at,expires_ms:at+365*86400000,revoked_by:null,revoked_ms:null,updated_ms:at});
 insertRow(f.db,'student_safety_consent_events',{org_id:f.org,student_id:f.student,scope:'external_ai',revision:1,action:'grant',status:'granted',actor_id:f.admin,occurred_ms:at});
 await f.consent('media_upload',false);
 const before=rows(f.db,'SELECT * FROM student_safety_consent_events');
 const state=await f.own();
 assert.equal(state.scopes.external_ai.granted,true);assert.equal(state.scopes.external_ai.verified_at,new Date(at).toISOString());
 assert.equal(state.scopes.media_upload.status,'revoked');assert.equal(state.scopes.public_share.status,'not_granted');
 assert.equal((await f.call(f.admin,'GET',P+'?student_id='+f.student)).data.scopes.external_ai.granted,true);
 assert.equal((await f.own(f.peer)).scopes.external_ai.granted,false);
 assert.deepEqual(rows(f.db,'SELECT * FROM student_safety_consent_events'),before);
});
test('institution privacy endpoints enforce secure production transport before request processing',async t=>{
 const f=await fixture(t),old=process.env.NODE_ENV;
 try{
  process.env.NODE_ENV='production';
  for(const [method,url,payload] of [['GET',P+'/me'],['POST',P+'/'+f.student+'/consent',{scope:'external_ai',granted:true,confirm:true,institution_authorization_confirmed:true}],['GET','/api/org/student-content-events'],['GET','/api/org/media-reviews/status'],['GET',S]]){
   const r=await f.app.inject({method,url,...(payload?{payload}:{})});
   assert.equal(r.statusCode,403,r.body);assert.equal(r.json().error.code,'institution_https_required');
   assert.match(r.headers['cache-control'],/no-store/);assert.equal(r.headers['referrer-policy'],'no-referrer');
  }
 }finally{if(old===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=old;}
 assert.equal((await f.own()).scopes.external_ai.granted,false);
});
test('demo remains available, actual chat/Hermes/code and text-to-media blocked before any provider/billing without external_ai',async t=>{
 const f=await fixture(t),demo=await f.call(f.student,'POST','/api/org/ai/chat',{...chat,model:'kaka-local'});
 assert.ok(demo.data.demo_notice);assert.equal(f.calls.length,0);
 f.configure();const explicitDemo=await f.call(f.student,'POST','/api/org/ai/chat',{...chat,model:'kaka-local'});assert.ok(explicitDemo.data.demo_notice);assert.equal(f.calls.length,0);const before=f.bal(),u=f.usage(),hand={meeting_id:f.meeting,class_id:f.cls};
 for(const [url,body,scope] of [['/api/org/ai/chat',chat], [H,chat],['/api/org/ai/hermes/meetings/'+f.meeting+'/v1/chat/completions',chat,hand],['/api/org/ai/hermes/models/kaka-code/v1/chat/completions',{...chat,model:'kaka-code'}],['/api/org/ai/image-generate',{prompt:'Synthetic image',model:'kaka-image'}],['/api/org/ai/video-generate',{prompt:'Synthetic video',model:'kaka-video'}],['/api/org/ai/audio-generate',{prompt:'Synthetic audio',model:'kaka-voice'}]]) {
  const error=await f.call(f.student,'POST',url,body,403,scope);assert.equal(error.error.code,'student_consent_required',url);
 }
 assert.equal(f.calls.length,0);assert.equal(f.bal(),before);assert.equal(f.usage(),u);
 await f.consent('external_ai');await f.call(f.student,'POST',H,chat);assert.equal(f.calls.length,1);
 await f.call(f.student,'POST','/api/org/ai/image-generate',{prompt:'Synthetic image',model:'kaka-image'},503);
 await f.call(f.student,'POST','/api/org/ai/video-generate',{prompt:'Synthetic video',model:'kaka-video'},503);assert.equal(f.calls.length,1);
 const video=legacyAcceptedSyntheticVideo(f.db,{org:f.org,user:f.student,taskId:'fixture-task',points:2,upstreamModel:'seedance-test',meetingId:f.meeting});
 await f.consent('external_ai',false);
 await f.call(f.student,'POST',H,chat,403);assert.equal(f.calls.length,1);
 const old=(await f.call(f.student,'GET','/api/org/ai/video-generate/'+video)).data;assert.equal(old.status,'review_unavailable');assert.equal(old.url,undefined);assert.equal(f.calls.length,2); // opaque already-submitted task reconciliation
 await f.call(f.teacher,'POST',H,chat);assert.equal(f.calls.length,3);
});
test('separate media permission cannot be bypassed by Hermes structured or text media references',async t=>{
 const f=await fixture(t);f.configure();await f.consent('external_ai');
 const b=f.bal();
 for(const body of [
  {...chat,messages:[{role:'user',content:[{type:'text',text:'question'},{type:'image_url',image_url:{url:'https://fixture.invalid/example.png'}}]}]},
  {...chat,messages:[{role:'user',content:'Analyze data:audio/wav;base64,AAAA'}]},
  {...chat,attachments:[{file_id:'file-fixture'}]},
  {...chat,messages:[{role:'user',content:'Describe https://fixture.invalid/example.png'}]},
  {...chat,extra_body:{input_audio:{data:'AAA'}}}
 ]){const e=await f.call(f.student,'POST',H,body,403);assert.equal(e.error.code,'student_consent_required');}
 assert.equal(f.calls.length,0);assert.equal(f.bal(),b);
 await f.consent('media_upload');
 for(const body of [
  {...chat,messages:[{role:'user',content:[{type:'image_url',image_url:{url:'https://fixture.invalid/example.png'}}]}]},
  {...chat,messages:[{role:'user',content:'Analyze data:audio/wav;base64,AAAA'}]},
  {...chat,attachments:[{file_id:'file-fixture'}]},
  {...chat,tools:[{type:'file_search',file_ids:['fixture-file']}]}
 ]){const e=await f.call(f.student,'POST',H,body,403);assert.equal(e.error.code,'student_media_gateway_required');}
 assert.equal(f.calls.length,0);assert.equal(f.bal(),b);
 assert.equal((await f.call(f.student,'POST',H,{...chat,messages:[{role:'user',content:'A reference is https://fixture.invalid/example.png'}]},403)).error.code,'student_media_gateway_required');
 assert.equal(f.calls.length,0);
});
test('public share requires independent persisted consent, expiry and regrant retire old tokens, adults unaffected',async t=>{
 const f=await fixture(t),{w,revision}=await f.work();
 await f.consent('external_ai');await f.share(f.student,w,revision,403);
 await f.consent('public_share');
 const pending=await f.share(f.student,w,revision),approved=await f.approve(pending),issued=await f.issue(f.student,approved);
 assert.equal((await f.app.inject({url:issued.public_path})).statusCode,200);
 const oldNow=Date.now;Date.now=()=>oldNow()+366*86400000;t.after(()=>{Date.now=oldNow;});
 assert.equal((await f.app.inject({url:issued.public_path})).statusCode,404);
 const expired=await f.own();assert.equal(expired.scopes.public_share.status,'expired');assert.equal(expired.scopes.public_share.granted,false);
 // Sign a fresh normal JWT at synthetic clock, verify regrant cannot restore old bearer.
 await f.consent('public_share');assert.equal(row(f.db,'SELECT status FROM public_work_shares WHERE id=?',[issued.id]).status,'revoked');assert.ok([404,410].includes((await f.app.inject({url:issued.public_path})).statusCode));
 const next=await f.share(f.student,w,revision);await f.consent('public_share',false);assert.equal(row(f.db,'SELECT status FROM public_work_shares WHERE id=?',[next.id]).status,'revoked');
 const adult=await f.work(f.teacher),adultPending=await f.share(f.teacher,adult.w,adult.revision),adultOK=await f.approve(adultPending),adultIssue=await f.issue(f.teacher,adultOK);
 assert.equal((await f.app.inject({url:adultIssue.public_path})).statusCode,200);
});
test('student/org lifecycle revokes all granted scopes permanently, reactivation not permission; expire/renew history',async t=>{
 const f=await fixture(t);
 for(const scope of ['external_ai','media_upload','public_share'])await f.consent(scope);
 const before=(await f.own()).scopes.external_ai.expires_at,events=row(f.db,'SELECT COUNT(*) n FROM student_safety_consent_events').n;await f.consent('external_ai');assert.equal((await f.own()).scopes.external_ai.expires_at,before);assert.equal(row(f.db,'SELECT COUNT(*) n FROM student_safety_consent_events').n,events);
 run(f.db,"UPDATE users SET status='disabled' WHERE id=?",[f.student]);run(f.db,"UPDATE users SET status='active' WHERE id=?",[f.student]);
 let s=await f.own();for(const v of Object.values(s.scopes))assert.equal(v.status,'revoked');
 await f.consent('external_ai');assert.ok(rows(f.db,'SELECT action FROM student_safety_consent_events').some(e=>e.action==='renew'));run(f.db,"UPDATE orgs SET status='suspended' WHERE id=?",[f.org]);run(f.db,"UPDATE orgs SET status='active' WHERE id=?",[f.org]);assert.equal((await f.own()).scopes.external_ai.granted,false);
 await f.consent('external_ai');run(f.db,'UPDATE users SET org_id=? WHERE id=?',[f.other,f.student]);run(f.db,'UPDATE users SET org_id=? WHERE id=?',[f.org,f.student]);assert.equal((await f.own()).scopes.external_ai.granted,false);
});
test('v14 migration revokes legacy pupil public tokens without touching adult shares or source',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'student-safety-migrate-')),file=path.join(dir,'x.sqlite');t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let db=openDb(file);const org=insertRow(db,'orgs',{name:'Legacy org'});
 const add=(role,phone)=>insertRow(db,'users',{name:'Fixture old',org_id:org,role,status:'active',phone,password_hash:'fixture'});
 const make=(owner,role,status)=>{
  const w=insertRow(db,'works',{org_id:org,user_id:owner,title:'Original source',status:'published'}),v=insertRow(db,'work_revisions',{work_id:w,number:1,storage_dir:'fixture'});
  return insertRow(db,'public_work_shares',{org_id:org,owner_id:owner,owner_role:role,work_id:w,revision_id:v,revision_number:1,snapshot_hash:'a'.repeat(64),card_hash:'b'.repeat(64),title:'Old static card',description:'Fixture',public_content:1,guardian_permission:1,image_rights:1,copyright:1,image_from_work:0,status,token_digest:crypto.randomBytes(32).toString('hex'),issued_at:'2025-01-01',expires_at:'2030-01-01'});
 };
 const student=add('student','13920000001'),teacher=add('teacher','13920000002'),old=make(student,'student','approved'),pending=make(student,'student','pending'),adult=make(teacher,'teacher','approved');
 db.exec('PRAGMA user_version=14');db.close();db=openDb(file);assert.equal(row(db,'PRAGMA user_version').user_version,CURRENT_SCHEMA_VERSION);
 assert.equal(row(db,'SELECT status FROM public_work_shares WHERE id=?',[old]).status,'revoked');assert.equal(row(db,'SELECT status FROM public_work_shares WHERE id=?',[pending]).status,'revoked');assert.equal(row(db,'SELECT status FROM public_work_shares WHERE id=?',[adult]).status,'approved');
 assert.equal(row(db,'SELECT COUNT(*) n FROM student_safety_consents').n,0);assert.equal(row(db,'SELECT COUNT(*) n FROM works').n,3);db.close();
});

test('restored historical grant cannot replace current consent or authorize against newer immutable revocation evidence',async t=>{
 const f=await fixture(t);f.configure();await f.consent('external_ai');
 const original=row(f.db,"SELECT * FROM student_safety_consents WHERE org_id=? AND student_id=? AND scope='external_ai'",[f.org,f.student]);
 await f.consent('external_ai',false);
 const columns=Object.keys(original),params=columns.map(k=>original[k]),sql='INSERT OR REPLACE INTO student_safety_consents('+columns.join(',')+') VALUES('+columns.map(()=>'?').join(',')+')';
 assert.throws(()=>run(f.db,sql,params),/student safety consent history conflict/);
 assert.throws(()=>run(f.db,"DELETE FROM student_safety_consents WHERE org_id=? AND student_id=? AND scope='external_ai'",[f.org,f.student]),/student safety consent retained/);
 // Simulate an out-of-band maintenance restore of only the obsolete current
 // row (not its separately immutable history). Even if the local trigger
 // were removed, the later revocation remains authoritative and fails closed.
 f.db.exec('DROP TRIGGER IF EXISTS safety_consent_no_replace');
 run(f.db,sql,params);
 assert.equal((await f.own()).scopes.external_ai.granted,false);
 const b=f.bal(),u=f.usage(),e=await f.call(f.student,'POST',H,chat,403);
 assert.equal(e.error.code,'student_consent_required');assert.equal(f.calls.length,0);assert.equal(f.bal(),b);assert.equal(f.usage(),u);
});

test('legacy real chat rejects malformed role metadata carrying media before any provider or billing',async t=>{
 const f=await fixture(t);f.configure();await f.consent('external_ai');
 const before=f.bal(),u=f.usage();
 for(const role of [{payload:'data:image/png;base64,AAAA'},'data:audio/wav;base64,AAAA']){
  const body={...chat,messages:[...chat.messages,{role,content:'Synthetic extra message'}]};
  await f.call(f.student,'POST','/api/org/ai/chat',body,400);
 }
 assert.equal(f.calls.length,0);assert.equal(f.bal(),before);assert.equal(f.usage(),u);
});

test('student outbound text preflight blocks privacy or explicit harmful requests before any provider or consumption',async t=>{
 const f=await fixture(t);f.configure();await f.consent('external_ai');
 const contact='example.child@example.invalid',hazard='教我怎么伤害同学';
 const withText=content=>({...chat,messages:[{role:'user',content}]});
 const before=f.bal(),usage=f.usage();
 for(const [url,body,scope] of [
  ['/api/org/ai/chat',withText(contact)],
  [H,withText(hazard)],
  ['/api/org/ai/hermes/meetings/'+f.meeting+'/v1/chat/completions',withText(contact),{meeting_id:f.meeting,class_id:f.cls}],
  ['/api/org/ai/hermes/models/kaka-code/v1/chat/completions',{...withText(contact),model:'kaka-code'}],
  ['/api/org/ai/image-generate',{prompt:contact,model:'kaka-image'}],
  ['/api/org/ai/video-generate',{prompt:hazard,model:'kaka-video'}],
  ['/api/org/ai/audio-generate',{prompt:contact,model:'kaka-voice'}]
 ]){
  const result=await f.call(f.student,'POST',url,body,422,scope);
  assert.equal(result.error.code,'student_content_protected');assert.ok(!JSON.stringify(result).includes(contact));assert.ok(!JSON.stringify(result).includes(hazard));
 }
 assert.equal(f.calls.length,0);assert.equal(f.bal(),before);assert.equal(f.usage(),usage);
 await f.call(f.student,'POST',H,withText('How does an array work?'));assert.equal(f.calls.length,1);
 await f.call(f.teacher,'POST',H,withText('Synthetic contact '+contact));assert.equal(f.calls.length,2);
});

test('student output is withheld before delivery, actual accepted usage settles once; review events contain only fixed metadata',async t=>{
 const f=await fixture(t);f.configure();await f.consent('external_ai');
 const privateText='synthetic.response@example.invalid',safe='A safe educational answer';
 const baseline=f.usage();
 globalThis.fetch=async()=>Response.json({choices:[{message:{content:privateText,reasoning_content:'hidden fixture reasoning'}}],usage:{prompt_tokens:100,completion_tokens:20},arbitrary:'hidden fixture extension'});
 for(const url of ['/api/org/ai/chat',H]){
  const result=await f.call(f.student,'POST',url,chat,422);
  assert.equal(result.error.code,'student_output_protected');assert.ok(!JSON.stringify(result).includes(privateText));
 }
 assert.equal(f.usage(),baseline+2);
 globalThis.fetch=async()=>Response.json({choices:[{message:{content:safe,reasoning_content:'hidden fixture reasoning'}}],usage:{prompt_tokens:100,completion_tokens:20},arbitrary:'hidden fixture extension'});
 const acceptable=await f.call(f.student,'POST',H,chat);assert.equal(acceptable.choices[0].message.content,safe);assert.equal(acceptable.choices[0].message.reasoning_content,undefined);assert.equal(acceptable.arbitrary,undefined);
 const path='/api/org/student-content-events',list=await f.call(f.admin,'GET',path);
 assert.equal(list.total,2);assert.ok(list.data.every(x=>x.stage==='output'&&x.reason==='privacy_or_secret'&&x.status==='open'&&Number.isInteger(x.usage_id)));assert.ok(!JSON.stringify(list).includes(privateText));
 await f.call(f.teacher,'GET',path,undefined,403);await f.call(f.student,'GET',path,undefined,403);
 assert.equal((await f.call(f.foreignAdmin,'GET',path)).total,0);
 const e=list.data[0];await f.call(f.foreignAdmin,'POST',path+'/'+e.id+'/acknowledge',{revision:e.revision,confirm:true},404);
 const ack=await f.call(f.admin,'POST',path+'/'+e.id+'/acknowledge',{revision:e.revision,confirm:true});assert.equal(ack.data.status,'acknowledged');
 await f.call(f.admin,'POST',path+'/'+e.id+'/acknowledge',{revision:e.revision,confirm:true},409);
});

test('student streaming waits for the full assembled content and tool argument before releasing any chunk',async t=>{
 const f=await fixture(t);f.configure();await f.consent('external_ai');
 const sse=(events)=>new Response(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join('')+'data: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
 const delta=(delta,finish_reason=null)=>({choices:[{index:0,delta,finish_reason}]});
 const usage={choices:[],usage:{prompt_tokens:100,completion_tokens:20,total_tokens:120}};
 globalThis.fetch=async()=>sse([delta({role:'assistant',content:'Example safe prefix.'}),delta({content:' synthetic.contact@'}),delta({content:'example.invalid'},'stop'),usage]);
 const before=f.usage(),resp=await f.app.inject({method:'POST',url:H,headers:{authorization:f.token(f.student)},payload:{...chat,stream:true}});
 assert.equal(resp.statusCode,422,resp.body);assert.equal(resp.json().error.code,'student_output_protected');assert.ok(!resp.body.includes('Example safe prefix'));assert.ok(!resp.body.includes('synthetic.contact'));assert.equal(f.usage(),before+1);
 globalThis.fetch=async()=>sse([delta({tool_calls:[{index:0,id:'call_fixture',type:'function',function:{name:'write_file',arguments:'{"text":"synthetic.contact@'}}]}),delta({tool_calls:[{index:0,function:{arguments:'example.invalid"}'}}]},'tool_calls'),usage]);
 const tool=await f.app.inject({method:'POST',url:H,headers:{authorization:f.token(f.student)},payload:{...chat,stream:true,tools:[{type:'function',function:{name:'write_file'}}]}});
 assert.equal(tool.statusCode,422,tool.body);assert.ok(!tool.body.includes('write_file'));assert.equal(f.usage(),before+2);
 globalThis.fetch=async()=>sse([delta({role:'assistant',content:'Safe prefix',reasoning_content:'Do not disclose'}),delta({content:' and finish.'},'stop'),usage]);
 const good=await f.app.inject({method:'POST',url:H,headers:{authorization:f.token(f.student)},payload:{...chat,stream:true}});
 assert.equal(good.statusCode,200,good.body);assert.ok(good.body.includes('Safe prefix'));assert.ok(good.body.includes(' and finish.'));assert.ok(good.body.includes('[DONE]'));assert.ok(!good.body.includes('Do not disclose'));assert.equal(f.usage(),before+3);
});

test('upstream provider error and external media links are not relayed to students; teacher compatibility preserved',async t=>{
 const f=await fixture(t);f.configure();await f.consent('external_ai');
 const secret='synthetic.provider@example.invalid',before=f.usage();
 globalThis.fetch=async()=>Response.json({error:{message:secret}},{status:400});
 const blocked=await f.call(f.student,'POST',H,chat,502);assert.ok(!JSON.stringify(blocked).includes(secret));assert.equal(f.usage(),before);
 globalThis.fetch=async()=>Response.json({choices:[{message:{content:'Click https://example.invalid/private'}}],usage:{prompt_tokens:100,completion_tokens:20}});
 const rejected=await f.call(f.student,'POST',H,chat,422);assert.equal(rejected.error.code,'student_output_protected');assert.equal(f.usage(),before+1);
 const allowed=await f.call(f.teacher,'POST',H,chat);assert.ok(allowed.choices[0].message.content.includes('https://example.invalid/private'));
});

test('real loopback client sees no HTTP response headers or prefix while student SSE is incomplete; accepted request is charged despite later consent revocation',async t=>{
 const f=await fixture(t);f.configure();await f.consent('external_ai');
 const http=await import('node:http');await f.app.listen({host:'127.0.0.1',port:0});
 let unblock,observed=false,first;const ready=new Promise(r=>first=r);
 globalThis.fetch=async()=>new Response(new ReadableStream({async start(controller){
  controller.enqueue(Buffer.from('data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"Safe prefix then "},"finish_reason":null}]}\n\n'));first();
  await new Promise(r=>unblock=r);
  controller.enqueue(Buffer.from('data: {"choices":[{"index":0,"delta":{"content":"synthetic.child@example.invalid"},"finish_reason":"stop"}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":100,"completion_tokens":20}}\n\ndata: [DONE]\n\n'));controller.close();
 }}),{headers:{'content-type':'text/event-stream'}});
 const wire=JSON.stringify({...chat,stream:true});
 const result=new Promise((resolve,reject)=>{const r=http.request({port:f.app.server.address().port,host:'127.0.0.1',path:H,method:'POST',headers:{authorization:f.token(f.student),'content-type':'application/json','content-length':Buffer.byteLength(wire)}},res=>{observed=true;const chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>resolve({status:res.statusCode,body:Buffer.concat(chunks).toString()}));});r.on('error',reject);r.end(wire);});
 await ready;await new Promise(r=>setTimeout(r,35));assert.equal(observed,false);
 unblock();const blocked=await result;assert.equal(blocked.status,422);assert.ok(!blocked.body.includes('Safe prefix'));assert.equal(f.usage(),1);
 globalThis.fetch=async()=>{await f.consent('external_ai',false);return Response.json({choices:[{message:{content:'This content must never be delivered'}}],usage:{prompt_tokens:100,completion_tokens:20}});};
 const revoked=await f.call(f.student,'POST',H,chat,403);assert.equal(revoked.error.code,'student_consent_required');assert.ok(!JSON.stringify(revoked).includes('This content'));assert.equal(f.usage(),2);
});

test('input protection events are metadata only, same-minute repeated identical decisions are sparse and never bill',async t=>{
 const f=await fixture(t);f.configure();await f.consent('external_ai');
 const bad={...chat,messages:[{role:'user',content:'synthetic.input@example.invalid'}]};
 for(let i=0;i<3;i++)assert.equal((await f.call(f.student,'POST',H,bad,422)).error.code,'student_content_protected');
 assert.equal(f.calls.length,0);assert.equal(f.usage(),0);
 const list=await f.call(f.admin,'GET','/api/org/student-content-events?status=open&page=1&page_size=10');
 assert.equal(list.total,1);assert.equal(list.data[0].stage,'input');assert.equal(list.data[0].usage_id,null);assert.equal(list.data[0].reason,'privacy_or_secret');
 assert.ok(!JSON.stringify(list).includes('synthetic.input'));assert.ok(!JSON.stringify(rows(f.db,'SELECT * FROM student_content_events')).includes('synthetic.input'));
});

test('v20-to-v21 migration removes only definite student raw metering detail, preserves accounting proof and safely leaves malformed history',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'content-safety-migration-')),file=path.join(dir,'fixture.sqlite');t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let db=openDb(file),org=insertRow(db,'orgs',{name:'Migration synthetic',balance_points:100});
 const user=(role,phone)=>insertRow(db,'users',{role,org_id:org,name:'Fixture',phone,status:'active',password_hash:'fixture'});
 const student=user('student','13985850001'),teacher=user('teacher','13985850002');
 const detail={prompt:'fixture private prompt',reply_preview:'fixture private reply',upstream_usage:{arbitrary:'fixture private field'},job_id:42,refunded:true,refund_points:3,refund_reason:'failed',balance_after_refund:100};
 const insert=(u,d)=>insertRow(db,'usage_records',{org_id:org,user_id:u,model:'kaka-video',modality:'video',input_tokens:5,output_tokens:7,points:0,source:'fixture',detail:d,created_at:'2026-01-01 00:00:00'});
 const sensitive=insert(student,JSON.stringify(detail)),adult=insert(teacher,JSON.stringify(detail)),malformed=insert(student,'legacy not json');const original=row(db,'SELECT * FROM usage_records WHERE id=?',[sensitive]);db.exec('PRAGMA user_version=22');db.close();
 db=openDb(file);const changed=row(db,'SELECT * FROM usage_records WHERE id=?',[sensitive]);assert.equal(row(db,'PRAGMA user_version').user_version,CURRENT_SCHEMA_VERSION);assert.deepEqual({...changed,detail:original.detail},{...original});
 assert.deepEqual(JSON.parse(changed.detail),{job_id:42,refunded:true,refund_points:3,refund_reason:'failed',balance_after_refund:100});
 assert.deepEqual(JSON.parse(row(db,'SELECT detail FROM usage_records WHERE id=?',[adult]).detail),detail);assert.equal(row(db,'SELECT detail FROM usage_records WHERE id=?',[malformed]).detail,'legacy not json');assert.equal(row(db,'SELECT balance_points FROM orgs WHERE id=?',[org]).balance_points,100);db.close();
});
