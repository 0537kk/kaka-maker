import {grantSyntheticStudentConsents} from './support/student-consent-fixtures.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {openDb,insertRow,row,run} from '../src/db.js';
import {buildApp} from '../src/app.js';
import {signToken,hashPassword} from '../src/auth.js';
import {saveProviderConfig} from '../src/ai-provider.js';

test('Hermes的显式课堂URL始终绑定当前课堂，每次续轮验证，结束/限额不回落个人计费',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kaka-bound-ai-'));
 const oldKey=process.env.KAKA_AI_ENC_KEY;process.env.KAKA_AI_ENC_KEY='classroom-enc-test-only';
 const db=openDb(path.join(dir,'fixture.sqlite'));
 const org=insertRow(db,'orgs',{name:'A',code:'A',status:'active',balance_points:1000});
 const orgB=insertRow(db,'orgs',{name:'B',code:'B',status:'active',balance_points:1000});
 let n=0;const user=(role,org_id)=>{const id=insertRow(db,'users',{phone:'1399000'+String(++n).padStart(4,'0'),name:'Synthetic account',role,org_id,password_hash:hashPassword('synthetic-only'),status:'active'});return row(db,'SELECT * FROM users WHERE id=?',[id]);};
 const teacher=user('teacher',org),student=user('student',org),peer=user('student',org),other=user('student',orgB);
 const cls1=insertRow(db,'classes',{org_id:org,teacher_id:teacher.id,name:'First class'}),cls2=insertRow(db,'classes',{org_id:org,teacher_id:teacher.id,name:'Second class'});
 const course=insertRow(db,'course_series',{source:'official',title:'Synthetic class course',status:'published'});
 const lesson=insertRow(db,'lessons',{series_id:course,title:'Synthetic lesson',status:'published'});
 const m1=insertRow(db,'meetings',{org_id:org,class_id:cls1,lesson_id:lesson,opened_by:teacher.id,state:'live',cap_per_student:2}),m2=insertRow(db,'meetings',{org_id:org,class_id:cls2,lesson_id:lesson,opened_by:teacher.id,state:'live',cap_per_student:1});
 for(const [cls,m] of [[cls1,m1],[cls2,m2]]){insertRow(db,'class_members',{class_id:cls,user_id:student.id});insertRow(db,'meeting_members',{meeting_id:m,user_id:student.id});}
 grantSyntheticStudentConsents(db,null,['external_ai']);
 const app=await buildApp({db,cloudDir:path.join(dir,'cloud')});
 let calls=0;const original=globalThis.fetch;
 globalThis.fetch=async(url,opts)=>{assert.equal(String(url),'http://127.0.0.1:45593/chat/completions');calls++;const b=JSON.parse(opts.body);assert.equal(b.meeting_id,undefined,'课堂标志不得发送上游');return Response.json({choices:[{message:{content:'synthetic reply'}}],usage:{prompt_tokens:8,completion_tokens:4}});};
 t.after(async()=>{globalThis.fetch=original;await app.close();db.close();fs.rmSync(dir,{recursive:true,force:true});if(oldKey===undefined)delete process.env.KAKA_AI_ENC_KEY;else process.env.KAKA_AI_ENC_KEY=oldKey;});
 insertRow(db,'ai_models',{name:'kaka-chat',provider:'deepseek',modality:'chat',upstream_model:'deepseek-chat',enabled:1,input_price:1,output_price:2});
 saveProviderConfig(db,{provider:'deepseek',base_url:'http://127.0.0.1:45593',api_key:'fixture-model-key-not-real',upstream_model:'deepseek-chat',default_model:'kaka-chat',enabled:true,allow_demo_fallback:false});
 const url=(m,kind='chat/completions')=>`/api/org/ai/hermes/meetings/${m}/v1/${kind}`;
 const payload={model:'kaka-chat',messages:[{role:'user',content:'synthetic task'}],max_tokens:32};
 const call=async(u,m,expect,{method='POST',body=payload,scope,kind}={})=>{const r=await app.inject({method,url:url(m,kind),headers:{authorization:'Bearer '+signToken(u,scope)},...(method==='POST'?{payload:body}:{})});assert.equal(r.statusCode,expect,r.body);return r.json();};
 await call(student,'bad',400);await call(other,m2,404);await call(peer,m2,403);await call(student,m1,403);
 await call(student,m2,403,{body:{...payload,meeting_id:m1}});
 await call(student,m1,403,{scope:{meeting_id:m2,class_id:cls2}});
 await call(student,m2,200,{method:'GET',kind:'models'});
 assert.equal(calls,0);
 await call(student,m2,200);
 assert.equal(row(db,'SELECT meeting_id FROM usage_records WHERE user_id=? ORDER BY id DESC',[student.id]).meeting_id,m2);
 await call(student,m2,429);assert.equal(calls,1);
 run(db,"UPDATE meetings SET state='ended' WHERE id=?",[m2]);
 await call(student,m2,403); // 另一课堂仍live，旧课堂URL不能自动切走。
 run(db,"UPDATE meetings SET state='ended' WHERE id=?",[m1]);
 await call(student,m2,409);await call(student,m2,409,{method:'GET',kind:'models'});
 assert.equal(calls,1);assert.equal(row(db,'SELECT COUNT(*) n FROM usage_records').n,1);
 // Historical/imported ID order is not guaranteed to match classroom start times.
 run(db,"UPDATE meetings SET state='live',started_at='2026-12-29 10:00:00',lesson_id=? WHERE id=?",[lesson,m1]);
 run(db,"UPDATE meetings SET state='live',started_at='2026-12-29 09:00:00',lesson_id=? WHERE id=?",[lesson,m2]);
 const current=await app.inject({method:'GET',url:'/api/org/meetings/current',headers:{authorization:'Bearer '+signToken(student)}});
 assert.equal(current.statusCode,200,current.body);assert.equal(current.json().data.meeting.id,m1);
 await call(student,m2,403);await call(student,m1,200);
 assert.equal(calls,2);assert.equal(row(db,'SELECT meeting_id FROM usage_records WHERE user_id=? ORDER BY id DESC',[student.id]).meeting_id,m1);
 run(db,"UPDATE lessons SET status='archived' WHERE id=?",[lesson]);
 await call(student,m1,403);assert.equal(calls,2);
});
