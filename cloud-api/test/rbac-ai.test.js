import {grantSyntheticStudentConsents} from './support/student-consent-fixtures.js';

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, insertRow, row, run } from '../src/db.js';
import { buildApp } from '../src/app.js';
import { signToken, hashPassword } from '../src/auth.js';
import { saveProviderConfig } from '../src/ai-provider.js';

test('AI权限：停用模型、所属任务、课堂限额、非授权拒绝无扣费/调用',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rbac-ai-'));
  process.env.KAKA_AI_ENC_KEY='rbac-ai-fake-test-only';
  const db=openDb(path.join(dir,'test.sqlite'));
  const org=insertRow(db,'orgs',{name:'机构A',code:'A',status:'active',balance_points:200});
  const other=insertRow(db,'orgs',{name:'机构B',code:'B',status:'active',balance_points:200});
  const hash=hashPassword('test-only');
  let n=0; function user(role,org_id=org){
    const id=insertRow(db,'users',{phone:'19800000'+String(++n).padStart(3,'0'),name:'fixture',role,org_id,password_hash:hash,status:'active'});
    return row(db,'SELECT * FROM users WHERE id=?',[id]);
  }
  const teacher=user('teacher'), student=user('student'), peer=user('student'), stranger=user('student',other);
  const cls=insertRow(db,'classes',{org_id:org,teacher_id:teacher.id,name:'班级'});
  run(db,'INSERT INTO class_members(class_id,user_id) VALUES (?,?)',[cls,student.id]);
  const meeting=insertRow(db,'meetings',{org_id:org,class_id:cls,opened_by:teacher.id,state:'live',cap_per_student:1});
  run(db,'INSERT INTO meeting_members(meeting_id,user_id) VALUES(?,?)',[meeting,student.id]);
  insertRow(db,'ai_models',{name:'disabled-image',provider:'doubao',modality:'image',enabled:0});
  insertRow(db,'ai_models',{name:'disabled-chat',provider:'deepseek',modality:'chat',enabled:0});
  const job=insertRow(db,'ai_media_jobs',{org_id:org,user_id:student.id,provider:'doubao',upstream_task_id:'fake-task',model_name:'kaka-video',status:'submitted'});
 grantSyntheticStudentConsents(db,null,['external_ai']);
  const app=await buildApp({db,cloudDir:path.join(dir,'cloud')});
  const realFetch=globalThis.fetch;let calls=0;
  globalThis.fetch=async function(url,opts){
    calls++; assert.ok(String(url).startsWith('http://127.0.0.1:45678'),`unexpected upstream ${url}`);
    return Response.json({choices:[{message:{content:'模拟回复'}}],usage:{prompt_tokens:10,completion_tokens:10}});
  };
  t.after(async()=>{globalThis.fetch=realFetch;await app.close();db.close();fs.rmSync(dir,{recursive:true,force:true});delete process.env.KAKA_AI_ENC_KEY;});
  const request=async (user,method,url,payload,expected=200,scope)=>{
    const r=await app.inject({method,url,headers:{authorization:'Bearer '+signToken(user,scope)},...(payload===undefined?{}:{payload})});
    assert.equal(r.statusCode,expected,`${user.role} ${method} ${url}: ${r.body}`);return r.json();
  };
  const balance=()=>row(db,'SELECT balance_points FROM orgs WHERE id=?',[org]).balance_points;
  const usage=()=>row(db,'SELECT COUNT(*) AS n FROM usage_records').n;
  const messages=[{role:'user',content:'一个测试'}];
  await t.test('任务所有者隔离、停用模型/默认模型不可走备用未启用行',async()=>{
    const b=balance(),u=usage();
    await request(peer,'GET','/api/org/ai/video-generate/'+job,undefined,404);
    await request(stranger,'GET','/api/org/ai/video-generate/'+job,undefined,404);
    await request(peer,'POST','/api/org/ai/image-generate',{prompt:'测试'},503);
    await request(peer,'POST','/api/org/ai/image-generate',{prompt:'测试',model:'disabled-image'},400);
    await request(peer,'POST','/api/org/ai/chat',{messages,model:'disabled-chat'},400);
    assert.equal(calls,0);assert.equal(balance(),b);assert.equal(usage(),u);
  });
  await t.test('课堂限额同时覆盖显式请求、未附meeting_id和真实Hermes',async()=>{
    const b=balance(),u=usage();
    await request(peer,'POST','/api/org/ai/chat',{messages,meeting_id:meeting},403);
    await request(student,'POST','/api/org/ai/chat',{messages,model:'kaka-local'});
    assert.equal(usage(),u+1);
    assert.equal(row(db,'SELECT meeting_id FROM usage_records WHERE user_id=? ORDER BY id DESC',[student.id]).meeting_id,meeting);
    await request(student,'POST','/api/org/ai/chat',{messages,model:'kaka-local'},429);
    assert.equal(balance(),b-1); assert.equal(calls,0);
    insertRow(db,'ai_models',{name:'kaka-chat',provider:'deepseek',modality:'chat',upstream_model:'deepseek-chat',enabled:1,input_price:1,output_price:2});
    saveProviderConfig(db,{provider:'deepseek',base_url:'http://127.0.0.1:45678',api_key:'sk-rbac-fake-key-never-real-1234',upstream_model:'deepseek-chat',default_model:'kaka-chat',enabled:true,allow_demo_fallback:false});
    await request(student,'POST','/api/org/ai/hermes/v1/chat/completions',{messages,model:'kaka-chat'},429);
    const scope={meeting_id:meeting,class_id:cls};
    await request(student,'POST','/api/org/ai/hermes/v1/chat/completions',{messages,model:'kaka-chat'},429,scope);
    await request(student,'POST','/api/org/ai/hermes/v1/chat/completions',{messages,model:'kaka-chat',meeting_id:meeting+1},403,scope);
    await request(student,'GET','/api/org/ai/video-generate/'+job,undefined,404,scope);
    await request(peer,'POST','/api/org/ai/hermes/v1/chat/completions',{messages,model:'kaka-chat',meeting_id:meeting},403);
    assert.equal(calls,0);
    await request(peer,'POST','/api/org/ai/hermes/v1/chat/completions',{messages,model:'kaka-chat'});
    assert.equal(calls,1);
    assert.equal(row(db,'SELECT user_id FROM usage_records ORDER BY id DESC').user_id,peer.id);
    // 单课堂剩余1次，在首个请求等待上游时第二个并发请求不得抢占。
    run(db,'UPDATE meetings SET cap_per_student=2 WHERE id=?',[meeting]);
    let entered, unblock; const ready=new Promise(r=>entered=r); const release=new Promise(r=>unblock=r);
    const original=globalThis.fetch;
    globalThis.fetch=async(...args)=>{entered();await release;return original(...args);};
    const pending=request(student,'POST','/api/org/ai/hermes/v1/chat/completions',{messages,model:'kaka-chat'},200,scope);
    await ready;
    try { await request(student,'POST','/api/org/ai/hermes/v1/chat/completions',{messages,model:'kaka-chat'},429,scope); } finally {unblock();}
    await pending;globalThis.fetch=original;assert.equal(calls,2);
    run(db,'UPDATE orgs SET balance_points=0 WHERE id=?',[org]);
    await request(peer,'POST','/api/org/ai/hermes/v1/chat/completions',{messages,model:'kaka-chat'},402);
    assert.equal(calls,2);
  });
});
