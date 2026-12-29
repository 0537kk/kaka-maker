import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import http from 'node:http';
import {once} from 'node:events';

const tmp=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'kaka-package-entitlement-'));
for(const k of Object.keys(process.env))if(k.startsWith('KAKA_'))delete process.env[k];
Object.assign(process.env,{NODE_ENV:'test',KAKA_DATA_DIR:tmp,KAKA_DB:path.join(tmp,'unused.sqlite'),
 KAKA_JWT_SECRET:crypto.randomBytes(32).toString('hex'),KAKA_AI_ENC_KEY:crypto.randomBytes(32).toString('hex'),
 KAKA_SMS_MODE:'disabled',KAKA_PAYMENT_MODE:'disabled',KAKA_ASR_TEST_LOOPBACK:'1'});
after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
const {openDb,insertRow,row,run}=await import('../src/db.js');
const {buildApp}=await import('../src/app.js');
const {signToken}=await import('../src/auth.js');
const {saveProviderConfig,saveModelBinding,runtimeConfigForClient}=await import('../src/ai-provider.js');
const {saveAsrConfig,asrModelForClient,publicAsrConfig}=await import('../src/asr-service.js');
const {grantSyntheticStudentConsents}=await import('./support/student-consent-fixtures.js');
const {legacyAcceptedSyntheticVideo}=await import('./support/media-review-fixtures.js');
const DS='http://127.0.0.1:40591/deepseek',ARK='http://127.0.0.1:40592/ark';
const DS_KEY='synthetic-entitlement-ds-key-only', ARK_KEY='synthetic-entitlement-ark-key-only';
const I='/api/org/ai',H=I+'/hermes',K='/api/org/knowledge',CODE=H+'/models/kaka-code';
const FUTURE='2099-12-31',PAST='1900-01-01';
const ALL=['kaka-chat','kaka-alt','kaka-code','kaka-vision','kaka-asr','kaka-image','kaka-video','kaka-voice'];
const MESSAGES=[{role:'user',content:'Explain geometric patterns'}];
function tinyPng(){
 const crc=buf=>{let c=0xffffffff;for(const b of buf){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return(c^0xffffffff)>>>0;};
 const chunk=(type,d)=>{const t=Buffer.from(type),n=Buffer.alloc(4),sum=Buffer.alloc(4);n.writeUInt32BE(d.length);sum.writeUInt32BE(crc(Buffer.concat([t,d])));return Buffer.concat([n,t,d,sum]);};
 const head=Buffer.alloc(13);head.writeUInt32BE(1);head.writeUInt32BE(1,4);head[8]=8;head[9]=6;
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',head),chunk('IDAT',zlib.deflateSync(Buffer.alloc(5))),chunk('IEND',Buffer.alloc(0))]);
}
function wav(){
 const out=Buffer.alloc(44+16000*2);out.write('RIFF');out.writeUInt32LE(out.length-8,4);out.write('WAVEfmt ',8);out.writeUInt32LE(16,16);out.writeUInt16LE(1,20);out.writeUInt16LE(1,22);out.writeUInt32LE(16000,24);out.writeUInt32LE(32000,28);out.writeUInt16LE(2,32);out.writeUInt16LE(16,34);out.write('data',36);out.writeUInt32LE(32000,40);return out;
}
const png=tinyPng(),pin=m=>({expected_provider:m.provider,expected_upstream_model:m.upstream_model,expected_binding_version:m.binding_version});

async function fixture(t){
 const db=openDb(':memory:'),dir=fs.mkdtempSync(path.join(tmp,'case-'));
 for(const [name,modality] of [['kaka-chat','chat'],['kaka-image','image'],['kaka-video','video'],['kaka-voice','audio']])
  insertRow(db,'ai_models',{name,provider:'kaka',base_url:'mock://kaka-demo',modality,input_price:1,output_price:2,price_per_call:8,enabled:1,is_default:name==='kaka-chat'?1:0});
 const org=insertRow(db,'orgs',{name:'Synthetic package school',balance_points:10000,status:'active'}),
   otherOrg=insertRow(db,'orgs',{name:'Another synthetic school',balance_points:2000,status:'active'});
 let n=0;const add=(role,org_id)=>insertRow(db,'users',{name:'Synthetic role '+ ++n,phone:'1398765'+String(n).padStart(4,'0'),role,org_id,password_hash:'synthetic',status:'active'});
 const platform=add('platform_admin',null),manager=add('org_admin',org),teacher=add('teacher',org),student=add('student',org),peer=add('student',org),foreign=add('student',otherOrg);
 const ownPkg=insertRow(db,'billing_packages',{org_id:org,name:'Synthetic restricted',monthly_points:10,monthly_price:0,active:1,allowed_models:null});
 const otherPkg=insertRow(db,'billing_packages',{org_id:otherOrg,name:'Synthetic other',monthly_points:10,monthly_price:0,active:1,allowed_models:'["kaka-chat"]'});
 const cls=insertRow(db,'classes',{org_id:org,teacher_id:teacher,name:'Class',package_id:ownPkg,status:'active'}),
   series=insertRow(db,'course_series',{source:'official',title:'Synthetic course',status:'published'}),
   lesson=insertRow(db,'lessons',{series_id:series,title:'Synthetic lesson',status:'published'}),
   meeting=insertRow(db,'meetings',{org_id:org,class_id:cls,lesson_id:lesson,opened_by:teacher,title:'Classroom',state:'live',cap_per_student:50});
 insertRow(db,'class_members',{class_id:cls,user_id:student});insertRow(db,'meeting_members',{meeting_id:meeting,user_id:student});
 grantSyntheticStudentConsents(db,null,['external_ai','media_upload']);
 const asrCalls=[],server=http.createServer(async(req,res)=>{
  for await(const _chunk of req){}
  asrCalls.push(req.url);res.setHeader('Content-Type','application/json');res.end(JSON.stringify({text:'Synthetic ASR words'}));
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const speech='http://127.0.0.1:'+server.address().port+'/v1';
 const app=await buildApp({db,cloudDir:dir});
 const outbound=[],oldFetch=globalThis.fetch;let videoSerial=0,videoState='succeeded';
 globalThis.fetch=async(url,opts={})=>{
  const s=String(url);assert.ok(s.startsWith(DS+'/')||s.startsWith(ARK+'/'),'no actual network fetch');
  const body=opts.body?JSON.parse(opts.body):null;outbound.push({url:s,body});
  if(s.endsWith('/chat/completions'))return Response.json({model:body.model,choices:[{message:{content:'Synthetic answer'}}],usage:{prompt_tokens:1000,completion_tokens:500}});
  if(s.endsWith('/images/generations'))return Response.json({data:[{b64_json:png.toString('base64')}]});
  if(s.endsWith('/contents/generations/tasks'))return Response.json({id:'synthetic-video-job-'+ ++videoSerial});
  if(/\/contents\/generations\/tasks\/synthetic-video-job-[0-9]+$/.test(s))return Response.json(videoState==='failed'?{status:'failed'}:{status:'succeeded',content:{video_url:'https://example.invalid/synthetic.mp4'}});
  if(s.endsWith('/contents/generations'))return Response.json({data:[{url:'https://example.invalid/synthetic.mp3'}]});
  throw Error('unrecognized synthetic endpoint');
 };
 t.after(async()=>{globalThis.fetch=oldFetch;await app.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));db.close();fs.rmSync(dir,{recursive:true,force:true})});
 saveProviderConfig(db,{provider:'deepseek',base_url:DS,api_key:DS_KEY,upstream_model:'synthetic-chat',default_model:'kaka-chat',enabled:true,allow_demo_fallback:true});
 insertRow(db,'ai_models',{name:'kaka-alt',provider:'deepseek',base_url:DS,modality:'chat',upstream_model:'synthetic-alt-chat',input_price:7,output_price:11,enabled:1,is_default:0});
 const media=[['kaka-image','synthetic-image'],['kaka-video','synthetic-video'],['kaka-voice','synthetic-audio']];
 for(const [name,upstream_model] of media)saveModelBinding(db,{name,provider:'doubao',base_url:ARK,api_key:ARK_KEY,upstream_model,enabled:true,auto_fill:false,confirm_shared_provider_change:true});
 saveModelBinding(db,{name:'kaka-code',provider:'doubao',base_url:ARK,api_key:ARK_KEY,upstream_model:'synthetic-code',
  enabled:true,auto_fill:false,confirm_chat_compatible:true,confirm_shared_provider_change:true});
 saveModelBinding(db,{name:'kaka-vision',provider:'doubao',base_url:ARK,api_key:ARK_KEY,upstream_model:'synthetic-vision',
  enabled:true,auto_fill:false,confirm_vision_compatible:true,confirm_shared_provider_change:true});
 saveAsrConfig(db,{revision:publicAsrConfig(db).revision,enabled:true,provider_label:'Synthetic speech',base_url:speech,
  upstream_model:'synthetic-asr',price_per_minute:60,api_key:'synthetic-asr-key-only',confirm_asr_compatible:true});
 const scoped={meeting_id:meeting,class_id:cls};
 const ordinaryTokens=new Map([platform,manager,teacher,student,peer,foreign].map(id=>[id,signToken(row(db,'SELECT * FROM users WHERE id=?',[id]))]));
 const handoffToken=signToken(row(db,'SELECT * FROM users WHERE id=?',[student]),scoped);
 const api=(user,method,url,payload,scope=false)=>app.inject({method,url,payload,headers:{authorization:'Bearer '+(scope?handoffToken:ordinaryTokens.get(user))}});
 const config=async user=>{const r=await api(user,'GET',I+'/runtime-config');assert.equal(r.statusCode,200);return r.json().data;};
 const catalog=runtimeConfigForClient(db),asr=asrModelForClient(db);
 assert.ok(catalog.models.some(x=>x.id==='kaka-alt'));assert.ok(catalog.named_models.length&&catalog.vision_model&&asr&&catalog.knowledge_models.length);
 const own=await api(manager,'POST','/api/org/knowledge-bases',{name:'Synthetic geometry reference',status:'published',agent_enabled:true});
 assert.equal(own.statusCode,201);const kb=own.json().data;
 const doc=await api(manager,'POST','/api/org/knowledge-docs',{kb_id:kb.id,title:'Geometry reference',content:'Geometry patterns and symmetry are suitable for a lesson.'});
 assert.equal(doc.statusCode,201);
 const approved=await api(manager,'PUT','/api/org/knowledge-bases/'+kb.id,{student_visible:true,confirm_student_safe:true});assert.equal(approved.statusCode,200);
 const setList=(list,active=1)=>run(db,'UPDATE billing_packages SET allowed_models=?,active=? WHERE id=?',[list===null?null:JSON.stringify(list),active,ownPkg]);
 const bind=(user,id,date)=>run(db,'UPDATE users SET package_id=?,package_expire_at=? WHERE id=?',[id,date,user]);
 const references=async(user,scope=false)=>{const r=await api(user,'POST',K+'/search',{query:'Geometry patterns',kb_ids:[kb.id]},scope);assert.equal(r.statusCode,200);return [r.json().data.results[0].ref];};
 return {db,org,otherOrg,platform,manager,teacher,student,peer,foreign,ownPkg,otherPkg,meeting,cls,api,config,catalog,asr,asrCalls,outbound,setList,bind,references,setVideoState:x=>{videoState=x}};
}

function denial(r,expected){
 assert.equal(r.statusCode,403);
 assert.equal(r.json().error?.code,expected);
 assert.equal(Object.hasOwn(r.json(),'data'),false);
}
function ledger(f){return {usage:row(f.db,'SELECT COUNT(*) n FROM usage_records').n,
 points:row(f.db,'SELECT balance_points FROM orgs WHERE id=?',[f.org]).balance_points,
 rows:row(f.db,'SELECT COUNT(*) n FROM point_ledger').n,
 jobs:row(f.db,'SELECT COUNT(*) n FROM ai_media_jobs').n,asr:row(f.db,'SELECT COUNT(*) n FROM asr_requests').n};
}
function noEffects(f,before,requests=0){assert.deepEqual(ledger(f),before);assert.equal(f.outbound.length,requests);assert.equal(f.asrCalls.length,0);}

test('explicit zero paid models blocks every paid gateway including billed mock, strict classroom and named aliases before reserve/fetch',async t=>{
 const f=await fixture(t);
 f.setList([]);f.bind(f.student,f.ownPkg,FUTURE);f.bind(f.teacher,f.ownPkg,FUTURE);
 const b=ledger(f),ref=await f.references(f.student,true);
 const chat={model:'kaka-chat',messages:MESSAGES,max_tokens:16};
 const v={confirmed:true,question:'Describe the shape',image_data_uri:'data:image/png;base64,'+png.toString('base64'),...pin(f.catalog.vision_model)};
 const a={confirmed:true,audio_data_uri:'data:audio/wav;base64,'+wav().toString('base64'),request_id:crypto.randomUUID(),...pin(f.asr)};
 const k={confirmed:true,question:'Explain pattern',references:ref,model:'kaka-chat',...pin(f.catalog.knowledge_models.find(x=>x.id==='kaka-chat'))};
 const inputs=[
  [I+'/chat',chat,false],[I+'/chat',{...chat,model:'kaka-local'},false],[I+'/chat',{messages:MESSAGES},false],
  [H+'/v1/chat/completions',{...chat,model:'synthetic-chat'},false],
  [H+'/meetings/'+f.meeting+'/v1/chat/completions',{...chat,model:'kaka-chat'},true],
  [CODE+'/v1/chat/completions',{...chat,model:'synthetic-code'},false],
  [CODE+'/meetings/'+f.meeting+'/v1/chat/completions',{...chat,model:'kaka-code'},true],
  [I+'/vision-analyze',v,false],[I+'/vision-analyze/meetings/'+f.meeting,v,true],
  [I+'/asr-transcribe',a,false],[I+'/asr-transcribe/meetings/'+f.meeting,{...a,request_id:crypto.randomUUID()},true],
  [K+'/answer',k,false],[K+'/answer/meetings/'+f.meeting,k,true],
  [I+'/image-generate',{model:'kaka-image',prompt:'A geometric illustration'},false],
  [I+'/video-generate',{model:'kaka-video',prompt:'A rotating polygon'},false],
  [I+'/audio-generate',{model:'kaka-voice',prompt:'Name shapes'},false],
 ];
 for(const [url,body,scope] of inputs)denial(await f.api(f.student,'POST',url,body,scope),'package_model_not_allowed');
 denial(await f.api(f.teacher,'POST',I+'/chat',chat),'package_model_not_allowed');
 noEffects(f,b);
 const cfg=await f.config(f.student),p=cfg.package_entitlement;
 assert.equal(p.status,'active');assert.deepEqual(p.allowed_models,[]);assert.equal(p.local_demo_allowed,true);assert.equal(p.server_demo_allowed,false);
 assert.equal(cfg.default_model,null);assert.equal(cfg.configured_default_model,'kaka-chat');assert.equal(cfg.mode,'deepseek');
 assert.equal(cfg.models.filter(x=>!x.demo).length,0);assert.deepEqual(cfg.named_models,[]);assert.equal(cfg.vision_model,null);assert.equal(cfg.asr_model,null);assert.deepEqual(cfg.knowledge_models,[]);
 assert.ok(ALL.every(id=>p.blocked_models.some(x=>x.id===id&&x.code==='package_model_not_allowed')));
 const list=(await f.api(f.student,'GET',I+'/models')).json();assert.equal(list.data.length,0);
 assert.equal((await f.api(f.student,'GET','/api/auth/me')).statusCode,200);
});

test('logical selected slot resolves its actual upstream and price; disallowed global default is not silently replaced',async t=>{
 const f=await fixture(t);f.setList(['kaka-alt']);f.bind(f.peer,f.ownPkg,FUTURE);
 const cfg=await f.config(f.peer);
 assert.deepEqual(cfg.models.filter(x=>!x.demo).map(x=>x.id),['kaka-alt']);
 assert.equal(cfg.default_model,null);assert.equal(cfg.configured_default_model,'kaka-chat');
 const chat={messages:MESSAGES,max_tokens:16};
 const before=ledger(f);
 denial(await f.api(f.peer,'POST',I+'/chat',chat),'package_model_not_allowed');
 denial(await f.api(f.peer,'POST',H+'/v1/chat/completions',{...chat,model:'synthetic-chat'}),'package_model_not_allowed');
 noEffects(f,before);
 const r=await f.api(f.peer,'POST',I+'/chat',{...chat,model:'kaka-alt'});assert.equal(r.statusCode,200);
 const h=await f.api(f.peer,'POST',H+'/v1/chat/completions',{...chat,model:'synthetic-alt-chat'});assert.equal(h.statusCode,200);
 assert.deepEqual(f.outbound.map(x=>x.body.model),['synthetic-alt-chat','synthetic-alt-chat']);
 const records=f.db.prepare('SELECT model,points FROM usage_records ORDER BY id').all();
 assert.deepEqual(records.map(x=>[x.model,x.points]),[['kaka-alt',13],['kaka-alt',13]]);
});

test('binding validity, Beijing expiry, legacy shared, no class inference, sold-stop and org-admin exemption',async t=>{
 const f=await fixture(t),chat={model:'kaka-chat',messages:MESSAGES,max_tokens:16};
 for(const value of [PAST,null,'bad-date']){
  f.setList(value===null?[]:null);f.bind(f.student,f.ownPkg,value);
  denial(await f.api(f.student,'POST',I+'/chat',chat),value===PAST?'package_expired':'package_invalid');
 }
 f.setList(['kaka-chat']);f.bind(f.student,f.otherPkg,FUTURE);
 denial(await f.api(f.student,'POST',I+'/chat',chat),'package_invalid');
 f.bind(f.student,999999,FUTURE);
 denial(await f.api(f.student,'POST',I+'/chat',chat),'package_invalid');
 f.bind(f.student,f.ownPkg,FUTURE);
 run(f.db,'UPDATE billing_packages SET allowed_models=? WHERE id=?',['["synthetic-chat"]',f.ownPkg]);
 denial(await f.api(f.student,'POST',I+'/chat',chat),'package_invalid');
 assert.equal((await f.api(f.student,'GET','/api/auth/me')).statusCode,200);
 const before=ledger(f);assert.equal(before.usage,0);assert.equal(f.outbound.length,0);
 // Existing stopped-sale package with valid entitlement still authorizes purchase's use.
 f.setList(['kaka-chat'],0);
 assert.equal((await f.api(f.student,'POST',I+'/chat',chat)).statusCode,200);
 f.setList(null,0);f.bind(f.student,f.ownPkg,null);
 assert.equal((await f.config(f.student)).package_entitlement.status,'shared');
 assert.equal((await f.api(f.student,'POST',I+'/chat',{...chat,model:'kaka-local'})).statusCode,200);
 f.setList([]);f.bind(f.student,null,null); // class package still restricted; no implicit inheritance.
 assert.equal((await f.config(f.student)).package_entitlement.status,'shared');
 assert.equal((await f.api(f.student,'POST',I+'/chat',chat)).statusCode,200);
 f.bind(f.manager,f.ownPkg,PAST);
 assert.equal((await f.config(f.manager)).package_entitlement.status,'shared');
 assert.equal((await f.api(f.manager,'POST',I+'/chat',chat)).statusCode,200);
});

test('paid video already accepted under a valid package can still be queried and settled after expiry, for teacher and student',async t=>{
 const f=await fixture(t);f.setList(['kaka-video']);
 const body={model:'kaka-video',prompt:'A rotating polygon'},jobs=[];
 for(const user of [f.peer,f.teacher]){
  f.bind(user,f.ownPkg,FUTURE);
  let id;
  if(user===f.peer){const blocked=await f.api(user,'POST',I+'/video-generate',body);assert.equal(blocked.statusCode,503);assert.equal(blocked.json().error.code,'student_media_review_unavailable');id=legacyAcceptedSyntheticVideo(f.db,{org:f.org,user,taskId:'synthetic-video-job-999',points:8,upstreamModel:'synthetic-video'});}
  else{const r=await f.api(user,'POST',I+'/video-generate',body);assert.equal(r.statusCode,200);id=r.json().data.task_id;}
  assert.ok(id);jobs.push({user,id});
  f.bind(user,f.ownPkg,PAST);
  denial(await f.api(user,'POST',I+'/video-generate',body),'package_expired');
 }
 const paid=ledger(f);assert.equal(paid.jobs,2);assert.equal(paid.usage,2);assert.equal(f.outbound.length,1);
 const inaccessible=await f.api(f.student,'GET',I+'/video-generate/'+jobs[0].id);assert.equal(inaccessible.statusCode,404);
 for(const {user,id} of jobs){
  const result=await f.api(user,'GET',I+'/video-generate/'+id);assert.equal(result.statusCode,200);assert.equal(result.json().data.status,user===f.peer?'review_unavailable':'succeeded');if(user===f.peer)assert.equal(result.json().data.url,undefined);
 }
 assert.deepEqual(ledger(f),paid);assert.equal(f.outbound.length,3);
});

test('unproven teacher or org-admin job is not an excuse to fetch an upstream video after entitlement changes',async t=>{
 const f=await fixture(t);f.setList(['kaka-video']);f.bind(f.teacher,f.ownPkg,PAST);
 const before=ledger(f);
 for(const user_id of [f.teacher,f.manager]){
  const job=insertRow(f.db,'ai_media_jobs',{org_id:f.org,user_id,provider:'doubao',model_name:'kaka-video',upstream_model:'synthetic-video',upstream_task_id:'synthetic-video-job-'+(user_id+100),status:'submitted',points:8,settled:0});
  const r=await f.api(user_id,'GET',I+'/video-generate/'+job);
  assert.equal(r.statusCode,404);assert.equal(r.json().error.code,'task_not_found');
 }
 assert.equal(f.outbound.length,0);
 assert.equal(ledger(f).points,before.points);assert.equal(ledger(f).usage,before.usage);assert.equal(ledger(f).rows,before.rows);
});

test('ambiguous provider alias cannot choose a different permitted slot, and technical account expiry remains independent',async t=>{
 const f=await fixture(t);f.setList(['kaka-alt']);f.bind(f.peer,f.ownPkg,FUTURE);
 run(f.db,"UPDATE ai_models SET upstream_model='synthetic-chat' WHERE name='kaka-alt'");
 const before=ledger(f);
 const r=await f.api(f.peer,'POST',H+'/v1/chat/completions',{model:'synthetic-chat',messages:MESSAGES});
 assert.equal(r.statusCode,409);assert.equal(r.json().error.code,'model_alias_ambiguous');
 noEffects(f,before);
 // Explicit logical alt is still the permitted slot (though now it deliberately
 // references the same provider model); billing identifies that exact slot.
 const allowed=await f.api(f.peer,'POST',H+'/v1/chat/completions',{model:'kaka-alt',messages:MESSAGES});
 assert.equal(allowed.statusCode,200);assert.equal(row(f.db,'SELECT model FROM usage_records').model,'kaka-alt');
 run(f.db,"UPDATE users SET account_expires_at='1900-01-01T00:00:00.000Z' WHERE id=?",[f.peer]);
 const expired=await f.api(f.peer,'POST',I+'/chat',{model:'kaka-alt',messages:MESSAGES});
 assert.equal(expired.statusCode,403);assert.equal(expired.json().error.code,'account_expired');assert.equal(f.outbound.length,1);
});

test('purchased expiry includes the whole Beijing end date independent of machine timezone',async t=>{
 const f=await fixture(t),{getPackageEntitlement}=await import('../src/package-entitlements.js');
 f.setList(['kaka-chat']);f.bind(f.peer,f.ownPkg,'2027-01-01');
 const before=process.env.TZ;
 try{
  for(const tz of ['UTC','America/Los_Angeles','Asia/Tokyo']){
   process.env.TZ=tz;
   assert.equal(getPackageEntitlement(f.db,f.peer,Date.parse('2027-01-01T15:59:59.999Z')).status,'active');
   assert.equal(getPackageEntitlement(f.db,f.peer,Date.parse('2027-01-01T16:00:00.000Z')).status,'expired');
  }
 }finally{if(before===undefined)delete process.env.TZ;else process.env.TZ=before}
});

test('verified refunded video terminal remains idempotently readable after expiry without provider or ledger calls; corrupt proof rejects',async t=>{
 const f=await fixture(t);f.setList(['kaka-video']);f.bind(f.teacher,f.ownPkg,FUTURE);
 const start=ledger(f),r=await f.api(f.teacher,'POST',I+'/video-generate',{model:'kaka-video',prompt:'A synthetic rotating polygon'});
 assert.equal(r.statusCode,200);const id=r.json().data.task_id,url=I+'/video-generate/'+id;
 f.bind(f.teacher,f.ownPkg,PAST);f.setVideoState('failed');
 const first=await f.api(f.teacher,'GET',url);assert.equal(first.statusCode,200);assert.equal(first.json().data.refunded,true);
 const after=ledger(f),calls=f.outbound.length,job=row(f.db,'SELECT * FROM ai_media_jobs WHERE id=?',[id]);
 assert.equal(after.points,start.points);assert.equal(after.usage,start.usage+1);
 assert.equal(row(f.db,"SELECT COUNT(*) n FROM point_ledger WHERE ref_type='ai_video_refund' AND ref_id=?",[id]).n,1);
 run(f.db,"UPDATE ai_providers SET enabled=0 WHERE provider='doubao'");
 const second=await f.api(f.teacher,'GET',url);
 assert.equal(second.statusCode,200);assert.equal(second.json().data.status,'failed');assert.equal(second.json().data.refunded,true);
 assert.deepEqual(ledger(f),after);assert.equal(f.outbound.length,calls);
 const proof=row(f.db,'SELECT detail FROM usage_records WHERE id=?',[job.usage_id]);
 run(f.db,'UPDATE usage_records SET detail=? WHERE id=?',[JSON.stringify({...JSON.parse(proof.detail),refund_points:job.points+1}),job.usage_id]);
 assert.equal((await f.api(f.teacher,'GET',url)).statusCode,404);
 run(f.db,'UPDATE usage_records SET detail=? WHERE id=?',[proof.detail,job.usage_id]);
 const refund=row(f.db,"SELECT id FROM point_ledger WHERE ref_type='ai_video_refund' AND ref_id=?",[id]);
 run(f.db,'UPDATE point_ledger SET points=? WHERE id=?',[job.points+1,refund.id]);
 assert.equal((await f.api(f.teacher,'GET',url)).statusCode,404);
 assert.equal(f.outbound.length,calls);assert.deepEqual(ledger(f),after);
});
