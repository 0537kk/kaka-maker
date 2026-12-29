import test from 'node:test';
import assert from 'node:assert/strict';
import {buildApp} from '../src/app.js';
import {openDb,insertRow,row,run} from '../src/db.js';
import {signToken} from '../src/auth.js';

async function fixture(t){
  const db=openDb(':memory:');
  const org=insertRow(db,'orgs',{name:'Teacher test org A',code:'TCA',balance_points:1000});
  const orgB=insertRow(db,'orgs',{name:'Teacher test org B',code:'TCB',balance_points:1000});
  let n=0;
  const u=(org_id,role,status='active')=>insertRow(db,'users',{org_id,role,status,phone:'1398899'+String(++n).padStart(4,'0'),name:'Synthetic '+n,password_hash:'fixture'});
  const admin=u(org,'org_admin'),teacher=u(org,'teacher'),peer=u(org,'teacher'),student=u(org,'student'),absent=u(org,'student'),former=u(org,'student'),disabled=u(org,'student','disabled'),otherStudent=u(org,'student'),foreignTeacher=u(orgB,'teacher'),foreignStudent=u(orgB,'student'),platform=u(null,'platform_admin');
  const cls=insertRow(db,'classes',{org_id:org,name:'Teacher class',teacher_id:teacher});
  const other=insertRow(db,'classes',{org_id:org,name:'Peer class',teacher_id:peer});
  const foreign=insertRow(db,'classes',{org_id:orgB,name:'Foreign class',teacher_id:foreignTeacher});
  for(const [class_id,user_id] of [[cls,student],[cls,absent],[cls,disabled],[other,otherStudent],[foreign,foreignStudent]])insertRow(db,'class_members',{class_id,user_id});
  const series=insertRow(db,'course_series',{source:'official',title:'Synthetic course'});
  const lesson=insertRow(db,'lessons',{series_id:series,title:'Synthetic lesson'});
  const m=insertRow(db,'meetings',{org_id:org,class_id:cls,lesson_id:lesson,opened_by:teacher,join_code:'113311',cap_per_student:2,revision:1});
  const m2=insertRow(db,'meetings',{org_id:org,class_id:other,lesson_id:lesson,opened_by:peer,join_code:'113312',cap_per_student:2,revision:1});
  const m3=insertRow(db,'meetings',{org_id:orgB,class_id:foreign,lesson_id:lesson,opened_by:foreignTeacher,join_code:'113313',cap_per_student:2,revision:1});
  const joined='2026-12-29 01:23:45';
  for(const user_id of [student,former,disabled,teacher])insertRow(db,'meeting_members',{meeting_id:m,user_id,joined_at:joined});
  insertRow(db,'meeting_members',{meeting_id:m2,user_id:otherStudent,joined_at:joined});
  const work=(user_id,class_id,title,org_id=org)=>insertRow(db,'works',{org_id,user_id,class_id,title,status:'draft'});
  const classWork=work(student,cls,'Class project'),otherWork=work(otherStudent,other,'Other class project'),removedWork=work(former,cls,'Former class project'),privateWork=work(student,null,'Private project'),ownWork=work(teacher,cls,'Teacher own class project'),foreignWork=work(foreignStudent,foreign,'Foreign project',orgB);
  const app=await buildApp({db});
  t.after(async()=>{await app.close(); db.close();});
  const call=(id,method,url,payload)=>app.inject({method,url,payload,headers:{authorization:'Bearer '+signToken(row(db,'SELECT * FROM users WHERE id=?',[id]))}});
  return {db,call,org,orgB,admin,teacher,peer,student,absent,former,disabled,otherStudent,foreignTeacher,foreignStudent,platform,cls,other,foreign,m,m2,m3,joined,classWork,otherWork,removedWork,privateWork,ownWork,foreignWork};
}
const pathFor=(id,op)=>'/api/org/meetings/'+id+'/'+op;
test('真实签到取自当前名单与历史加入记录，个人用量按机构课堂归属隔离，不暴露隐私',async t=>{
  const f=await fixture(t);
  for(const [org_id,meeting_id,user_id] of [[f.org,f.m,f.student],[f.org,f.m,f.student],[f.org,f.m,f.former],[f.org,f.m2,f.student],[f.org,f.m,f.teacher],[f.orgB,f.m3,f.foreignStudent]])insertRow(f.db,'usage_records',{org_id,meeting_id,user_id,points:3,detail:'private text',upstream_cost:8});
  const r=await f.call(f.teacher,'GET',pathFor(f.m,'attendance'));
  assert.equal(r.statusCode,200,r.body);const d=r.json().data;
  assert.equal(d.expected_scope,'current_roster');assert.equal(d.current_roster_count,3);assert.equal(d.active_roster_count,2);assert.equal(d.joined_count,3);assert.equal(d.current_joined_count,1);assert.equal(d.historical_joined_count,1);
  const student=d.members.find(x=>x.user_id===f.student);assert.deepEqual([student.joined_at,student.used,student.cap,student.remaining,student.in_current_roster],[f.joined,2,2,0,true]);
  const absent=d.members.find(x=>x.user_id===f.absent);assert.deepEqual([absent.joined_at,absent.used,absent.remaining],[null,0,2]);
  const former=d.members.find(x=>x.user_id===f.former);assert.equal(former.in_current_roster,false);assert.equal(former.used,1);
  assert.ok(d.members.some(x=>x.user_id===f.disabled&&x.status==='disabled'));
  assert.ok(!d.members.some(x=>[f.teacher,f.peer,f.foreignStudent,f.otherStudent].includes(x.user_id)));
  assert.ok(!r.body.includes('password_hash')&&!r.body.includes('upstream_cost')&&!r.body.includes('"phone"')&&!r.body.includes('private text'));
  // Existing attendance is preserved after class ends; absent history is not invented.
  run(f.db,"UPDATE meetings SET state='ended' WHERE id=?",[f.m]);
  const ended=await f.call(f.teacher,'GET',pathFor(f.m,'attendance'));assert.equal(ended.statusCode,200);assert.equal(ended.json().data.state,'ended');assert.equal(ended.json().data.expected_scope,'current_roster');
});
test('教师课堂管理只允许当前任教或本机构管理身份，学生/总管理员不得访问管理端点',async t=>{
 const f=await fixture(t);
 for(const [actor,id,status] of [[f.peer,f.m,403],[f.teacher,f.m2,403],[f.teacher,f.m3,404],[f.foreignTeacher,f.m,404],[f.student,f.m,403],[f.platform,f.m,403]]){
   assert.equal((await f.call(actor,'GET',pathFor(id,'attendance'))).statusCode,status);
   assert.equal((await f.call(actor,'PUT',pathFor(id,'cap'),{cap_per_student:3,revision:1})).statusCode,status);
 }
 assert.equal((await f.call(f.admin,'GET',pathFor(f.m,'attendance'))).statusCode,200);
});
test('调整课堂AI次数只允许整数1..100和正确revision，事务审计，结束或归档时拒绝',async t=>{
 const f=await fixture(t);
 for(const body of [{cap_per_student:0,revision:1},{cap_per_student:101,revision:1},{cap_per_student:1.2,revision:1},{cap_per_student:'2',revision:1},{cap_per_student:2},{cap_per_student:2,revision:'1'},{cap_per_student:null,revision:1},{cap_per_student:true,revision:1}]){
   const r=await f.call(f.teacher,'PUT',pathFor(f.m,'cap'),body);assert.equal(r.statusCode,400,r.body);
 }
 const originalBalance=row(f.db,'SELECT balance_points FROM orgs WHERE id=?',[f.org]).balance_points;
 const ok=await f.call(f.teacher,'PUT',pathFor(f.m,'cap'),{cap_per_student:4,revision:1});assert.equal(ok.statusCode,200,ok.body);assert.equal(ok.json().data.cap_per_student,4);assert.equal(ok.json().data.revision,2);
 const stale=await f.call(f.teacher,'PUT',pathFor(f.m,'cap'),{cap_per_student:1,expected_revision:1});assert.equal(stale.statusCode,409,stale.body);
 assert.equal(row(f.db,'SELECT cap_per_student FROM meetings WHERE id=?',[f.m]).cap_per_student,4);
 const audited=row(f.db,"SELECT * FROM permission_audit_logs WHERE action='meeting.cap.update' AND target_id=?",[f.m]);assert.ok(audited);assert.deepEqual(JSON.parse(audited.detail_json),{old_cap:2,new_cap:4,revision:2});
 assert.equal(row(f.db,'SELECT balance_points FROM orgs WHERE id=?',[f.org]).balance_points,originalBalance);
 run(f.db,"UPDATE classes SET status='archived' WHERE id=?",[f.cls]);
 assert.equal((await f.call(f.teacher,'PUT',pathFor(f.m,'cap'),{cap_per_student:3,revision:2})).statusCode,409);
 run(f.db,"UPDATE classes SET status='active' WHERE id=?",[f.cls]);run(f.db,"UPDATE meetings SET state='ended' WHERE id=?",[f.m]);
 assert.equal((await f.call(f.teacher,'PUT',pathFor(f.m,'cap'),{cap_per_student:3,revision:2})).statusCode,409);
});
test('临时上限立即改变本地演示AI真实计数，降低不退已用次数也不新增账单',async t=>{
 const f=await fixture(t);
 // Isolated SQLite only; never enable any real provider.
 const use=()=>f.call(f.student,'POST','/api/org/ai/chat',{model:'kaka-local',meeting_id:f.m,messages:[{role:'user',content:'test'}]});
 for(let i=0;i<2;i++){const r=await use();assert.equal(r.statusCode,200,r.body);assert.match(r.json().data.demo_notice,/离线演示/);}
 assert.equal((await use()).statusCode,429);
 const raised=await f.call(f.admin,'PUT',pathFor(f.m,'cap'),{cap_per_student:3,revision:1});assert.equal(raised.statusCode,200,raised.body);
 const third=await use();assert.equal(third.statusCode,200,third.body);
 const a=await f.call(f.teacher,'GET',pathFor(f.m,'attendance'));assert.equal(a.statusCode,200);const student=a.json().data.members.find(x=>x.user_id===f.student);assert.deepEqual([student.used,student.remaining],[3,0]);
 const balance=row(f.db,'SELECT balance_points FROM orgs WHERE id=?',[f.org]).balance_points;
 const lower=await f.call(f.teacher,'PUT',pathFor(f.m,'cap'),{cap_per_student:1,expected_revision:2});assert.equal(lower.statusCode,200,lower.body);
 assert.equal((await use()).statusCode,429);
 const after=await f.call(f.teacher,'GET',pathFor(f.m,'attendance'));assert.deepEqual([after.json().data.members.find(x=>x.user_id===f.student).used,after.json().data.members.find(x=>x.user_id===f.student).remaining],[3,0]);
 assert.equal(row(f.db,'SELECT COUNT(*) n FROM usage_records WHERE org_id=? AND meeting_id=? AND user_id=?',[f.org,f.m,f.student]).n,3);
 assert.equal(row(f.db,'SELECT balance_points FROM orgs WHERE id=?',[f.org]).balance_points,balance);
});
test('指定班级的作品列表先授权班级，再过滤教学关联的学生作品，老师不能改学生作品',async t=>{
 const f=await fixture(t);
 const list=await f.call(f.teacher,'GET','/api/org/works?class_id='+f.cls);
 assert.equal(list.statusCode,200,list.body);assert.deepEqual(list.json().data.map(x=>x.id).sort((a,b)=>a-b),[f.classWork,f.ownWork]);
 assert.equal((await f.call(f.teacher,'GET','/api/org/works?class_id='+f.other)).statusCode,403);
 assert.equal((await f.call(f.teacher,'GET','/api/org/works?class_id='+f.foreign)).statusCode,404);
 assert.equal((await f.call(f.teacher,'GET','/api/org/works?class_id=1.5')).statusCode,400);
 const own=await f.call(f.student,'GET','/api/org/works?class_id='+f.cls);assert.deepEqual(own.json().data.map(x=>x.id),[f.classWork]);
 assert.equal((await f.call(f.student,'GET','/api/org/works?class_id='+f.other)).statusCode,403);
 const detail=await f.call(f.teacher,'GET','/api/org/cloud/works/'+f.classWork);assert.equal(detail.statusCode,200,detail.body);assert.equal(detail.json().data.can_edit,false);
 assert.equal((await f.call(f.teacher,'PUT','/api/org/cloud/works/'+f.classWork,{title:'Unauthorized'})).statusCode,403);
});
test('重复开课与并发开课不结束旧课堂，只有一个新课堂，未发布课时无法假签到',async t=>{
  const f=await fixture(t);
  const lesson=row(f.db,'SELECT lesson_id FROM meetings WHERE id=?',[f.m]).lesson_id;
  const open=cap=>f.call(f.teacher,'POST','/api/org/meetings',{class_id:f.cls,lesson_id:lesson,cap_per_student:cap});
  assert.equal((await open(2)).statusCode,409);
  assert.equal(row(f.db,'SELECT state FROM meetings WHERE id=?',[f.m]).state,'live');
  assert.equal((await f.call(f.teacher,'POST','/api/org/meetings/'+f.m+'/end')).statusCode,200);
  assert.equal((await open(2.5)).statusCode,400);
  const attempts=await Promise.all([open(3),open(4)]);
  assert.deepEqual(attempts.map(x=>x.statusCode).sort((a,b)=>a-b),[201,409]);
  assert.equal(row(f.db,"SELECT COUNT(*) n FROM meetings WHERE class_id=? AND state='live'",[f.cls]).n,1);
  const created=attempts.find(x=>x.statusCode===201).json().data;
  run(f.db,"UPDATE lessons SET status='archived' WHERE id=?",[lesson]);
  const deniedJoin=await f.call(f.absent,'POST','/api/org/meetings/join',{join_code:created.join_code});
  assert.equal(deniedJoin.statusCode,403,deniedJoin.body);
  assert.equal(row(f.db,'SELECT COUNT(*) n FROM meeting_members WHERE meeting_id=? AND user_id=?',[created.id,f.absent]).n,0);
});
