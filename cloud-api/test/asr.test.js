import {approveSyntheticMedia} from './support/media-review-fixtures.js';
import {grantSyntheticStudentConsents} from './support/student-consent-fixtures.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {openDb,insertRow,row,rows,run} from '../src/db.js';
import {buildApp} from '../src/app.js';
import {signToken} from '../src/auth.js';
import {runtimeConfigForClient} from '../src/ai-provider.js';
import {validateAsrAudio,isPublicAddress} from '../src/asr-service.js';

const ADMIN='/api/admin/asr-config',API='/api/org/ai/asr-transcribe',KEY='synthetic-ASR-key-only',MODEL='gpt-test-transcribe',LABEL='Synthetic ASR';
function wav(samples=16000){
 const out=Buffer.alloc(44+samples*2);
 out.write('RIFF',0);out.writeUInt32LE(out.length-8,4);out.write('WAVEfmt ',8);out.writeUInt32LE(16,16);
 out.writeUInt16LE(1,20);out.writeUInt16LE(1,22);out.writeUInt32LE(16000,24);out.writeUInt32LE(32000,28);out.writeUInt16LE(2,32);out.writeUInt16LE(16,34);
 out.write('data',36);out.writeUInt32LE(samples*2,40);for(let i=0;i<samples;i++)out.writeInt16LE((i%128)-64,44+i*2);return out;
}
const uri=b=>'data:audio/wav;base64,'+b.toString('base64');
async function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'asr-test-')),db=openDb(path.join(dir,'test.sqlite'));
 const previous={NODE_ENV:process.env.NODE_ENV,KAKA_ASR_TEST_LOOPBACK:process.env.KAKA_ASR_TEST_LOOPBACK,KAKA_AI_ENC_KEY:process.env.KAKA_AI_ENC_KEY,KAKA_ASR_ALLOWED_HOSTS:process.env.KAKA_ASR_ALLOWED_HOSTS};
 Object.assign(process.env,{NODE_ENV:'test',KAKA_ASR_TEST_LOOPBACK:'1',KAKA_AI_ENC_KEY:'asr-test-master-only',KAKA_ASR_ALLOWED_HOSTS:'speech.example.invalid'});
 const calls=[];let response={text:'合成语音转写结果'},status=200,delay=null;
 const server=http.createServer(async(req,res)=>{
  const chunks=[];for await(const c of req)chunks.push(c);
  calls.push({path:req.url,method:req.method,headers:req.headers,body:Buffer.concat(chunks)});
  if(delay)await delay;
  res.statusCode=status;res.setHeader('Content-Type','application/json');
  if(status===302)res.setHeader('Location','http://127.0.0.1:'+server.address().port+'/redirect-target');
  res.end(JSON.stringify(response));
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');const base='http://127.0.0.1:'+server.address().port+'/v1';
 insertRow(db,'ai_models',{name:'kaka-chat',provider:'kaka',base_url:'mock://kaka-demo',modality:'chat',enabled:1,input_price:1,output_price:2});
 const org=insertRow(db,'orgs',{name:'Synthetic ASR school',code:'A1',balance_points:1000}),org2=insertRow(db,'orgs',{name:'Other',code:'A2',balance_points:1000});
 let n=0;const addUser=(role,org_id)=>insertRow(db,'users',{name:'User'+ ++n,phone:'1398123'+String(n).padStart(4,'0'),role,org_id,password_hash:'synthetic',status:'active'});
 const admin=addUser('platform_admin',null),teacher=addUser('teacher',org),student=addUser('student',org),peer=addUser('student',org),foreign=addUser('student',org2);
 const cls=insertRow(db,'classes',{org_id:org,teacher_id:teacher,name:'Class'}),series=insertRow(db,'course_series',{source:'official',title:'Course'}),lesson=insertRow(db,'lessons',{series_id:series,title:'Lesson'});
 const meeting=insertRow(db,'meetings',{org_id:org,class_id:cls,lesson_id:lesson,opened_by:teacher,state:'live',cap_per_student:1});
 insertRow(db,'class_members',{class_id:cls,user_id:student});insertRow(db,'meeting_members',{meeting_id:meeting,user_id:student});
 grantSyntheticStudentConsents(db,null,['external_ai','media_upload']);
 const app=await buildApp({db,cloudDir:path.join(dir,'cloud')});
 const call=async(user,method,url,payload,expected=200,scope={})=>{
  const result=await app.inject({method,url,headers:{authorization:'Bearer '+signToken(row(db,'SELECT * FROM users WHERE id=?',[user]),scope)},...(payload===undefined?{}:{payload})});
  assert.equal(result.statusCode,expected,result.body);return result.json();
 };
 const cfg=async()=> (await call(admin,'GET',ADMIN)).data;
 const bind=async(extra={},expected=200)=>call(admin,'PUT',ADMIN,{revision:(await cfg()).revision,enabled:true,provider_label:LABEL,base_url:base,upstream_model:MODEL,api_key:KEY,price_per_minute:120,confirm_asr_compatible:true,...extra},expected);
 const runtime=async()=> (await call(peer,'GET','/api/org/ai/runtime-config')).data;
 const payload=async(extra={})=>{const m=(await runtime()).asr_model;return {confirmed:true,audio_data_uri:uri(wav()),request_id:randomUUID(),expected_provider:m.provider,expected_upstream_model:m.upstream_model,expected_binding_version:m.binding_version,...extra};};
 t.after(async()=>{await app.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));db.close();fs.rmSync(dir,{recursive:true,force:true});for(const [k,v] of Object.entries(previous)){if(v===undefined)delete process.env[k];else process.env[k]=v;}});
 const approved=(uid,body,scope)=>approveSyntheticMedia(call,uid,row(db,"SELECT id FROM users WHERE org_id=? AND role='org_admin'",[org]).id,'asr_input',body,scope);
 return {db,org,org2,admin,teacher,student,peer,foreign,meeting,cls,calls,base,call,cfg,bind,runtime,payload,approved,setResponse:(v,s=200)=>{response=v;status=s;},delay:v=>{delay=v;}};
}
test('独立 ASR 默认停用；显式配置不改变旧六槽/默认模型，密钥只返回掩码及绑定版本',async t=>{
 const f=await fixture(t);const before=runtimeConfigForClient(f.db),providers=rows(f.db,'SELECT * FROM ai_providers'),models=rows(f.db,'SELECT * FROM ai_models');
 const init=await f.cfg();assert.equal(init.enabled,false);assert.equal(init.ready,false);assert.equal(init.upstream_model,'');assert.equal(init.key_configured,false);assert.equal((await f.runtime()).asr_model,null);
 await f.call(f.peer,'GET',ADMIN,undefined,403);
 await f.bind({confirm_asr_compatible:false},400);await f.bind({price_per_minute:0},400);
 await f.bind({api_key:12345678},400);await f.bind({upstream_model:123},400);
 await f.bind();const cfg=await f.cfg(),m=(await f.runtime()).asr_model;
 assert.equal(cfg.ready,true);assert.equal(m.id,'kaka-asr');assert.equal(m.price_per_minute,120);assert.equal(m.provider_host,new URL(f.base).host);
 assert.equal(m.meeting_transcribe_path,API+'/meetings/{meetingId}');assert.match(m.binding_version,/^[a-f0-9]{64}$/);
 assert.ok(!JSON.stringify(cfg).includes(KEY)&&!JSON.stringify(m).includes(KEY)&&!JSON.stringify(m).includes(f.base));
 assert.deepEqual(rows(f.db,'SELECT * FROM ai_models'),models);assert.deepEqual(rows(f.db,'SELECT * FROM ai_providers'),providers);
 assert.equal((await f.runtime()).mode,before.mode);assert.equal((await f.runtime()).default_model,before.default_model);
 assert.equal(f.calls.length,0);
 await f.call(f.admin,'PUT',ADMIN,{revision:init.revision,enabled:false},409);
 await f.call(f.admin,'POST','/api/admin/ai-models',{name:'kaka-asr',modality:'chat'},400);
 await f.call(f.admin,'PUT',ADMIN,{revision:cfg.revision,enabled:false});
 assert.equal((await f.runtime()).asr_model,null);
});
test('real multipart protocol, duration pricing, isolated usage, no voice/transcript on disk, persistent dedupe',async t=>{
 const f=await fixture(t);await f.bind();
 const audio=wav(16001),req=await f.approved(f.peer,await f.payload({audio_data_uri:uri(audio)}));
 const result=(await f.call(f.peer,'POST',API,req)).data;
 assert.deepEqual([result.text,result.model,result.upstream_model,result.usage.duration_ms,result.usage.points,result.balance_points],['合成语音转写结果','kaka-asr',MODEL,16001/16,3,997]);
 assert.equal(result.request_id,req.request_id);assert.equal(f.calls.length,1);const sent=f.calls[0];
 assert.equal(sent.path,'/v1/audio/transcriptions');assert.equal(sent.method,'POST');assert.equal(sent.headers.authorization,'Bearer '+KEY);
 const boundary=sent.headers['content-type'].match(/^multipart\/form-data; boundary=(.+)$/)[1];
 assert.ok(sent.body.includes(Buffer.from('name="model"\r\n\r\n'+MODEL+'\r\n')));
 assert.ok(sent.body.includes(Buffer.from('name="file"; filename="audio.wav"\r\nContent-Type: audio/wav\r\n\r\n')));
 assert.ok(sent.body.includes(audio));assert.ok(sent.body.toString('ascii').endsWith('--'+boundary+'--\r\n'));
 assert.ok(!sent.body.includes(Buffer.from(req.request_id))&&!sent.body.includes(Buffer.from(req.expected_binding_version)));
 const usage=row(f.db,'SELECT * FROM usage_records');assert.deepEqual([usage.model,usage.modality,usage.points,usage.source],['kaka-asr','asr',3,'openai-compatible-asr']);
 const records=rows(f.db,'SELECT * FROM asr_requests');assert.equal(records.length,1);assert.equal(records[0].status,'succeeded');assert.notEqual(records[0].request_id,req.request_id);assert.match(records[0].request_id,/^[a-f0-9]{64}$/);
 for(const value of [records,usage,rows(f.db,'SELECT * FROM point_ledger'),rows(f.db,'SELECT * FROM permission_audit_logs')]){
  const data=JSON.stringify(value);assert.ok(!data.includes(req.audio_data_uri)&&!data.includes('合成语音转写结果')&&!data.includes(KEY));
 }
 const dup=await f.call(f.peer,'POST',API,req,409);assert.equal(dup.error.code,'asr_already_processed');
 assert.equal(f.calls.length,1);assert.equal(row(f.db,'SELECT balance_points FROM orgs WHERE id=?',[f.org]).balance_points,997);
 await f.call(f.peer,'POST','/api/org/ai/chat',{model:'kaka-asr',messages:[{role:'user',content:'test'}]},400);
 await f.call(f.peer,'POST','/api/org/ai/hermes/v1/chat/completions',{model:'kaka-asr',messages:[{role:'user',content:'test'}]},400);
});
test('WAV strict canonical RIFF mono 16kHz PCM16 1–60s; hidden metadata, mismatches, oversized, invalid base64/URL refused',async t=>{
 const f=await fixture(t);await f.bind();const req=await f.payload();
 const bads=[wav(15999),wav(960001),Buffer.concat([wav(),Buffer.from('tail')])];
 for(const [offset,value,writer] of [[4,0,'writeUInt32LE'],[16,18,'writeUInt32LE'],[20,3,'writeUInt16LE'],[22,2,'writeUInt16LE'],[24,44100,'writeUInt32LE'],[28,100,'writeUInt32LE'],[32,4,'writeUInt16LE'],[34,8,'writeUInt16LE'],[40,100,'writeUInt32LE']]){const b=wav();b[writer](value,offset);bads.push(b);}
 const hidden=wav();hidden.write('LIST',36);bads.push(hidden);
 for(const bad of bads)await f.call(f.peer,'POST',API,{...req,request_id:randomUUID(),audio_data_uri:uri(bad)},400);
 for(const patch of [{confirmed:false},{confirmed:'true'},{file_path:'/tmp/file'},{url:'http://127.0.0.1:1/'},{audio_data_uri:'https://example.invalid/audio.wav'},{audio_data_uri:'data:audio/mpeg;base64,AAAA'},{audio_data_uri:uri(wav()).replace('base64,','base64,\n')},{request_id:'x'},{model:'kaka-chat'}]){
  await f.call(f.peer,'POST',API,{...req,request_id:randomUUID(),...patch},400);
 }
 assert.equal(validateAsrAudio(uri(wav(960000))).sampleCount,960000);
 assert.equal(f.calls.length,0);assert.equal(row(f.db,'SELECT COUNT(*) n FROM usage_records').n,0);
});
test('地址白名单/私网拒绝，地址或模型变化要重新确认及重填密钥，绑定价格 pin 不可过期',async t=>{
 const f=await fixture(t);await f.bind();
 for(const host of ['http://api.openai.com/v1','https://evil.example/v1','https://127.0.0.1/v1','http://10.0.0.1/v1','https://169.254.169.254/v1','https://api.openai.com:8443/v1','https://u:p@api.openai.com/v1','https://api.openai.com/v1?x=1','https://api.openai.com/%2e%2e/v1','https://api.openai.com/v1/audio/transcriptions']){
  await f.bind({base_url:host},400);
 }
 for(const addr of ['127.0.0.1','10.0.0.1','169.254.1.1','172.16.2.3','192.168.0.1','100.64.0.1','::1','fe80::1','fc00::1','::ffff:127.0.0.1','2001:db8::1'])assert.equal(isPublicAddress(addr),false,addr);
 assert.equal(isPublicAddress('8.8.8.8'),true);
 const old=await f.payload(),c=await f.cfg();
 await f.call(f.admin,'PUT',ADMIN,{revision:c.revision,base_url:f.base+'/different',confirm_asr_compatible:true},400);
 await f.call(f.admin,'PUT',ADMIN,{revision:c.revision,upstream_model:'new-model'},400);
 await f.call(f.admin,'PUT',ADMIN,{revision:c.revision,price_per_minute:121});
 const stale=await f.call(f.peer,'POST',API,old,409);assert.equal(stale.error.code,'asr_model_changed');
 assert.equal(f.calls.length,0);
});
test('supplier redirect/failure/missing transcript never bills, dedupes failed requests, insufficient point budget prevents outgoing call',async t=>{
 const f=await fixture(t);await f.bind();
 for(const [response,status] of [[{error:'private marker'},500],[{text:'redirect'},302],[{no_text:'missing'},200],[{text:' '},200],[{text:'x'.repeat(20001)},200]]){
  f.setResponse(response,status);const request=await f.approved(f.peer,await f.payload());
  await f.call(f.peer,'POST',API,request,502);
  const dup=await f.call(f.peer,'POST',API,request,409);assert.equal(dup.error.code,'asr_request_finished');
 }
 assert.equal(f.calls.length,5);assert.equal(row(f.db,'SELECT COUNT(*) n FROM usage_records').n,0);
 assert.equal(row(f.db,'SELECT balance_points FROM orgs WHERE id=?',[f.org]).balance_points,1000);
 run(f.db,'UPDATE orgs SET balance_points=1 WHERE id=?',[f.org]);
 await f.call(f.peer,'POST',API,await f.approved(f.peer,await f.payload()),402);assert.equal(f.calls.length,5);
});
test('strict课堂必须真实签到/同租户/有效课时，成功 ASR 计一次 cap 且结束不回退',async t=>{
 const f=await fixture(t);await f.bind();const req=await f.payload(),url=API+'/meetings/'+f.meeting,scope={meeting_id:f.meeting,class_id:f.cls};
 await f.call(f.foreign,'POST',url,req,404);
 await f.call(f.peer,'POST',url,req,403);
 await f.call(f.student,'POST',url,{...req,meeting_id:f.meeting+1},403);
 const ok=(await f.call(f.student,'POST',url,await f.approved(f.student,req,scope),200,scope)).data;assert.equal(ok.meeting.id,f.meeting);
 assert.equal(row(f.db,'SELECT meeting_id FROM usage_records').meeting_id,f.meeting);
 await f.call(f.student,'POST',url,await f.payload(),429);
 run(f.db,"UPDATE meetings SET state='ended' WHERE id=?",[f.meeting]);
 await f.call(f.student,'POST',url,await f.payload(),409);
 await f.call(f.student,'POST',url,await f.payload(),401,scope);
 assert.equal(f.calls.length,1);
});
test('concurrent duplicate request reserves once and classroom cap/balance shared',async t=>{
 const f=await fixture(t);await f.bind();
 let release;f.delay(new Promise(r=>release=r));const req=await f.approved(f.peer,await f.payload());
 const first=f.call(f.peer,'POST',API,req);
 for(let i=0;i<100&&!f.calls.length;i++)await new Promise(r=>setTimeout(r,10));
 assert.equal(f.calls.length,1);
 const duplicate=await f.call(f.peer,'POST',API,req,409);assert.equal(duplicate.error.code,'asr_in_progress');
 release();await first;assert.equal(f.calls.length,1);
});

test('student ASR requires both independent permissions before claim, multipart network or points',async t=>{
 const f=await fixture(t);await f.bind();const req=await f.payload();
 const actor=row(f.db,"SELECT id FROM users WHERE role='org_admin' AND org_id=?",[f.org]).id;
 const P='/api/org/student-protection/'+f.peer+'/consent';
 await f.call(actor,'POST',P,{scope:'media_upload',granted:false,confirm:true});
 const e=await f.call(f.peer,'POST',API,req,403);assert.equal(e.error.code,'student_consent_required');
 assert.equal(f.calls.length,0);assert.equal(row(f.db,'SELECT COUNT(*) n FROM asr_requests').n,0);assert.equal(row(f.db,'SELECT COUNT(*) n FROM usage_records').n,0);assert.equal(row(f.db,'SELECT balance_points FROM orgs WHERE id=?',[f.org]).balance_points,1000);
 grantSyntheticStudentConsents(f.db,[f.peer],['media_upload']);
 await f.call(actor,'POST',P,{scope:'external_ai',granted:false,confirm:true});
 await f.call(f.peer,'POST',API,req,403);assert.equal(f.calls.length,0);
 grantSyntheticStudentConsents(f.db,[f.peer],['external_ai']);
 await f.call(f.peer,'POST',API,await f.approved(f.peer,req));assert.equal(f.calls.length,1);
});

test('student ASR with a protected transcript executes once, settles actual duration without storing transcript or retrying',async t=>{
 const f=await fixture(t);await f.bind();const req=await f.approved(f.peer,await f.payload()),text='synthetic.voice@example.invalid';
 f.setResponse({text});const rejected=await f.call(f.peer,'POST',API,req,422);assert.equal(rejected.error.code,'student_output_protected');assert.ok(!JSON.stringify(rejected).includes(text));
 const u=row(f.db,'SELECT * FROM usage_records');assert.equal(u.points,2);const record=row(f.db,'SELECT * FROM asr_requests');assert.equal(record.status,'succeeded');assert.equal(record.usage_id,u.id);const event=row(f.db,'SELECT * FROM student_content_events');assert.equal(event.modality,'asr');assert.equal(event.usage_id,u.id);
 assert.ok(!JSON.stringify({u,record,event}).includes(text));assert.equal((await f.call(f.peer,'POST',API,req,409)).error.code,'asr_already_processed');assert.equal(f.calls.length,1);
});
