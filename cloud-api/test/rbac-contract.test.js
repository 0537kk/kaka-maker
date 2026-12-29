// Cross-module contract on isolated synthetic tenants. No external providers.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {buildApp} from '../src/app.js';
import {openDb, insertRow, row} from '../src/db.js';
import {hashPassword} from '../src/auth.js';

test('四角色跨模块许可、拒绝与旧客户端兼容', async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'academy-rbac-contract-'));
 const db=openDb(path.join(dir,'test.sqlite'));
 const a=insertRow(db,'orgs',{name:'虚构机构甲',code:'ROLE-A',status:'active',balance_points:1000});
 const b=insertRow(db,'orgs',{name:'虚构机构乙',code:'ROLE-B',status:'active',balance_points:1000});
 const pass='Synthetic-Test-7843';
 const create=(suffix,role,org_id)=>insertRow(db,'users',{phone:'1395555'+suffix,name:'测试'+suffix,role,org_id,status:'active',password_hash:hashPassword(pass)});
 const p=create('0001','platform_admin',null), m=create('0002','org_admin',a), te=create('0003','teacher',a), te2=create('0004','teacher',a), s=create('0005','student',a), s2=create('0006','student',a), m2=create('0007','org_admin',b);
 const app=await buildApp({db,cloudDir:path.join(dir,'cloud')});
 t.after(async()=>{await app.close();db.close();fs.rmSync(dir,{recursive:true,force:true})});
 const req=async(method,url,token,payload)=>{
  const r=await app.inject({method,url,headers:token?{authorization:'Bearer '+token}:{},...(payload===undefined?{}:{payload})});
  let body;try{body=r.json()}catch{body=r.body}
  return {status:r.statusCode,body};
 };
 const login=async(suffix)=>{const r=await req('POST','/api/auth/login',null,{account:'1395555'+suffix,password:pass});assert.equal(r.status,200,JSON.stringify(r.body));return r.body.token};
 const [pt,mt,tt,t2t,st,s2t,m2t]=await Promise.all(['0001','0002','0003','0004','0005','0006','0007'].map(login));
 const ok=(r,expected=200)=>assert.equal(r.status,expected,JSON.stringify(r.body));
 const deny=r=>assert.ok([401,403,404].includes(r.status),JSON.stringify(r));
 await t.test('管理入口角色与租户隔离',async()=>{
  ok(await req('GET','/api/admin/orgs',pt));
  for(const token of [mt,tt,st,m2t]) deny(await req('GET','/api/admin/orgs',token));
  ok(await req('GET','/api/org/accounts',mt));
  for(const token of [tt,t2t,st,s2t]) deny(await req('GET','/api/org/accounts',token));
  const list=(await req('GET','/api/org/accounts',mt)).body.data;
  assert.ok(list.every(u=>u.org_id===a));
  assert.equal(JSON.stringify(list).includes('password_hash'),false);
  deny(await req('GET','/api/org/accounts/'+m2,mt));
  deny(await req('GET','/api/org/accounts/'+s,m2t));
 });
 let classId,series,lesson,meeting;
 await t.test('班级创建、成员、课堂跨角色正向链路',async()=>{
  const c=await req('POST','/api/org/classes',mt,{name:'本班',teacher_id:te});ok(c,201);classId=c.body.data.id;
  ok(await req('POST','/api/org/classes/'+classId+'/members',mt,{user_ids:[s]}),201);
  ok(await req('GET','/api/org/classes/'+classId,tt));
  deny(await req('GET','/api/org/classes/'+classId,t2t));
  deny(await req('GET','/api/org/classes/'+classId,s2t));
  const self=await req('GET','/api/org/classes/'+classId,st);ok(self);
  assert.equal(JSON.stringify(self.body).includes('package_expire_at'),false);
  const cr=await req('POST','/api/org/courses',mt,{title:'测试课',status:'published'});ok(cr,201);series=cr.body.data.id;
  const le=await req('POST','/api/org/courses/'+series+'/lessons',mt,{title:'测试课时',status:'published'});ok(le,201);lesson=le.body.data.id;
  const mr=await req('POST','/api/org/meetings',tt,{class_id:classId,lesson_id:lesson});ok(mr,201);meeting=mr.body.data.id;
  const join=mr.body.data.join_code; assert.ok(join);
  deny(await req('POST','/api/org/meetings/join',s2t,{join_code:join}));
  ok(await req('POST','/api/org/meetings/join',st,{join_code:join}));
  deny(await req('GET','/api/org/meetings/'+meeting,t2t));
 });
 await t.test('旧桌面作品同步、发布，非作者不得改写，社区只取发布版本',async()=>{
  const w=await req('POST','/api/org/cloud/works',st,{project_id:'contract-1',title:'本人作品',kind:'web',class_id:classId});ok(w,201);const id=w.body.data.id;
  ok(await req('POST','/api/org/cloud/works/'+id+'/revisions',st,{files:[{path:'index.html',content:'<h1>published</h1>',encoding:'utf8'}]}),201);
  deny(await req('PUT','/api/org/cloud/works/'+id,tt,{title:'不应编辑'}));
  deny(await req('PUT','/api/org/cloud/works/'+id,mt,{title:'不应编辑'}));
  ok(await req('POST','/api/org/cloud/works/'+id+'/publish',st,{}));
  const v=await req('POST','/api/org/cloud/works/'+id+'/revisions',st,{files:[{path:'index.html',content:'<h1>private-draft</h1>',encoding:'utf8'}]});ok(v,201);
  const community=await req('GET','/api/org/works/community/'+id,m2t);ok(community);
  assert.equal(JSON.stringify(community.body).includes('private-draft'),false);
  assert.equal(row(db,'SELECT title FROM works WHERE id=?',[id]).title,'本人作品');
 });
 await t.test('机构停用屏蔽已签发的本机构会话，另一机构不受影响',async()=>{
  const disable=await req('PUT','/api/admin/orgs/'+a,pt,{status:'suspended'});ok(disable);
  for(const token of [mt,tt,st]) deny(await req('GET','/api/auth/me',token));
  ok(await req('GET','/api/auth/me',m2t));
 });
});
