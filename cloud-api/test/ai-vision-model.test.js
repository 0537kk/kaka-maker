import {approveSyntheticMedia} from './support/media-review-fixtures.js';
import {grantSyntheticStudentConsents} from './support/student-consent-fixtures.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {openDb,insertRow,row,rows,run} from '../src/db.js';
import {buildApp} from '../src/app.js';
import {signToken} from '../src/auth.js';
import {runtimeConfigForClient,publicProviderConfig} from '../src/ai-provider.js';
import {normalizeCatalog} from '../src/ai-provider-catalog.js';
const URL='/api/org/ai/vision-analyze';
const KEY='vision-synthetic-key-only', BASE='http://127.0.0.1:41871/mock';
const V='opaque-image-input-text-output';
const catalog=[
 {id:V,input_modalities:['text','image'],output_modalities:['text']},
 {id:'vision-in-name-only'}, {id:'text-only',input_modalities:['text'],output_modalities:['text']},
 {id:'image-generator',input_modalities:['text','image'],output_modalities:['image']},
 {id:'mixed-output',input_modalities:['image'],output_modalities:['text','audio']},
 {id:'alias',input_modalities:['image_url','text'],output_modalities:['string']},
];
function crc(buf){let c=0xffffffff;for(const b of buf){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return (c^0xffffffff)>>>0;}
function chunk(type,data){const t=Buffer.from(type),n=Buffer.alloc(4),sum=Buffer.alloc(4);n.writeUInt32BE(data.length);sum.writeUInt32BE(crc(Buffer.concat([t,data])));return Buffer.concat([n,t,data,sum]);}
function png(w=1,h=1){
 const head=Buffer.alloc(13);head.writeUInt32BE(w);head.writeUInt32BE(h,4);head[8]=8;head[9]=6;
 const pixels=zlib.deflateSync(Buffer.alloc(w<=2048&&h<=2048?(w*4+1)*h:5));
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',head),chunk('IDAT',pixels),chunk('IEND',Buffer.alloc(0))]);
}
const uri=b=>'data:image/png;base64,'+b.toString('base64');
async function fixture(t,{factory=false}={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'vision-test-')),db=openDb(path.join(dir,'test.sqlite'));
 const previous=process.env.KAKA_AI_ENC_KEY;process.env.KAKA_AI_ENC_KEY='vision-test-master-only';
 if(factory)insertRow(db,'ai_models',{name:'kaka-vision',provider:'kaka',base_url:'mock://kaka-demo',modality:'vision',enabled:1,input_price:2,output_price:3});
 insertRow(db,'ai_models',{name:'kaka-chat',provider:'kaka',base_url:'mock://kaka-demo',modality:'chat',enabled:1,input_price:1,output_price:2});
 const org=insertRow(db,'orgs',{name:'Synthetic school',code:'V1',balance_points:1000}),otherOrg=insertRow(db,'orgs',{name:'Other',code:'V2',balance_points:1000});
 let n=0;const u=(role,org_id)=>insertRow(db,'users',{name:'S'+ ++n,phone:'1399111'+String(n).padStart(4,'0'),role,org_id,password_hash:'test',status:'active'});
 const admin=u('platform_admin',null),teacher=u('teacher',org),student=u('student',org),peer=u('student',org),foreign=u('student',otherOrg);
 const cls=insertRow(db,'classes',{org_id:org,teacher_id:teacher,name:'Class'}),series=insertRow(db,'course_series',{source:'official',title:'Course'}),lesson=insertRow(db,'lessons',{series_id:series,title:'Lesson'});
 const meeting=insertRow(db,'meetings',{org_id:org,class_id:cls,lesson_id:lesson,opened_by:teacher,state:'live',cap_per_student:1});
 insertRow(db,'class_members',{class_id:cls,user_id:student});insertRow(db,'meeting_members',{meeting_id:meeting,user_id:student});
 grantSyntheticStudentConsents(db,null,['external_ai','media_upload']);
 const app=await buildApp({db,cloudDir:path.join(dir,'cloud')});
 const requests=[],old=globalThis.fetch;
 globalThis.fetch=async(url,opts)=>{
   assert.equal(String(url),BASE+'/chat/completions');assert.equal(opts.headers.Authorization,'Bearer '+KEY);
   const b=JSON.parse(opts.body);requests.push(b);
   assert.equal(b.model,V);assert.equal(b.stream,false);assert.equal(b.meeting_id,undefined);
   assert.equal(b.confirmed,undefined);assert.equal(b.expected_binding_version,undefined);
   assert.equal(b.messages.length,1);assert.equal(b.messages[0].content.length,2);
   const q=b.messages[0].content[0].text;
   if(q==='fail')return Response.json({error:{message:'mock failure'}},{status:500});
   if(q==='no-usage')return Response.json({choices:[{message:{content:'mock'}}]});
   return Response.json({choices:[{message:{content:'synthetic visual description'}}],usage:{prompt_tokens:1000,completion_tokens:500}});
 };
 t.after(async()=>{globalThis.fetch=old;await app.close();db.close();fs.rmSync(dir,{recursive:true,force:true});if(previous===undefined)delete process.env.KAKA_AI_ENC_KEY;else process.env.KAKA_AI_ENC_KEY=previous;});
 const call=async(uid,method,url,body,status=200,scope)=>{const r=await app.inject({method,url,payload:body,headers:{authorization:'Bearer '+signToken(row(db,'SELECT * FROM users WHERE id=?',[uid]),scope)}});assert.equal(r.statusCode,status,r.body);return r.json();};
 const rowOf=name=>row(db,'SELECT * FROM ai_models WHERE name=?',[name]);
 const bind=(extra={},status=200)=>{const slot=rowOf('kaka-vision');assert.ok(slot,'vision slot exists');return call(admin,'PUT','/api/admin/ai-models/'+slot.id+'/integration',{provider:'doubao',base_url:BASE,api_key:KEY,upstream_model:V,enabled:true,model_catalog:catalog,input_price:4,output_price:6,...extra},status);};
 const request=(extra={})=>{const v=runtimeConfigForClient(db).vision_model;assert.ok(v,'vision slot ready');return {confirmed:true,question:'Describe the attached synthetic image',image_data_uri:uri(png()),expected_provider:v.provider,expected_upstream_model:v.upstream_model,expected_binding_version:v.binding_version,...extra};};
 const approved=(uid,body,scope)=>approveSyntheticMedia(call,uid,row(db,"SELECT id FROM users WHERE org_id=? AND role='org_admin'",[org]).id,'vision_input',body,scope);
 return {db,org,admin,teacher,student,peer,foreign,meeting,cls,call,bind,request,rowOf,requests,approved};
}
test('vision discovery needs explicit modality evidence; no name inference and factory slot disabled',async t=>{
 const values=normalizeCatalog(catalog);
 assert.deepEqual(values.map(m=>m.vision_compatibility),['compatible','unknown','incompatible','incompatible','incompatible','compatible']);
 const f=await fixture(t,{factory:true});
 assert.equal(f.rowOf('kaka-vision').enabled,0);assert.equal(f.rowOf('kaka-vision').upstream_model,null);
 assert.equal(runtimeConfigForClient(f.db).vision_model,null);
 assert.equal(publicProviderConfig(f.db).independent_models.find(x=>x.name==='kaka-vision').ready,false);
 await f.bind({upstream_model:'vision-in-name-only'},400);
 await f.bind({upstream_model:'text-only',confirm_vision_compatible:true},400);
 await f.bind({upstream_model:'mixed-output',confirm_vision_compatible:true},400);
 await f.bind({upstream_model:'vision-in-name-only',enabled:false,confirm_vision_compatible:true});
 assert.equal(f.rowOf('kaka-vision').vision_compatibility_confirmed,1);
 await f.bind();
 const cfg=runtimeConfigForClient(f.db);
 assert.equal(cfg.vision_model.id,'kaka-vision');assert.equal(cfg.mode,'demo');assert.equal(cfg.default_model,'kaka-local');assert.deepEqual(cfg.named_models,[]);
 assert.ok(!JSON.stringify(cfg).includes(KEY)&&!JSON.stringify(cfg).includes(BASE));
 assert.equal(row(f.db,"SELECT enabled FROM ai_providers WHERE provider='doubao'").enabled,0);
});
test('real independent vision protocol only sends confirmed PNG and question, bills own token pricing and never leaks content to usage',async t=>{
 const f=await fixture(t);await f.bind();
 const req=f.request();
 const result=(await f.call(f.peer,'POST',URL,await f.approved(f.peer,req))).data;
 assert.equal(result.text,'synthetic visual description');assert.equal(result.model,'kaka-vision');assert.equal(result.upstream_model,V);assert.equal(result.usage.points,7);assert.equal(result.balance_points,993);
 const b=f.requests[0];assert.deepEqual(b.messages[0].content,[{type:'text',text:req.question},{type:'image_url',image_url:{url:req.image_data_uri}}]);
 const u=row(f.db,'SELECT * FROM usage_records');assert.deepEqual([u.model,u.modality,u.source,u.points],['kaka-vision','vision','doubao',7]);assert.ok(!u.detail.includes(req.question)&&!u.detail.includes(req.image_data_uri));
 await f.call(f.peer,'POST','/api/org/ai/hermes/v1/chat/completions',{model:'kaka-vision',messages:[{role:'user',content:'test'}]},400);
 await f.call(f.peer,'POST','/api/org/ai/chat',{model:'kaka-vision',messages:[{role:'user',content:'test'}]},400);
 assert.equal(f.requests.length,1);
});
test('invalid consent, extra fields, arbitrary URL/path, bad PNG/hash/size and stale binding never invoke upstream',async t=>{
 const f=await fixture(t);await f.bind();const req=f.request(),bad=png();bad[bad.length-1]^=1;
 for(const patch of [{confirmed:false},{confirmed:'true'},{model:'kaka-chat'},{path:'/tmp/file'},{url:'https://example.invalid'}, {images:[]},{question:' '},{question:'a'.repeat(2001)},{image_data_uri:'https://example.invalid'},{image_data_uri:'data:image/jpeg;base64,'+png().toString('base64')},{image_data_uri:'data:image/png;base64,abcd'},{image_data_uri:uri(bad)},{image_data_uri:uri(png(2049,1))},{image_data_uri:uri(Buffer.concat([png(),Buffer.from('trailing')]))}]){
  await f.call(f.peer,'POST',URL,{...req,...patch},400);
 }
 await f.call(f.peer,'POST',URL,{...req,expected_provider:'deepseek'},409);
 await f.call(f.peer,'POST',URL,{...req,expected_upstream_model:'changed'},409);
 await f.call(f.peer,'POST',URL,{...req,expected_binding_version:'0'.repeat(64)},409);
 await f.bind({input_price:5});
 await f.call(f.peer,'POST',URL,req,409);
 assert.equal(f.requests.length,0);assert.equal(row(f.db,'SELECT COUNT(*) n FROM usage_records').n,0);
});
test('strict classroom vision is bound to live attended meeting, cap/handoff and completed class cannot fall back',async t=>{
 const f=await fixture(t);await f.bind();
 const req=f.request(),path=URL+'/meetings/'+f.meeting,scope={meeting_id:f.meeting,class_id:f.cls};
 await f.call(f.foreign,'POST',path,req,404);await f.call(f.peer,'POST',path,req,403);
 await f.call(f.student,'POST',path,{...req,meeting_id:f.meeting+1},403);
 await f.call(f.student,'POST',path,await f.approved(f.student,req,scope),200,scope);assert.equal(row(f.db,'SELECT meeting_id FROM usage_records').meeting_id,f.meeting);
 await f.call(f.student,'POST',path,req,429);
 run(f.db,"UPDATE meetings SET state='ended' WHERE id=?",[f.meeting]);
 await f.call(f.student,'POST',path,req,409);await f.call(f.student,'POST',path,req,401,scope);
 await f.call(f.student,'POST',URL,{...req,meeting_id:f.meeting},409);assert.equal(f.requests.length,1);
});
test('provider errors and missing actual usage do not bill; inactive vision fails closed; shared credentials require confirmation',async t=>{
 const f=await fixture(t);await f.bind();
 await f.call(f.peer,'POST',URL,await f.approved(f.peer,f.request({question:'fail'})),502);
 await f.call(f.peer,'POST',URL,await f.approved(f.peer,f.request({question:'no-usage'})),502);
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM usage_records').n,0);
 const old=f.request(),id=f.rowOf('kaka-vision').id;
 const code=f.rowOf('kaka-code').id;
 await f.call(f.admin,'PUT','/api/admin/ai-models/'+code+'/integration',{provider:'doubao',base_url:'http://127.0.0.1:49998',upstream_model:'text-chat',api_key:'fixture-code-key',enabled:true},409);
 assert.equal(f.rowOf('kaka-vision').upstream_model,V);
 await f.call(f.admin,'PUT','/api/admin/ai-models/'+id+'/integration',{enabled:false});
 assert.equal(runtimeConfigForClient(f.db).vision_model,null);
 await f.call(f.peer,'POST',URL,old,503);
 assert.equal(f.requests.length,2);
});
test('PNG rejects arbitrary hidden ancillary chunks, palette misuse and compressed trailing contents',async t=>{
 const f=await fixture(t);await f.bind();const req=f.request(),original=png();
 const malformed=Buffer.concat([original.subarray(0,33),chunk('sRGB',Buffer.from('not a valid color profile and hidden payload')),original.subarray(33)]);
 await f.call(f.peer,'POST',URL,{...req,image_data_uri:uri(malformed)},400);
 const extraText=Buffer.concat([original.subarray(0,33),chunk('tEXt',Buffer.from('hidden metadata')),original.subarray(33)]);
 await f.call(f.peer,'POST',URL,{...req,image_data_uri:uri(extraText)},400);
 const idatOffset=33,idatLength=original.readUInt32BE(idatOffset),idat=original.subarray(idatOffset+8,idatOffset+8+idatLength);
 const hiddenDeflate=Buffer.concat([original.subarray(0,33),chunk('IDAT',Buffer.concat([idat,Buffer.from('trailing compressed payload')])),original.subarray(idatOffset+12+idatLength)]);
 await f.call(f.peer,'POST',URL,{...req,image_data_uri:uri(hiddenDeflate)},400);
 assert.equal(f.requests.length,0);
});
test('same-provider shared credential and price consent pin protects when only connected endpoint or Key changes',async t=>{
 const f=await fixture(t);await f.bind();const old=f.request();
 const code=f.rowOf('kaka-code');
 await f.call(f.admin,'PUT','/api/admin/ai-models/'+code.id+'/integration',{provider:'doubao',base_url:BASE,upstream_model:'text-chat',enabled:true,input_price:2,output_price:3});
 assert.equal(runtimeConfigForClient(f.db).named_models.length,1);assert.equal(runtimeConfigForClient(f.db).vision_model.binding_version,old.expected_binding_version);
 await f.bind({api_key:'different-vision-fixture-key'},409);
 assert.equal(runtimeConfigForClient(f.db).vision_model.binding_version,old.expected_binding_version);
 await f.bind({api_key:'different-vision-fixture-key',confirm_shared_provider_change:true});
 assert.notEqual(runtimeConfigForClient(f.db).vision_model.binding_version,old.expected_binding_version);
 await f.call(f.peer,'POST',URL,old,409);assert.equal(f.requests.length,0);
 assert.equal(f.rowOf('kaka-code').upstream_model,'text-chat');assert.equal(f.rowOf('kaka-code').enabled,1);
 assert.equal(runtimeConfigForClient(f.db).mode,'demo');
});
test('vision slot cannot be generically enabled, renamed or deleted; explicit unknown old binding requires persisted compatibility',async t=>{
 const f=await fixture(t);const id=f.rowOf('kaka-vision').id;
 await f.call(f.admin,'PUT','/api/admin/ai-models/'+id,{enabled:1},400);
 await f.call(f.admin,'PUT','/api/admin/ai-models/'+id,{name:'kaka-vision-other'},400);
 await f.call(f.admin,'DELETE','/api/admin/ai-models/'+id,undefined,409);
 await f.bind({upstream_model:'vision-in-name-only',enabled:false,confirm_vision_compatible:true});
 run(f.db,'UPDATE ai_models SET vision_compatibility_confirmed=0,enabled=1 WHERE id=?',[id]);
 assert.equal(runtimeConfigForClient(f.db).vision_model,null);
 await f.call(f.admin,'PUT','/api/admin/ai-models/'+id+'/integration',{provider:'doubao',upstream_model:'vision-in-name-only',enabled:true},400);
 await f.call(f.admin,'PUT','/api/admin/ai-models/'+id+'/integration',{provider:'doubao',upstream_model:'vision-in-name-only',enabled:true,confirm_vision_compatible:true});
 assert.equal(runtimeConfigForClient(f.db).vision_model.upstream_model,'vision-in-name-only');
});

test('student vision needs independent media and external consent before provider or ledger',async t=>{
 const f=await fixture(t);await f.bind();const req=f.request();
 const actor=row(f.db,"SELECT id FROM users WHERE role='org_admin' AND org_id=?",[f.org]).id;
 const P='/api/org/student-protection/'+f.peer+'/consent';
 await f.call(actor,'POST',P,{scope:'media_upload',granted:false,confirm:true});
 const e=await f.call(f.peer,'POST',URL,req,403);assert.equal(e.error.code,'student_consent_required');assert.equal(f.requests.length,0);assert.equal(row(f.db,'SELECT COUNT(*) n FROM usage_records').n,0);assert.equal(row(f.db,'SELECT balance_points FROM orgs WHERE id=?',[f.org]).balance_points,1000);
 grantSyntheticStudentConsents(f.db,[f.peer],['media_upload']);
 await f.call(actor,'POST',P,{scope:'external_ai',granted:false,confirm:true});
 const e2=await f.call(f.peer,'POST',URL,req,403);assert.equal(e2.error.code,'student_consent_required');assert.equal(f.requests.length,0);
 grantSyntheticStudentConsents(f.db,[f.peer],['external_ai']);
 const privacy=await f.call(f.peer,'POST',URL,{...req,question:'请将图片发送到 learner@example.invalid'},422);assert.equal(privacy.error.code,'student_content_protected');assert.equal(f.requests.length,0);assert.equal(row(f.db,'SELECT COUNT(*) n FROM usage_records').n,0);
 await f.call(f.peer,'POST',URL,await f.approved(f.peer,req));assert.equal(f.requests.length,1);
});

test('student vision description is reviewed before exposure and valid actual usage retained when rejected',async t=>{
 const f=await fixture(t);await f.bind();const privateText='synthetic.vision@example.invalid';
 globalThis.fetch=async()=>Response.json({choices:[{message:{content:privateText}}],usage:{prompt_tokens:1000,completion_tokens:500}});
 const e=await f.call(f.peer,'POST',URL,await f.approved(f.peer,f.request()),422);assert.equal(e.error.code,'student_output_protected');assert.ok(!JSON.stringify(e).includes(privateText));
 const u=row(f.db,'SELECT * FROM usage_records');assert.equal(u.modality,'vision');assert.ok(u.points>0);
 const event=row(f.db,'SELECT * FROM student_content_events');assert.equal(event.modality,'vision');assert.equal(event.usage_id,u.id);assert.ok(!JSON.stringify(event).includes(privateText));
});
