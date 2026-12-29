import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb, insertRow, row, run } from '../src/db.js';
import { signToken, hashPassword } from '../src/auth.js';
import { buildApp } from '../src/app.js';

async function fixture(t) {
  const db = openDb(':memory:');
  const org = insertRow(db,'orgs',{name:'TestOrg',status:'active'});
  const other = insertRow(db,'orgs',{name:'OtherOrg',status:'active'});
  const password = hashPassword('Synthetic-AM-2026!');
  function mk(role, org_id, phone) {
    const id = insertRow(db,'users',{role,org_id,phone,name:role,password_hash:password,status:'active'});
    return row(db,'SELECT * FROM users WHERE id=?',[id]);
  }
  const admin = mk('platform_admin',null,'13912345001');
  const orgAdmin = mk('org_admin',org,'13912345002');
  const teacher = mk('teacher',org,'13912345003');
  const student = mk('student',org,'13912345004');
  const otherAdmin = mk('org_admin',other,'13912345005');
  const app = await buildApp({db});
  t.after(async()=>{await app.close();db.close()});
  function call(user, method, url, payload) {
    const token = typeof user==='string'?user:user?signToken(user):null;
    return app.inject({method,url,headers:token?{authorization:'Bearer '+token}:{},payload});
  }
  return {db,org,other,admin,orgAdmin,otherAdmin,teacher,student,call};
}

test('server rejects inactive organisation even with an old valid signature',async t=>{
  const f=await fixture(t);
  run(f.db,"UPDATE orgs SET status='disabled' WHERE id=?",[f.org]);
  assert.equal((await f.call(f.teacher,'GET','/api/auth/me')).statusCode,403);
  assert.equal((await f.call(null,'POST','/api/auth/login',{account:f.teacher.phone,password:'Synthetic-AM-2026!'})).statusCode,403);
});
test('server uses current authoritative DB role and revokes existing token after role change',async t=>{
  const f=await fixture(t); const token=signToken(f.teacher);
  run(f.db,"UPDATE users SET role='student' WHERE id=?",[f.teacher.id]);
  assert.equal((await f.call(token,'GET','/api/auth/me')).statusCode,401);
});
test('login and /me include a role-specific bounded capability list and logout revokes token',async t=>{
  const f=await fixture(t); const response=await f.call(null,'POST','/api/auth/login',{account:f.student.phone,password:'Synthetic-AM-2026!'});
  assert.equal(response.statusCode,200); const session=response.json();
  assert.ok(session.capabilities.includes('ai.use'));
  assert.ok(!session.capabilities.includes('account.manage'));
  assert.deepEqual(session.capabilities,session.user.capabilities);
  assert.deepEqual((await f.call(session.token,'GET','/api/auth/me')).json().capabilities,session.capabilities);
  assert.equal((await f.call(session.token,'POST','/api/auth/logout')).statusCode,200);
  assert.equal((await f.call(session.token,'GET','/api/auth/me')).statusCode,401);
});
test('platform admin cannot delete or disable self',async t=>{
  const f=await fixture(t);
  assert.equal((await f.call(f.admin,'DELETE','/api/admin/users/'+f.admin.id)).statusCode,400);
  assert.equal((await f.call(f.admin,'PUT','/api/admin/users/'+f.admin.id,{status:'disabled'})).statusCode,400);
});
test('platform admin cannot create invalid role/organisation or deactivate final org admin',async t=>{
  const f=await fixture(t);
  assert.equal((await f.call(f.admin,'POST','/api/admin/users',{phone:'13912345006',name:'Invalid',role:'teacher',org_id:9999,password:'Synthetic-AM-2026!'})).statusCode,400);
  assert.equal((await f.call(f.admin,'PUT','/api/admin/users/'+f.orgAdmin.id,{status:'disabled'})).statusCode,409);
  assert.equal((await f.call(f.admin,'PUT','/api/admin/users/'+f.teacher.id,{status:'unknown'})).statusCode,400);
});
test('platform admin account password change revokes previous session and creates safe audit record',async t=>{
  const f=await fixture(t);const token=signToken(f.teacher);
  const response=await f.call(f.admin,'PUT','/api/admin/users/'+f.teacher.id,{password:'Synthetic-Changed-2026!'});
  assert.equal(response.statusCode,200,response.body);
  assert.equal((await f.call(token,'GET','/api/auth/me')).statusCode,401);
  const entry=row(f.db,"SELECT * FROM permission_audit_logs WHERE target_type='user' AND target_id=?",[f.teacher.id]);
  assert.ok(entry);
  assert.ok(!entry.detail_json.includes('Synthetic-Changed'));
  assert.equal((await f.call(f.orgAdmin,'GET','/api/admin/permission-audit-logs')).statusCode,403);
  assert.equal((await f.call(f.admin,'GET','/api/admin/permission-audit-logs')).statusCode,200);
});
test('sensitive authentication mutations are rejected for scoped classroom session',async t=>{
  const f=await fixture(t);
  const cls=insertRow(f.db,'classes',{org_id:f.org,name:'Synthetic',teacher_id:f.teacher.id,status:'active'});
  insertRow(f.db,'class_members',{class_id:cls,user_id:f.student.id});
  const lessonSeries=insertRow(f.db,'course_series',{org_id:f.org,title:'Test',source:'school'});
  const lesson=insertRow(f.db,'lessons',{series_id:lessonSeries,title:'Test'});
  const meet=insertRow(f.db,'meetings',{org_id:f.org,class_id:cls,lesson_id:lesson,opened_by:f.teacher.id,title:'Test',state:'live'});
  insertRow(f.db,'meeting_members',{meeting_id:meet,user_id:f.student.id});
  const token=signToken(f.student,{meeting_id:meet});
  assert.equal((await f.call(token,'POST','/api/auth/password/change',{old_password:'Synthetic-AM-2026!',new_password:'Synthetic-Changed-2026!'})).statusCode,403);
});
test('production suppresses test SMS delivery without leaking a verification code',async t=>{
  const f=await fixture(t);const old=process.env.NODE_ENV;
  process.env.NODE_ENV='production';
  try {
    const r=await f.call(null,'POST','/api/auth/sms/send',{phone:f.student.phone,purpose:'reset'});
    assert.equal(r.statusCode,503);
    assert.ok(!Object.hasOwn(r.json(),'dev_code'));
  } finally {if (old===undefined) delete process.env.NODE_ENV;else process.env.NODE_ENV=old;}
});

test('production cannot authenticate a fixed demo account password',async t=>{
  const f=await fixture(t); const old=process.env.NODE_ENV; const oldSecret=process.env.KAKA_JWT_SECRET;
  run(f.db,'UPDATE users SET password_hash=? WHERE id=?',[hashPassword('kaka123456'),f.admin.id]);
  process.env.NODE_ENV='production'; process.env.KAKA_JWT_SECRET='synthetic-secret-for-test-only-at-least-32-chars';
  try {
    const r=await f.call(null,'POST','/api/auth/login',{account:f.admin.phone,password:'kaka123456'});
    assert.equal(r.statusCode,403,r.body);
  } finally {
    if (old===undefined) delete process.env.NODE_ENV;else process.env.NODE_ENV=old;
    if (oldSecret===undefined) delete process.env.KAKA_JWT_SECRET;else process.env.KAKA_JWT_SECRET=oldSecret;
  }
});
test('handoff redemption rejects non-member, stale, reused and old session tokens',async t=>{
  const f=await fixture(t);
  const cls=insertRow(f.db,'classes',{org_id:f.org,name:'Handoff Class',teacher_id:f.teacher.id,status:'active'});
  insertRow(f.db,'class_members',{class_id:cls,user_id:f.student.id});
  const series=insertRow(f.db,'course_series',{org_id:f.org,title:'Synthetic',source:'school'});
  const lesson=insertRow(f.db,'lessons',{series_id:series,title:'Synthetic'});
  const meeting=insertRow(f.db,'meetings',{org_id:f.org,class_id:cls,lesson_id:lesson,opened_by:f.teacher.id,state:'live',title:'Synthetic'});
  const base={user_id:f.student.id,meeting_id:meeting,expires_at:new Date(Date.now()+60000).toISOString(),used:0,issued_by:f.teacher.id,user_token_version:0};
  insertRow(f.db,'handoffs',{...base,token:'synthetic-stale',user_token_version:1});
  insertRow(f.db,'handoffs',{...base,token:'synthetic-valid'});
  insertRow(f.db,'handoffs',{...base,token:'synthetic-nonmember'});
  const redeem=tok=>f.call(null,'POST','/api/auth/learn-handoff/redeem',{token:tok});
  assert.equal((await redeem('synthetic-stale')).statusCode,401);
  const r=await redeem('synthetic-valid'); assert.equal(r.statusCode,200,r.body);
  const token=r.json().token;
  assert.equal((await redeem('synthetic-valid')).statusCode,401);
  assert.equal((await f.call(token,'GET','/api/auth/me')).statusCode,200);
  assert.equal((await f.call(token,'GET','/api/org/classes')).statusCode,403);
  run(f.db,'DELETE FROM class_members WHERE class_id=? AND user_id=?',[cls,f.student.id]);
  assert.equal((await redeem('synthetic-nonmember')).statusCode,401);
  assert.equal((await f.call(token,'GET','/api/auth/me')).statusCode,401);
});

test('platform moderation and model management create audit entries without operator free text or credentials',async t=>{
  const f=await fixture(t);
  const work=insertRow(f.db,'works',{org_id:f.org,user_id:f.student.id,title:'Synthetic Work',status:'published'});
  const submission=insertRow(f.db,'hackathon_submissions',{org_id:f.org,user_id:f.student.id,work_id:work,title:'Synthetic Submission',status:'pending'});
  assert.equal((await f.call(f.admin,'POST','/api/admin/works/'+work+'/takedown',{reason:'synthetic-text-not-for-audit'})).statusCode,200);
  assert.equal((await f.call(f.admin,'POST','/api/admin/works/'+work+'/restore')).statusCode,200);
  assert.equal((await f.call(f.admin,'POST','/api/admin/hackathon-submissions/'+submission+'/review',{action:'reject',note:'synthetic-private-note'})).statusCode,200);
  const created=await f.call(f.admin,'POST','/api/admin/ai-models',{name:'synthetic-rbac-test',provider:'mock',modality:'chat',enabled:true});
  assert.equal(created.statusCode,201,created.body);
  const model=created.json().data.id;
  assert.equal((await f.call(f.admin,'PUT','/api/admin/ai-models/'+model,{enabled:false})).statusCode,200);
  assert.equal((await f.call(f.admin,'DELETE','/api/admin/ai-models/'+model)).statusCode,200);
  for (const [action,id] of [['work.takedown',work],['work.restore',work],['hackathon.review',submission],['ai.model.create',model],['ai.model.update',model],['ai.model.delete',model]]) {
    const entry=row(f.db,'SELECT * FROM permission_audit_logs WHERE action=? AND target_id=?',[action,id]);
    assert.ok(entry,action);
    assert.ok(!entry.detail_json.includes('synthetic-text-not-for-audit')&&!entry.detail_json.includes('synthetic-private-note'));
  }
});
