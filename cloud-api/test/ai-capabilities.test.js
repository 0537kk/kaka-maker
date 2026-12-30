import test from 'node:test';
import assert from 'node:assert/strict';
import {openDb,insertRow,row,run,rows} from '../src/db.js';
import {buildApp} from '../src/app.js';
import {signToken} from '../src/auth.js';
import {runtimeConfigForClient} from '../src/ai-provider.js';
import {packageModelOptions} from '../src/package-rules.js';

process.env.NODE_ENV='test';
process.env.KAKA_AI_ENC_KEY='ephemeral-test-data-only';
const secret='synthetic-fixture-secret';
async function fixture(t){
  const db=openDb(':memory:');
  const org=insertRow(db,'orgs',{name:'Test',code:'caps',balance_points:500,status:'active'});
  const users=['platform_admin','teacher','student'].map((role,i)=>{
    const id=insertRow(db,'users',{role,org_id:i?org:null,status:'active',name:role,phone:'1390090010'+i,password_hash:'synthetic'});
    return signToken(row(db,'SELECT * FROM users WHERE id=?',[id]));
  });
  const app=await buildApp({db});
  const calls=[],original=globalThis.fetch;
  globalThis.fetch=async(url,opts)=>{
    calls.push({url,body:opts.body?JSON.parse(opts.body):null});
    return Response.json({data:[{url:'https://fixture.invalid/audio.wav'}]});
  };
  t.after(async()=>{globalThis.fetch=original;await app.close();db.close();});
  const call=async(path,payload,status=200,user=0,method=payload?'PUT':'GET')=>{
    const res=await app.inject({url:'/api/'+(path.startsWith('org/')?'':'admin/')+path,method,headers:{authorization:'Bearer '+users[user]},payload});
    assert.equal(res.statusCode,status,res.body);
    assert.ok(!res.body.includes(secret));
    return res.json().data;
  };
  const read=name=>row(db,'SELECT * FROM ai_models WHERE name=?',['kaka-'+name]);
  return {db,org,read,call,calls};
}
const ark={base_url:'https://ark.cn-beijing.volces.com/api/v3',label:'豆包',protocol:'ark',enabled:true,api_key:secret,confirm_shared_provider_change:true};
const podcast={provider:'doubao',upstream_model:'program-v1',enabled:true,options:{speakers:2,duration:3}};
test('seven slots, separate prices, no auto-fill, no directory calls and no stale ASR writes',async t=>{
  const {call,read,db,calls}=await fixture(t);
  const expected=['chat','image','video','podcast','voice','asr','realtime'].map(x=>'kaka-'+x);
  assert.deepEqual((await call('ai-acceptance')).models.map(x=>x.slot),expected);
  for(const id of expected)assert.ok(packageModelOptions(db).some(m=>m.id===id));
  for(const model of ['kaka-podcast','kaka-realtime']){
    await call('org/ai/chat',{model,messages:[{role:'user',content:'hello'}]},400,1,'POST');
  }
  await call('ai-connections/doubao',ark,403,1);
  await call('ai-capabilities/kaka-voice/price',{price_per_call:1},403,2);
  await call('ai-connections/doubao',ark);
  await call('ai-capabilities/kaka-podcast',podcast,400);
  await call('ai-capabilities/kaka-podcast/price',{price_per_call:10});
  await call('ai-capabilities/kaka-podcast',podcast);
  const before=read('podcast'),voice=read('voice');
  assert.equal(before.enabled,1);assert.equal(voice.enabled,0);
  await call('ai-capabilities/kaka-podcast/price',{price_per_call:12});
  assert.deepEqual({...read('podcast')},{...before,price_per_call:12});
  for(const extra of [{enabled:true},{provider:'deepseek'},{price_per_call:0},{price_per_call:1.2}])
    await call('ai-capabilities/kaka-podcast/price',{price_per_call:19,...extra},400);
  await call('ai-capabilities/kaka-podcast',{...podcast,options:{speakers:3}},400);
  await call('ai-capabilities/kaka-podcast',{...podcast,auto_fill:true},400);
  await call('ai-capabilities/kaka-code',{enabled:true},400);
  assert.deepEqual(read('voice'),voice);
  const a=await call('asr-config');
  const price={revision:a.revision,price_per_minute:24};
  assert.equal((await call('ai-capabilities/kaka-asr/price',price)).price_per_minute,24);
  await call('ai-capabilities/kaka-asr/price',price,409);
  assert.equal(row(db,'SELECT COUNT(*) n FROM usage_records').n,0);
  assert.equal(calls.length,0);
});
test('independent podcast/voice requests, accounting, explicit shared connection change',async t=>{
  const {call,read,db,calls}=await fixture(t);
  await call('ai-connections/doubao',ark);
  await call('ai-capabilities/kaka-podcast/price',{price_per_call:7});
  await call('ai-capabilities/kaka-podcast',podcast);
  await call('ai-capabilities/kaka-voice',{...podcast,upstream_model:'speech-v2',options:{speed:1.5,voice:'Li'}});
  const audio=(model)=>call('org/ai/audio-generate',{model,prompt:'星空'},200,1,'POST');
  const show=await audio('kaka-podcast'),speech=await audio('kaka-voice');
  assert.equal(show.points,7);assert.equal(speech.points,4);
  assert.equal(calls[0].body.model,'program-v1');assert.match(calls[0].body.content[0].text,/双人对谈/);
  assert.equal(calls[1].body.model,'speech-v2');assert.match(calls[1].body.content[0].text,/1.5/);
  assert.deepEqual(rows(db,'SELECT modality FROM usage_records ORDER BY id').map(r=>r.modality),['podcast','audio']);
  const change={...ark,api_key:'synthetic-key-replacement',confirm_shared_provider_change:false};
  await call('ai-connections/doubao',change,409);
  const before=read('podcast');
  await call('ai-connections/doubao',{...change,confirm_shared_provider_change:true});
  assert.deepEqual(read('podcast'),before);
  await call('ai-connections/doubao',{...ark,api_key:undefined,clear_key:true,enabled:false});
  assert.equal(read('podcast').enabled,0);assert.equal(read('voice').enabled,0);
  assert.equal(read('podcast').price_per_call,7);
  assert.equal(calls.length,2);
});
test('approved compatible connection, optional image input bound to chat, never sends a stored key to a changed host',async t=>{
  const {call,db,calls}=await fixture(t);
  const url='ai-connections/custom-fixture';
  const profile={base_url:'https://api.openai.com/v1',label:'Fixture',protocol:'openai',api_key:secret,enabled:true};
  await call(url,{...profile,base_url:'https://unapproved.invalid/v1'},400);
  await call(url,profile);
  await call(url,{...profile,api_key:undefined,base_url:'https://api.openai.com/v2'},400);
  const binding={provider:'custom-fixture',upstream_model:'fixture-multimodal',options:{vision:true},enabled:true};
  await call('ai-capabilities/kaka-chat',binding);
  const cfg=runtimeConfigForClient(db);
  assert.equal(cfg.vision_model.id,'kaka-chat');
  assert.equal(cfg.provider,'custom-fixture');
  assert.equal(cfg.default_model,'kaka-chat');
  await call('ai-capabilities/kaka-chat/price',{input_price:0.7,output_price:2});
  assert.notEqual(runtimeConfigForClient(db).vision_model.binding_version,cfg.vision_model.binding_version);
  await call('ai-capabilities/kaka-chat',{...binding,options:{vision:false}});
  assert.equal(runtimeConfigForClient(db).vision_model,null);
  assert.equal(calls.length,0);
  assert.ok(!JSON.stringify(rows(db,'SELECT * FROM permission_audit_logs')).includes(secret));
});
test('fixed slots ignore legacy pagination, first connection cannot enable a model, changed options invalidate student review',async t=>{
  const {db,call,read}=await fixture(t);
  for(let i=0;i<125;i++)insertRow(db,'ai_models',{name:'historical-'+i,modality:'chat',enabled:0});
  assert.equal((await call('ai-capabilities')).length,6);
  await call('ai-capabilities',undefined,403,1);
  run(db,"UPDATE ai_models SET enabled=1, upstream_model='seed' WHERE name='kaka-voice'");
  await call('ai-connections/doubao',ark);
  assert.equal(read('voice').enabled,0);
  const voice={provider:'doubao',upstream_model:'fixture-speech',enabled:true,options:{speed:1}};
  await call('ai-capabilities/kaka-voice',voice);
  run(db,"INSERT INTO student_media_policies(kind,enabled,binding_version,updated_by,updated_ms) VALUES('audio',1,'prior',1,1)");
  const policy=()=>row(db,"SELECT * FROM student_media_policies WHERE kind='audio'");
  await call('ai-capabilities/kaka-voice',voice);
  assert.equal(policy().enabled,1);
  await call('ai-capabilities/kaka-voice',{...voice,options:{speed:1.4}});
  assert.equal(policy().enabled,0);
  assert.equal(policy().binding_version,null);
});
test('upgrading a v32 database preserves historical prices, disabled rows, old usage and grants across restarts',async t=>{
  const fs=await import('node:fs'),os=await import('node:os'),path=await import('node:path');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-capability-upgrade-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'fixture.sqlite');
  let db=openDb(file);
  db.exec(`DROP TRIGGER student_media_options_policy_retire;
    DROP TABLE voice_dialogue_requests;
    ALTER TABLE ai_models DROP COLUMN options_json;
    ALTER TABLE ai_providers DROP COLUMN label;
    ALTER TABLE ai_providers DROP COLUMN protocol;
    PRAGMA user_version=32;`);
  const id=insertRow(db,'ai_models',{name:'kaka-chat',modality:'chat',provider:'deepseek',enabled:0,upstream_model:'legacy-chat',input_price:0.8,output_price:6});
  insertRow(db,'ai_models',{name:'kaka-code',modality:'code',provider:'deepseek',enabled:0,upstream_model:'old-compiler',input_price:8});
  insertRow(db,'usage_records',{model:'kaka-code',modality:'code',org_id:4,points:5});
  insertRow(db,'billing_packages',{name:'Legacy',allowed_models:'["kaka-code"]'});
  db.close();
  for(let i=0;i<2;i++){
    db=openDb(file);
    const app=await buildApp({db});
    try{
      const chat=row(db,'SELECT * FROM ai_models WHERE id=?',[id]);
      assert.deepEqual([chat.enabled,chat.upstream_model,chat.input_price,chat.output_price,chat.options_json],[0,'legacy-chat',0.8,6,'{}']);
      assert.equal(row(db,"SELECT input_price FROM ai_models WHERE name='kaka-code'").input_price,8);
      assert.equal(row(db,"SELECT points FROM usage_records WHERE model='kaka-code'").points,5);
      assert.equal(row(db,"SELECT allowed_models FROM billing_packages WHERE name='Legacy'").allowed_models,'["kaka-code"]');
      assert.equal(row(db,"SELECT COUNT(*) n FROM ai_models WHERE name IN ('kaka-podcast','kaka-realtime') AND enabled=0").n,2);
      assert.equal(row(db,"SELECT COUNT(*) n FROM voice_dialogue_requests").n,0);
    }finally{await app.close();db.close();}
  }
});
