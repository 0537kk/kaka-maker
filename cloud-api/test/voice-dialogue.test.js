import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildApp} from '../src/app.js';
import {signToken} from '../src/auth.js';
import {insertRow,openDb,row,rows,run} from '../src/db.js';
import {grantSyntheticStudentConsents} from './support/student-consent-fixtures.js';

const api='/api/org/ai/voice-dialogue',model='kaka-realtime',provider='custom-audio',upstream='test/audio-model';
const key='synthetic-secret-voice-test',text='模拟服务的语音回复';
function wav(samples=16000,hz=16000){
  const buf=Buffer.alloc(44+samples*2);
  buf.write('RIFF');buf.writeUInt32LE(buf.length-8,4);buf.write('WAVEfmt ',8);buf.writeUInt32LE(16,16);
  buf.writeUInt16LE(1,20);buf.writeUInt16LE(1,22);buf.writeUInt32LE(hz,24);buf.writeUInt32LE(hz*2,28);
  buf.writeUInt16LE(2,32);buf.writeUInt16LE(16,34);buf.write('data',36);buf.writeUInt32LE(samples*2,40);
  for(let i=0;i<samples;i++)buf.writeInt16LE((i%128)-64,44+i*2);
  return buf;
}
const uri=b=>'data:audio/wav;base64,'+b.toString('base64');
const audio=wav(24000,24000);
const response=(data=audio.toString('base64'),transcript=text)=>({
  debug:key,usage:{total_tokens:100000},choices:[{finish_reason:'stop',message:{role:'assistant',audio:{id:'private',data,transcript}}}]
});
async function fixture(t){
  const previous={NODE_ENV:process.env.NODE_ENV,KAKA_AI_ENC_KEY:process.env.KAKA_AI_ENC_KEY};
  Object.assign(process.env,{NODE_ENV:'test',KAKA_AI_ENC_KEY:'synthetic-voice-test-master'});
  const dir=mkdtempSync(join(tmpdir(),'voice-test-')),db=openDb(join(dir,'test.sqlite'));
  const calls=[],fake={status:200,body:response()};
  const server=http.createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    calls.push({path:req.url,auth:req.headers.authorization,body:JSON.parse(Buffer.concat(chunks))});
    fake.received?.();
    if(fake.wait)await fake.wait;
    if(fake.status===302)res.setHeader('Location','/do-not-follow');
    res.writeHead(fake.status,{'Content-Type':'application/json'});
    res.end(JSON.stringify(fake.body));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port+'/v1';
  const org=insertRow(db,'orgs',{name:'Synthetic',code:'V1',balance_points:100});
  const other=insertRow(db,'orgs',{name:'Other',code:'V2',balance_points:100});
  const tokens=new Map();
  function user(role,org_id=org){
    const id=insertRow(db,'users',{name:'User',phone:'1398432000'+tokens.size,role,org_id,status:'active',password_hash:'synthetic'});
    tokens.set(id,signToken(row(db,'SELECT * FROM users WHERE id=?',[id])));
    return id;
  }
  const admin=user('platform_admin',null),teacher=user('teacher'),peer=user('org_admin'),student=user('student'),foreign=user('teacher',other);
  const class_id=insertRow(db,'classes',{name:'Demo',org_id:org,teacher_id:teacher});
  const meeting=insertRow(db,'meetings',{org_id:org,class_id,opened_by:teacher,state:'live'});
  insertRow(db,'meeting_members',{meeting_id:meeting,user_id:teacher});
  grantSyntheticStudentConsents(db,[student],['external_ai','media_upload']);
  const app=await buildApp({db,cloudDir:join(dir,'cloud')});
  t.after(async()=>{
    await app.close();server.closeAllConnections();await new Promise(r=>server.close(r));
    db.close();rmSync(dir,{recursive:true,force:true});
    for(const [name,v] of Object.entries(previous))if(v===undefined)delete process.env[name];else process.env[name]=v;
  });
  async function call(actor,method,url,payload,status=200){
    const headers=actor?{authorization:'Bearer '+tokens.get(actor)}:{};
    const result=await app.inject({method,url,payload,headers});
    assert.equal(result.statusCode,status,result.body.slice(0,256));
    assert.ok(!result.body.includes(key));
    if(url===api&&status===200)assert.match(result.headers['cache-control'],/no-store/);
    return result.json();
  }
  const config=async(actor=teacher)=>(await call(actor,'GET','/api/org/ai/runtime-config')).data.voice_dialogue_model;
  assert.equal(await config(),null);
  await call(admin,'PUT','/api/admin/ai-connections/'+provider,{enabled:true,label:'Test Voice',protocol:'openai',api_key:key,base_url:base});
  const path='/api/admin/ai-capabilities/'+model;
  await call(admin,'PUT',path+'/price',{price_per_call:120});
  await call(admin,'PUT',path,{provider,upstream_model:upstream,enabled:true,options:{voice:'alloy'}});
  const binding=await config();
  assert.equal(binding?.provider,provider);
  const request=(extra={})=>({request_id:randomUUID(),confirmed:true,expected_provider:provider,expected_upstream_model:upstream,
    expected_binding_version:binding.binding_version,audio_data_uri:uri(wav()),...extra});
  const send=(body,status,who=teacher)=>call(who,'POST',api,body,status);
  return {db,org,teacher,student,peer,foreign,admin,meeting,base,calls,fake,config,binding,request,send,call};
}

test('native audio turns replay bounded context, charge current input once, and persist only billing metadata',async t=>{
  const f=await fixture(t),{db,binding}=f;
  assert.equal(binding.id,model);assert.equal(binding.dialogue_path,api);assert.equal(binding.provider_host,new URL(f.base).host);
  assert.equal(binding.voice,'alloy');assert.equal(binding.price_per_minute,120);assert.match(binding.binding_version,/^[a-f0-9]{64}$/);
  assert.ok(!JSON.stringify(binding).includes(f.base));
  const first=f.request({audio_data_uri:uri(wav(16001)),expected_turn:0}),one=(await f.send(first)).data;
  assert.match(one.session_id,/^[a-f0-9]{48}$/);
  assert.deepEqual([one.turn,one.request_id,one.model,one.provider,one.upstream_model,one.transcript,one.audio_data_uri],
    [1,first.request_id,model,provider,upstream,text,uri(audio)]);
  assert.deepEqual(one.usage,{points:3,duration_ms:16001/16,price_per_minute:120});
  assert.equal(one.balance_points,97);
  assert.equal(one.meeting,null);
  const second=f.request({session_id:one.session_id,expected_turn:1}),two=(await f.send(second)).data;
  assert.deepEqual([two.session_id,two.turn,two.usage.points,two.balance_points],[one.session_id,2,2,95]);
  await f.send(second,409);
  assert.equal((await f.send({...second,request_id:randomUUID()},409)).error.code,'voice_session_expired');
  for(const actor of [f.peer,f.foreign])await f.send(f.request({session_id:one.session_id}),409,actor);
  assert.equal(f.calls.length,2);
  const sent=f.calls[1];
  assert.equal(sent.path,'/v1/chat/completions');assert.equal(sent.auth,'Bearer '+key);
  assert.deepEqual(sent.body.modalities,['text','audio']);assert.deepEqual(sent.body.audio,{format:'wav',voice:'alloy'});
  assert.equal(sent.body.model,upstream);assert.equal(sent.body.store,false);assert.equal(sent.body.stream,false);
  assert.deepEqual(sent.body.messages.map(m=>m.role),['system','user','assistant','user']);
  assert.match(sent.body.messages[0].content,/你叫咔咔，/);
  assert.deepEqual(sent.body.messages[1].content,[{type:'input_audio',input_audio:{format:'wav',data:wav(16001).toString('base64')}}]);
  assert.deepEqual(sent.body.messages[2],{role:'assistant',content:text});
  assert.equal(sent.body.messages[3].content[0].input_audio.data,wav().toString('base64'));
  assert.ok(!JSON.stringify(sent.body).includes(one.session_id));
  const usage=rows(db,'SELECT * FROM usage_records'),ledger=rows(db,'SELECT * FROM point_ledger');
  assert.deepEqual(usage.map(r=>[r.model,r.modality,r.points]),[[model,'realtime',3],[model,'realtime',2]]);
  assert.equal(JSON.parse(usage[0].detail).sample_count,16001);
  assert.deepEqual(ledger.map(r=>[r.ref_id,r.points]),[[usage[0].id,-3],[usage[1].id,-2]]);
  const receipts=rows(db,'SELECT * FROM voice_dialogue_requests');
  assert.equal(receipts.length,2);assert.deepEqual(receipts.map(r=>[r.sample_count,r.points]),[[16001,3],[16000,2]]);assert.ok(receipts.every(r=>r.status==='succeeded'));
  assert.equal(row(db,'SELECT COUNT(*) n FROM asr_requests').n,0);
  const saved=JSON.stringify({usage,ledger,receipts,logs:rows(db,'SELECT * FROM permission_audit_logs')});
  for(const value of [key,first.request_id,one.session_id,first.audio_data_uri,one.audio_data_uri,text])assert.ok(!saved.includes(value));
});

test('live speech denies students even with consent, binds actor, tenant and classroom and enforces package and rate limits',async t=>{
  const f=await fixture(t),{db}=f;
  assert.equal(await f.config(f.student),null);
  await f.send(f.request(),401,null);
  await f.send(f.request(),403,f.admin);
  const denied=await f.send(f.request(),403,f.student);assert.equal(denied.error.code,'student_media_review_unsupported');
  await f.send(f.request({meeting_id:f.meeting}),404,f.foreign);
  const {session_id,meeting}=(await f.send(f.request({meeting_id:f.meeting}))).data;
  assert.equal(meeting.id,f.meeting);
  assert.equal(row(db,'SELECT meeting_id FROM usage_records').meeting_id,f.meeting);
  for(const actor of [f.teacher,f.foreign,f.peer])await f.send(f.request({session_id}),409,actor);
  const pkg=insertRow(db,'billing_packages',{name:'Limited',org_id:f.org,allowed_models:'[]'});
  run(db,"UPDATE users SET package_id=?,package_expire_at='2099-01-01' WHERE id=?",[pkg,f.teacher]);
  assert.equal(await f.config(),null);
  assert.equal((await f.send(f.request(),403)).error.code,'package_model_not_allowed');
  run(db,'UPDATE billing_packages SET allowed_models=? WHERE id=?',[JSON.stringify([model]),pkg]);
  assert.equal((await f.config()).id,model);
  run(db,"UPDATE meetings SET state='ended' WHERE id=?",[f.meeting]);
  assert.equal((await f.send(f.request({meeting_id:f.meeting,session_id}),409)).error.code,'meeting_ended');
  insertRow(db,'rate_limits',{org_id:f.org,scope:'ai_request',max_per_minute:1,enabled:1});
  assert.equal((await f.send(f.request(),429)).error.code,'org_rate_limited');
  assert.equal(f.calls.length,1);
});

test('unconfirmed, forged, stale, unsafe or unpayable requests never reach the provider',async t=>{
  const f=await fixture(t);
  for(const patch of [{confirmed:false},{confirmed:'true'},{request_id:'x'},{session_id:''},{expected_turn:'0'},{audio_data_uri:uri(wav(15999))},
    {audio_data_uri:uri(wav(960001))},{audio_data_uri:'https://example.invalid/audio'},{meeting_id:'1'},{messages:[]},{voice:'x'},{points:0}])
    await f.send(f.request(patch),400);
  await f.send(f.request({session_id:'f'.repeat(48)}),409);
  await f.send(f.request({expected_provider:'custom-elsewhere'}),409);
  run(f.db,'UPDATE orgs SET balance_points=1 WHERE id=?',[f.org]);
  await f.send(f.request(),402);
  run(f.db,'UPDATE ai_models SET price_per_call=121 WHERE name=?',[model]);
  assert.equal((await f.send(f.request(),409)).error.code,'voice_model_changed');
  run(f.db,"UPDATE ai_providers SET base_url='http://10.0.0.1/v1' WHERE provider=?",[provider]);
  assert.equal(await f.config(),null);
  await f.send(f.request(),503);
  assert.equal(f.calls.length,0);
  assert.equal(row(f.db,'SELECT COUNT(*) n FROM voice_dialogue_requests').n,0);
});

test('reject private DNS answers and recheck the exact voice and key binding before sending',async t=>{
  const f=await fixture(t);
  const host='voice-test.example.invalid';
  const previous=process.env.KAKA_AI_ALLOWED_HOSTS;
  process.env.KAKA_AI_ALLOWED_HOSTS=host;
  t.after(()=>{
    if(previous===undefined)delete process.env.KAKA_AI_ALLOWED_HOSTS;
    else process.env.KAKA_AI_ALLOWED_HOSTS=previous;
  });
  run(f.db,'UPDATE ai_providers SET base_url=? WHERE provider=?',['https://'+host+'/v1',provider]);
  const binding=await f.config();
  const attempt=status=>f.send(f.request({expected_binding_version:binding.binding_version}),status);
  const outbound=t.mock.method(https,'request',()=>{throw Error('network disabled');});
  const lookup=t.mock.method(dns,'lookup',async()=>[{address:'8.8.8.8',family:4},{address:'10.1.2.3',family:4}]);
  assert.equal((await attempt(502)).error.code,'upstream_unreachable');
  lookup.mock.mockImplementation(async()=>{
    run(f.db,'UPDATE ai_models SET options_json=? WHERE name=?',[JSON.stringify({voice:'coral'}),model]);
    return [{address:'8.8.8.8',family:4}];
  });
  assert.equal((await attempt(409)).error.code,'voice_model_changed');
  assert.equal(lookup.mock.callCount(),2);
  assert.equal(outbound.mock.callCount(),0);
  assert.equal(row(f.db,'SELECT COUNT(*) n FROM usage_records').n,0);
});

test('no redirects, upstream errors or malformed replies reach the caller or ledger, WAV metadata is removed',async t=>{
  const f=await fixture(t);
  const badRate=wav(96000,96000),stereo=wav();
  stereo.writeUInt16LE(2,22);
  const toolCall=response();toolCall.choices[0].message.tool_calls=[{id:'unsafe'}];
  const truncated=response();truncated.choices[0].finish_reason='length';
  const cases=[
    [302,{error:key}],[401,{error:key}],[429,{error:key}],[200,{choices:[]}],[200,toolCall],[200,truncated],
    [200,response('https://example.invalid/untrusted')],[200,response('abcd')],[200,response(undefined,key)],
    [200,response(undefined,'')],[200,response(undefined,'x'.repeat(4001))],[200,response(undefined,'unsafe\u0000control')],
    [200,response(stereo.toString('base64'))],[200,response(badRate.toString('base64'))],
    [200,response('A'.repeat(9*1024*1024))]
  ];
  for(const [status,body] of cases){
    Object.assign(f.fake,{status,body});
    const req=f.request();
    const failed=await f.send(req,status===429?429:502);
    assert.ok(!JSON.stringify(failed).includes(text));
    await f.send(req,409);
  }
  assert.equal(f.calls.length,cases.length);
  assert.equal(row(f.db,'SELECT COUNT(*) n FROM usage_records').n,0);
  assert.equal(row(f.db,'SELECT COUNT(*) n FROM point_ledger').n,0);
  assert.equal(row(f.db,"SELECT COUNT(*) n FROM voice_dialogue_requests WHERE status='failed'").n,cases.length);
  const metadata=Buffer.from('LIST\x06\x00\x00\x00hidden','latin1');
  const withMetadata=Buffer.concat([audio.subarray(0,36),metadata,audio.subarray(36)]);
  withMetadata.writeUInt32LE(withMetadata.length-8,4);
  f.fake.body=response(withMetadata.toString('base64'));
  assert.equal((await f.send(f.request())).data.audio_data_uri,uri(audio));
});

test('concurrent retries and parallel turns are rejected, revocation during processing withholds settlement',async t=>{
  const f=await fixture(t);
  const {session_id}=(await f.send(f.request())).data;
  run(f.db,'UPDATE orgs SET balance_points=2 WHERE id=?',[f.org]);
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  f.fake.received=started.resolve;f.fake.wait=release.promise;
  const req=f.request({session_id});
  const inFlight=f.send(req,401);
  try{
    await Promise.race([started.promise,inFlight]);
    assert.equal((await f.send(req,409)).error.code,'voice_request_exists');
    assert.equal((await f.send(f.request({session_id}),409)).error.code,'voice_session_busy');
    assert.equal((await f.send(f.request(),402,f.peer)).error.code,'insufficient_points');
    run(f.db,'UPDATE users SET token_version=token_version+1 WHERE id=?',[f.teacher]);
  }finally{release.resolve();}
  assert.equal((await inFlight).error.code,'session_revoked');
  assert.equal(f.calls.length,2);
  assert.equal(row(f.db,'SELECT COUNT(*) n FROM usage_records').n,1);
  assert.equal(row(f.db,'SELECT balance_points FROM orgs WHERE id=?',[f.org]).balance_points,2);
  assert.equal((await f.send(f.request(),200,f.peer)).data.balance_points,0);
});

test('at most four prior turns, twenty turns per conversation, ten minutes idle, no implicit reset',async t=>{
  const f=await fixture(t);
  const {session_id}=(await f.send(f.request())).data;
  for(let turn=2;turn<=20;turn++){
    const result=(await f.send(f.request({session_id}))).data;
    assert.equal(result.turn,turn);
    const messages=f.calls.at(-1).body.messages;
    assert.equal(messages.filter(m=>m.role==='user').length,Math.min(5,turn));
  }
  assert.equal((await f.send(f.request({session_id}),409)).error.code,'voice_session_limit');
  const next=(await f.send(f.request())).data;
  assert.notEqual(next.session_id,session_id);
  const later=Date.now()+610000;
  t.mock.method(Date,'now',()=>later);
  assert.equal((await f.send(f.request({session_id:next.session_id}),409)).error.code,'voice_session_expired');
  assert.equal(f.calls.length,21);
});
