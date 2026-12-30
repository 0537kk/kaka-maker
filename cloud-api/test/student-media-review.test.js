import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import crypto from 'node:crypto';import zlib from 'node:zlib';
import {openDb,row,rows,run,insertRow} from '../src/db.js';import {buildApp} from '../src/app.js';import {signToken} from '../src/auth.js';import {saveModelBinding,runtimeConfigForClient} from '../src/ai-provider.js';
import {grantSyntheticStudentConsents} from './support/student-consent-fixtures.js';
const base='/api/org/media-reviews',policy='/api/admin/student-media-policy',sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function crc(b){let n=0xffffffff;for(const x of b){n^=x;for(let i=0;i<8;i++)n=(n>>>1)^((n&1)?0xedb88320:0);}return(n^0xffffffff)>>>0;}
function png(rgb=42){const chunk=(name,data)=>{const t=Buffer.from(name),h=Buffer.alloc(4),c=Buffer.alloc(4);h.writeUInt32BE(data.length);c.writeUInt32BE(crc(Buffer.concat([t,data])));return Buffer.concat([h,t,data,c]);};const head=Buffer.alloc(13);head.writeUInt32BE(1);head.writeUInt32BE(1,4);head[8]=8;head[9]=2;return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',head),chunk('IDAT',zlib.deflateSync(Buffer.from([0,rgb,2,3]))),chunk('IEND',Buffer.alloc(0))]);}
function wav(){const b=Buffer.alloc(32044);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(32000,40);return b;}
const uri=(b,fmt='png')=>'data:'+(fmt==='png'?'image/png':'audio/wav')+';base64,'+b.toString('base64');
async function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'student-review-')),db=openDb(path.join(dir,'fixture.sqlite'));const oldKey=process.env.KAKA_AI_ENC_KEY,oldFetch=globalThis.fetch;process.env.KAKA_AI_ENC_KEY='isolated-review-fixture-only';
 const a=insertRow(db,'orgs',{name:'Fixture A',balance_points:1000}),b=insertRow(db,'orgs',{name:'Fixture B',balance_points:1000});let n=0;
 const user=(role,org_id)=>insertRow(db,'users',{role,org_id,name:'Fixture'+ ++n,phone:'1389088'+String(n).padStart(4,'0'),password_hash:'fixture',status:'active'});
 const platform=user('platform_admin',null),admin=user('org_admin',a),teacher=user('teacher',a),student=user('student',a),peer=user('student',a),other=user('org_admin',b);
 for(const [name,modality] of [['kaka-chat','chat'],['kaka-image','image'],['kaka-video','video'],['kaka-voice','audio']])insertRow(db,'ai_models',{name,modality,provider:'kaka',base_url:'mock://kaka-demo',enabled:1,input_price:1,output_price:2,price_per_call:3});
 const app=await buildApp({db,cloudDir:path.join(dir,'cloud')});grantSyntheticStudentConsents(db,null,['external_ai','media_upload']);
 const mock='http://127.0.0.1:46424/review';const bind=(name,upstream,extra={})=>saveModelBinding(db,{id:row(db,'SELECT id FROM ai_models WHERE name=?',[name]).id,provider:'doubao',base_url:mock,api_key:'synthetic-media-key',upstream_model:upstream,enabled:true,price_per_call:3,...extra});
 bind('kaka-image','fixture-inline-image');bind('kaka-video','fixture-video');bind('kaka-voice','fixture-audio');bind('kaka-vision','fixture-vision',{confirm_vision_compatible:true,input_price:1,output_price:2});
 let result=null;const calls=[];
 globalThis.fetch=async(url,opts)=>{assert.ok(String(url).startsWith(mock),'isolated only');calls.push({url,body:opts.body});return Response.json(result??{choices:[{message:{content:'Synthetic answer'}}],usage:{prompt_tokens:100,completion_tokens:20}});};
 const inject=(u,method,url,payload,scope)=>app.inject({method,url,headers:{authorization:'Bearer '+signToken(row(db,'SELECT * FROM users WHERE id=?',[u]),scope)},...(payload===undefined?{}:{payload})});
 const call=async(u,method,url,body,status=200,scope)=>{const r=await inject(u,method,url,body,scope);assert.equal(r.statusCode,status,r.body);return r.json();};
 const request=(bytes=png(),extra={})=>({request_id:crypto.randomUUID(),operation:'vision_input',confirmed_org_review:true,image_data_uri:uri(bytes),question:'Describe the drawing',...extra});
 const create=async(req=request())=>(await call(student,'POST',base,req,201)).data;
 const approve=async(r)=>(await call(admin,'POST',base+'/'+r.id+'/decision',{revision:r.revision,decision:'approved',confirm:true})).data;
 const vision=(req,review_id)=>{const v=runtimeConfigForClient(db).vision_model;return {confirmed:true,question:req.question,image_data_uri:req.image_data_uri,review_id,expected_provider:v.provider,expected_upstream_model:v.upstream_model,expected_binding_version:v.binding_version};};
 const enables=async kind=>{const stat=(await call(platform,'GET',policy)).data[kind];return (await call(platform,'PUT',policy+'/'+kind,{enabled:true,confirm_inline_output:true,expected_binding_version:stat.binding_version})).data[kind];};
 t.after(async()=>{globalThis.fetch=oldFetch;await app.close();db.close();fs.rmSync(dir,{recursive:true,force:true});if(oldKey===undefined)delete process.env.KAKA_AI_ENC_KEY;else process.env.KAKA_AI_ENC_KEY=oldKey;});
 return {a,b,platform,admin,teacher,student,peer,other,db,app,call,inject,create,approve,request,vision,enables,bind,calls,setResult:x=>{result=x;}};
}
test('student media input requires explicit review and exact byte/question binding; accepted once, unauthorized not visible',async t=>{
 const f=await fixture(t),req=f.request();
 const missing=f.vision(req,1);assert.equal((await f.call(f.student,'POST','/api/org/ai/vision-analyze',missing,404)).error.code,'not_found');assert.equal(f.calls.length,0);
 const r=await f.create(req);assert.equal(r.status,'pending');assert.equal(r.sha256,sha(png()));
 assert.equal((await f.inject(f.student,'GET',base+'/'+r.id+'/content')).statusCode,409);
 assert.equal((await f.inject(f.peer,'GET',base+'/'+r.id+'/content')).statusCode,404);
 assert.equal((await f.inject(f.other,'GET',base+'/'+r.id+'/content')).statusCode,404);
 assert.equal((await f.inject(f.teacher,'GET',base+'/'+r.id+'/content')).statusCode,403);
 const img=await f.inject(f.admin,'GET',base+'/'+r.id+'/content');assert.equal(img.statusCode,200);assert.deepEqual(img.rawPayload,png());assert.equal(img.headers['x-content-sha256'],r.sha256);
 const approved=await f.approve(r);assert.equal(approved.status,'approved');
 await f.call(f.student,'POST','/api/org/ai/vision-analyze',{...f.vision(req,r.id),question:'Changed prompt'},409);
 await f.call(f.student,'POST','/api/org/ai/vision-analyze',{...f.vision(req,r.id),image_data_uri:uri(png(77))},409);
 const good=await f.call(f.student,'POST','/api/org/ai/vision-analyze',f.vision(req,r.id));assert.equal(good.data.text,'Synthetic answer');assert.equal(f.calls.length,1);
 await f.call(f.student,'POST','/api/org/ai/vision-analyze',f.vision(req,r.id),409);assert.equal(f.calls.length,1);
 const saved=row(f.db,'SELECT * FROM student_media_reviews WHERE id=?',[r.id]);assert.equal(saved.status,'consumed');assert.equal(saved.payload,null);assert.ok(!JSON.stringify(saved).includes(req.question));
});
test('student generated image configuration default-off, exact model pin, pending review, approval sees only immutable bytes and retry does not bill',async t=>{
 const f=await fixture(t),body={model:'kaka-image',prompt:'Synthetic drawing',request_id:crypto.randomUUID(),confirmed_org_review:true};
 await f.call(f.student,'POST','/api/org/ai/image-generate',body,503);assert.equal(f.calls.length,0);assert.equal(row(f.db,'SELECT COUNT(*) n FROM usage_records').n,0);
 const cfg=await f.enables('image');body.expected_binding_version=cfg.binding_version;
 f.setResult({data:[{b64_json:png().toString('base64')}]});const pending=(await f.call(f.student,'POST','/api/org/ai/image-generate',body)).data;
 assert.equal(pending.status,'pending_review');assert.equal(pending.url,undefined);assert.equal(pending.review.status,'pending');assert.equal(pending.points,3);
 const r=pending.review;assert.equal((await f.inject(f.student,'GET',base+'/'+r.id+'/content')).statusCode,409);
 assert.equal((await f.call(f.student,'POST','/api/org/ai/image-generate',body)).data.review.id,r.id);assert.equal(f.calls.length,1);
 await f.approve(r);const good=await f.inject(f.student,'GET',base+'/'+r.id+'/content');assert.equal(good.statusCode,200);assert.deepEqual(good.rawPayload,png());
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM usage_records').n,1);assert.equal(row(f.db,'SELECT balance_points FROM orgs WHERE id=?',[f.a]).balance_points,997);
 f.bind('kaka-image','different-output-model');
 await f.call(f.student,'POST','/api/org/ai/image-generate',{...body,request_id:crypto.randomUUID()},503);assert.equal(f.calls.length,1);
 await f.call(f.student,'POST','/api/org/ai/video-generate',{model:'kaka-video',prompt:'Synthetic video'},503);assert.equal(f.calls.length,1);
});

test('WAV output review uses actual canonical bytes; arbitrary provider URL is undisclosed, not fetched or treated as a delivered result',async t=>{
 const f=await fixture(t),cfg=await f.enables('audio'),body={model:'kaka-voice',prompt:'A geometric narration',request_id:crypto.randomUUID(),confirmed_org_review:true,expected_binding_version:cfg.binding_version};
 f.setResult({content:{audios:[{url:uri(wav(),'wav')}]},usage:{duration_ms:1000,unsafe:'ignored'}});
 const generated=(await f.call(f.student,'POST','/api/org/ai/audio-generate',body)).data;
 assert.equal(generated.status,'pending_review');assert.equal(generated.review.format,'wav');assert.equal(generated.url,undefined);assert.equal(generated.points,3);
 const pending=generated.review;const received=await f.inject(f.admin,'GET',base+'/'+pending.id+'/content');assert.equal(received.statusCode,200);assert.deepEqual(received.rawPayload,wav());
 await f.call(f.admin,'POST',base+'/'+pending.id+'/decision',{revision:pending.revision,decision:'rejected',confirm:true});
 assert.equal(row(f.db,'SELECT payload FROM student_media_reviews WHERE id=?',[pending.id]).payload,null);
 await f.call(f.student,'GET',base+'/'+pending.id+'/content',undefined,409);assert.equal(row(f.db,'SELECT COUNT(*) n FROM usage_records').n,1);
 f.setResult({content:{audios:[{url:'https://synthetic.invalid/private.wav'}]}});
 const failedBody={...body,request_id:crypto.randomUUID()},err=await f.call(f.student,'POST','/api/org/ai/audio-generate',failedBody,502);
 assert.equal(err.error.code,'media_review_output_unavailable');assert.ok(!JSON.stringify(err).includes('synthetic.invalid'));assert.equal(f.calls.length,2);
 await f.call(f.student,'POST','/api/org/ai/audio-generate',failedBody,409);assert.equal(f.calls.length,2);
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM usage_records').n,1);
 assert.equal(row(f.db,'SELECT balance_points FROM orgs WHERE id=?',[f.a]).balance_points,997);
});
test('review invalidated on consent changes and expiration, cannot restore old approval after regrant',async t=>{
 const f=await fixture(t),r=await f.create(),approved=await f.approve(r),p='/api/org/student-protection/'+f.student+'/consent';
 const oldBytes=row(f.db,'SELECT length(payload) n FROM student_media_reviews WHERE id=?',[r.id]).n;assert.ok(oldBytes>0);
 await f.call(f.admin,'POST',p,{scope:'media_upload',granted:false,confirm:true});
 const retired=row(f.db,'SELECT status,payload FROM student_media_reviews WHERE id=?',[r.id]);assert.equal(retired.status,'retired');assert.equal(retired.payload,null);
 await f.call(f.admin,'POST',p,{scope:'media_upload',granted:true,confirm:true,institution_authorization_confirmed:true});
 await f.call(f.student,'GET',base+'/'+approved.id+'/content',undefined,409);
 const next=await f.create();const now=Date.now;Date.now=()=>now()+25*3600000;t.after(()=>{Date.now=now;});
 assert.equal((await f.call(f.student,'GET',base+'/'+next.id)).data.status,'expired');assert.equal(row(f.db,'SELECT payload FROM student_media_reviews WHERE id=?',[next.id]).payload,null);
});
test('parallel generation with identical request has one supplier call and one charge, permission revoked while in flight prevents any retained output bytes',async t=>{
 const f=await fixture(t),cfg=await f.enables('image'),body={model:'kaka-image',prompt:'Synthetic drawing',request_id:crypto.randomUUID(),confirmed_org_review:true,expected_binding_version:cfg.binding_version};
 let release,entered;const start=new Promise(r=>entered=r);let count=0;
 globalThis.fetch=async()=>{count++;entered();await new Promise(r=>release=r);return Response.json({data:[{b64_json:png().toString('base64')}]});};
 const first=f.call(f.student,'POST','/api/org/ai/image-generate',body);
 await start;const duplicate=await f.call(f.student,'POST','/api/org/ai/image-generate',body,409);assert.equal(duplicate.error.code,'media_review_request_finished');
 await f.call(f.admin,'POST','/api/org/student-protection/'+f.student+'/consent',{scope:'media_upload',granted:false,confirm:true});
 release();const res=(await first).data;assert.equal(res.status,'review_unavailable');assert.equal(res.url,undefined);assert.equal(res.points,3);assert.equal(count,1);
 assert.equal(row(f.db,'SELECT payload FROM student_media_reviews WHERE id=?',[res.review.id]).payload,null);assert.equal(row(f.db,'SELECT COUNT(*) n FROM usage_records').n,1);
});

test('student explicitly withdraws own approved media and deleted bytes cannot be downloaded, policy cannot resurrect simply by reverting binding',async t=>{
 const f=await fixture(t),r=await f.create(),approved=await f.approve(r);
 await f.call(f.peer,'POST',base+'/'+approved.id+'/withdraw',{revision:approved.revision,confirm:true},404);
 const removed=(await f.call(f.student,'POST',base+'/'+approved.id+'/withdraw',{revision:approved.revision,confirm:true})).data;assert.equal(removed.status,'retired');
 assert.equal(row(f.db,'SELECT payload FROM student_media_reviews WHERE id=?',[r.id]).payload,null);
 await f.call(f.student,'GET',base+'/'+r.id+'/content',undefined,409);
 const cfg=await f.enables('image');assert.equal(cfg.ready,true);
 f.bind('kaka-image','changed-actual');f.bind('kaka-image','fixture-inline-image');
 const current=(await f.call(f.platform,'GET',policy)).data.image;assert.equal(current.ready,false);assert.equal(current.enabled,false);
});
