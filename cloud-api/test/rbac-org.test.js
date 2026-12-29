import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.js';
import { openDb, insertRow, row } from '../src/db.js';
import { signToken } from '../src/auth.js';

async function fixture(t) {
  const db=openDb(':memory:');
  const o=insertRow(db,'orgs',{name:'A',code:'A',balance_points:1000});
  const b=insertRow(db,'orgs',{name:'B',code:'B',balance_points:1000});
  let n=0;
  const user=(role,org_id)=>insertRow(db,'users',{name:'Fixture '+(++n),phone:'1390000'+String(n).padStart(4,'0'),password_hash:'test only',role,org_id,status:'active'});
  const admin=user('org_admin',o), otherAdmin=user('org_admin',o), teacher=user('teacher',o), otherTeacher=user('teacher',o), student=user('student',o), otherStudent=user('student',o), foreign=user('student',b);
  const pkg=insertRow(db,'billing_packages',{org_id:o,name:'A package',monthly_points:5});
  const foreignPkg=insertRow(db,'billing_packages',{org_id:b,name:'B package'});
  const c=insertRow(db,'classes',{org_id:o,name:'C',teacher_id:teacher,package_id:pkg}), d=insertRow(db,'classes',{org_id:o,name:'D',teacher_id:otherTeacher}), e=insertRow(db,'classes',{org_id:b,name:'E'}), empty=insertRow(db,'classes',{org_id:o,name:'empty',teacher_id:teacher});
  insertRow(db,'class_members',{class_id:c,user_id:student}); insertRow(db,'class_members',{class_id:c,user_id:otherStudent});
  insertRow(db,'class_members',{class_id:d,user_id:otherStudent});
  const series=insertRow(db,'course_series',{source:'official',title:'Course',status:'published'});
  const lesson=insertRow(db,'lessons',{series_id:series,title:'Lesson'});
  const meeting=(cls,by,code)=>insertRow(db,'meetings',{org_id:o,class_id:cls,lesson_id:lesson,opened_by:by,join_code:code});
  const m=meeting(c,teacher,'111111'), m2=meeting(d,otherTeacher,'222222'), m3=meeting(empty,teacher,'333333');
  for(const [meeting_id,user_id] of [[m,student],[m,otherStudent],[m2,otherStudent]])insertRow(db,'meeting_members',{meeting_id,user_id});
  const works=[insertRow(db,'works',{org_id:o,user_id:student,class_id:c,title:'owned class'}),insertRow(db,'works',{org_id:o,user_id:otherStudent,class_id:d,title:'other class'})];
  const app=await buildApp({db});
  t.after(async()=>{await app.close();db.close()});
  const token=id=>signToken(row(db,'SELECT * FROM users WHERE id=?',[id]));
  const call=(id,method,url,payload)=>app.inject({method,url,payload,headers:{authorization:'Bearer '+token(id)}});
  return {db,app,call,token,admin,otherAdmin,teacher,otherTeacher,student,otherStudent,foreign,c,d,e,empty,m,m2,m3,pkg,foreignPkg,works};
}
const denied=r=>assert.ok([403,404].includes(r.statusCode),r.body);
test('机构管理员不能编辑或删除管理身份，教师账号更新使旧令牌失效',async t=>{
  const f=await fixture(t);
  denied(await f.call(f.admin,'PUT','/api/org/accounts/'+f.otherAdmin,{role:'student'}));
  denied(await f.call(f.admin,'DELETE','/api/org/accounts/'+f.admin));
  const old=f.token(f.teacher);
  const r=await f.call(f.admin,'PUT','/api/org/accounts/'+f.teacher,{password:'new-pw-123'}); assert.equal(r.statusCode,200,r.body);
  const expired=await f.app.inject({url:'/api/org/home',headers:{authorization:'Bearer '+old}}); assert.equal(expired.statusCode,401,expired.body);
  const audit=row(f.db,"SELECT id FROM permission_audit_logs WHERE user_id=? AND target_id=?",[f.admin,f.teacher]); assert.ok(audit);
});
test('班级、课堂任教范围在列表/详情/动作一致；学生不可看到同班其他账号信息或空班越权加入',async t=>{
  const f=await fixture(t);
  denied(await f.call(f.teacher,'GET','/api/org/classes/'+f.d));
  denied(await f.call(f.teacher,'GET','/api/org/classes/'+f.d+'/random-pick'));
  denied(await f.call(f.teacher,'PUT','/api/org/classes/'+f.c,{package_id:null}));
  assert.equal((await f.call(f.teacher,'POST','/api/org/classes',{name:'Other',teacher_id:f.otherTeacher})).statusCode,403);
  const detail=await f.call(f.student,'GET','/api/org/classes/'+f.c); assert.equal(detail.statusCode,200,detail.body);
  const members=detail.json().data.members; assert.ok(members.every(x=>x.id===f.student));
  assert.ok(members.every(x=>!('phone' in x)&& !('package_id' in x)));
  const list=await f.call(f.teacher,'GET','/api/org/meetings?mine=0'); assert.equal(list.statusCode,200,list.body); assert.ok(list.json().data.every(x=>x.class_id!==f.d));
  denied(await f.call(f.teacher,'GET','/api/org/meetings/'+f.m2));
  denied(await f.call(f.student,'POST','/api/org/meetings/join',{join_code:'333333'}));
  denied(await f.call(f.teacher,'POST','/api/org/meetings/'+f.m+'/handoff',{student_id:f.foreign}));
  denied(await f.call(f.teacher,'POST','/api/org/meetings/'+f.m3+'/handoff',{student_id:f.student}));
  const handoff=await f.call(f.teacher,'POST','/api/org/meetings/'+f.m+'/handoff',{student_id:f.student}); assert.equal(handoff.statusCode,201,handoff.body);
  assert.equal(row(f.db,'SELECT issued_by FROM handoffs WHERE user_id=?',[f.student]).issued_by,f.teacher);
});
test('批量订单归班需本机构，教师作品与聚合仅本人/任教班，学生不能读取师训与宣传材料',async t=>{
  const f=await fixture(t);
  const r=await f.call(f.admin,'POST','/api/org/student-orders',{student_id:f.student,package_id:f.pkg,scope:{class_id:f.e}});
  assert.ok([400,403,404].includes(r.statusCode),r.body);
  const listing=await f.call(f.teacher,'GET','/api/org/works'); assert.equal(listing.statusCode,200,listing.body); assert.deepEqual(listing.json().data.map(x=>x.id),[f.works[0]]);
  const stats=await f.call(f.teacher,'GET','/api/org/works/analytics'); assert.equal(stats.statusCode,200,stats.body); assert.equal(stats.json().data.totals.total,1);
  denied(await f.call(f.student,'GET','/api/org/teacher-trainings'));
  denied(await f.call(f.student,'GET','/api/org/promo-materials'));
});
test('学生首页及用量只显示本人，教师只看到任教相关统计；审计不跨机构且禁止学员读取',async t=>{
 const f=await fixture(t);
 const org=row(f.db,'SELECT org_id FROM users WHERE id=?',[f.student]).org_id;
 insertRow(f.db,'usage_records',{org_id:org,user_id:f.student,points:5});insertRow(f.db,'usage_records',{org_id:org,user_id:f.otherStudent,points:99});
 insertRow(f.db,'permission_audit_logs',{org_id:org,user_id:f.admin,action:'test',target_type:'test',target_id:1});
 const foreignOrg=row(f.db,'SELECT org_id FROM users WHERE id=?',[f.foreign]).org_id;
 insertRow(f.db,'permission_audit_logs',{org_id:foreignOrg,user_id:f.foreign,action:'foreign',target_type:'test',target_id:2});
 const h=await f.call(f.student,'GET','/api/org/home'); assert.equal(h.statusCode,200,h.body); assert.equal(h.json().data.usage.points,5); assert.equal(h.json().data.counts.students,1); assert.ok(!('balance_points' in h.json().data.org));
 const own=await f.call(f.student,'GET','/api/org/usage/me?user_id='+f.otherStudent); assert.equal(own.statusCode,200,own.body);assert.equal(own.json().data.totals.points,5);
 denied(await f.call(f.student,'GET','/api/org/permission-audit-logs'));
 const audit=await f.call(f.admin,'GET','/api/org/permission-audit-logs?org_id='+foreignOrg);assert.equal(audit.statusCode,200,audit.body); assert.ok(audit.json().data.every(x=>x.org_id===org));
});
test('统一开通批量任务原子回滚跨机构目标，合法批量订单可执行无嵌套事务',async t=>{
 const f=await fixture(t);
 const org=row(f.db,'SELECT org_id FROM users WHERE id=?',[f.student]).org_id;
 insertRow(f.db,'account_policies',{org_id:org,unified_activation:1});
 const initial=row(f.db,'SELECT COUNT(*) n FROM student_orders').n;
 const fail=await f.call(f.admin,'POST','/api/org/student-orders',{student_id:f.student,student_ids:[f.student,f.foreign],package_id:f.pkg,scope:{class_ids:[f.c]}});
 assert.equal(fail.statusCode,400,fail.body);assert.equal(row(f.db,'SELECT COUNT(*) n FROM student_orders').n,initial);
 const ok=await f.call(f.admin,'POST','/api/org/student-orders',{student_id:f.student,student_ids:[f.student,f.otherStudent],package_id:f.pkg,scope:{class_ids:[f.c]}});
 assert.equal(ok.statusCode,201,ok.body);assert.equal(ok.json().orders.length,2);assert.ok(ok.json().orders.every(x=>x.status==='activated'));
});
