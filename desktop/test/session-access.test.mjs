
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSession, desktopAccess, canUseWork, sessionFailure } from '../src/session-access.mjs';
import policy from '../electron/session-policy.cjs';
const org={id:10,name:'机构A',status:'active'};
function server(role,caps,props={}){
  const org_id=role==='platform_admin'?null:org.id;
  return {ok:true,user:{id:1,org_id,role,status:'active',capabilities:caps},org:org_id?org:null,capabilities:caps,...props};
}
test('只接受 /me 确认后的 capabilities，不能从角色名推断权限',()=>{
  const allowed=['class.read','course.read','work.read','work.manage','ai.use','hackathon.submit'];
  for(const role of ['student','teacher','org_admin']){
    const caps=role==='student'?allowed:[...allowed.filter(x=>x!=='hackathon.submit'), 'work.review', ...(role==='org_admin'?['hackathon.review']:[])];
    const s=normalizeSession(server(role,caps));
    assert.equal(desktopAccess(s).workspace,true); assert.equal(desktopAccess(s).ai,true);
    assert.equal(desktopAccess(s).courses,true); assert.equal(desktopAccess(s).community,true);
    assert.equal(desktopAccess(s).hackathon,true); assert.equal(desktopAccess(s).submitHackathon,role==='student');
  }
  const partial=normalizeSession(server('teacher',['work.manage']));
  assert.equal(desktopAccess(partial).workspace,true); assert.equal(desktopAccess(partial).ai,false);
  assert.equal(desktopAccess(partial).courses,false); assert.equal(desktopAccess(partial).community,false);
  assert.equal(desktopAccess(normalizeSession(server('teacher',[]))).workspace,false);
  assert.equal(normalizeSession(server('student',['work.manage'],{capabilities:[]})).capabilities.length,0);
  assert.equal(normalizeSession({ok:true,user:{...server('student',[]).user,capabilities:undefined},org}).capabilities.length,0);
  assert.equal(normalizeSession({ok:false,user:server('student',allowed).user}),null);
});
test('平台管理员不进入机构桌面、课堂受限会话只保留工坊',()=>{
  const p=normalizeSession(server('platform_admin',['course.read','work.read','work.manage','ai.use','class.read']));
  assert.equal(desktopAccess(p).platform,true); assert.equal(desktopAccess(p).workspace,false); assert.equal(desktopAccess(p).courses,false);
  const handoff=normalizeSession(server('student',['meeting.read','work.read','work.manage','ai.use']));
  assert.equal(desktopAccess(handoff).workspace,true); assert.equal(desktopAccess(handoff).community,false); assert.equal(desktopAccess(handoff).hackathon,false);
});
test('元数据 can_edit 或本人归属才允许修改云端绑定；未知拒绝',()=>{
  const s=normalizeSession(server('teacher',['work.manage']));
  assert.equal(canUseWork(s,{id:1,user_id:1,org_id:10,can_edit:true}),true);
  assert.equal(canUseWork(s,{id:1,user_id:1,org_id:10,can_edit:false}),false);
  assert.equal(canUseWork(s,{id:2,user_id:99,org_id:10,can_edit:true}),false);
  assert.equal(canUseWork(s,{id:3,user_id:1,org_id:99,can_edit:true}),false);
  assert.equal(canUseWork(s,{id:4}),false);
});
test('403普通授权错误不令全局退出，401和机构停用/身份撤销则退出',()=>{
  const cases=[[401,'session_revoked',true],[403,'org_disabled',true],[403,'account_disabled',true],[403,'forbidden',false],[404,'not_found',false],[0,'network_error',false]];
  for(const [status,code,expected] of cases){
    assert.equal(sessionFailure({status,error:{code}}),expected);
    assert.equal(policy.sessionFailure({status,error:{code}}),expected);
  }
  assert.equal(policy.sessionFailure({status:403,error:{code:'forbidden'}},'/api/auth/me'),true);
  assert.equal(policy.sessionFailure({status:401,error:{code:'invalid_credentials'}},'/api/auth/login'),false);
  assert.equal(policy.desktopAllowed(server('student',['ai.use']).user,org,'ai.use'),true);
  assert.equal(policy.desktopAllowed(server('platform_admin',['ai.use']).user,null,'ai.use'),false);
});
test('教师专属工作台和课堂入口严格按角色与已验证能力开放',()=>{
  const caps=['class.read','course.read','course.prepare','work.read','work.review','meeting.read','meeting.manage'];
  const t=desktopAccess(normalizeSession(server('teacher',caps)));
  assert.equal(t.teacherPrep,true);assert.equal(t.teacherClassroom,true);
  for(const role of ['student','org_admin','platform_admin']){
    const a=desktopAccess(normalizeSession(server(role,caps)));assert.equal(a.teacherPrep,false);assert.equal(a.teacherClassroom,false);
  }
  const partial=desktopAccess(normalizeSession(server('teacher',['class.read','meeting.read'])));
  assert.equal(partial.teacherPrep,true);assert.equal(partial.teacherClassroom,false);
  assert.equal(desktopAccess(normalizeSession(server('teacher',['course.read']))).teacherPrep,true);
  assert.equal(desktopAccess(normalizeSession(server('teacher',['class.read','course.read','meeting.read']))).teacherClassroom,true);
  const deny=desktopAccess(normalizeSession(server('teacher',[])));assert.equal(deny.teacherPrep,false);assert.equal(deny.teacherClassroom,false);
});
test('学生课堂入口只对已验证学生且 meeting.read 开放，包括课堂交接令牌',()=>{
  const s=desktopAccess(normalizeSession(server('student',['meeting.read','work.manage'])));assert.equal(s.studentClassroom,true);
  assert.equal(desktopAccess(normalizeSession(server('student',['class.read','work.manage']))).studentClassroom,false);
  for(const role of ['teacher','org_admin','platform_admin'])assert.equal(desktopAccess(normalizeSession(server(role,['meeting.read','work.manage']))).studentClassroom,false);
});
test('作业与学习记录入口按实际能力及角色区分，短时课堂令牌没有作业权限',()=>{
  const caps=['assignment.read','assignment.manage','assignment.review','assignment.submit','learning.read'];
  const teacher=desktopAccess(normalizeSession(server('teacher',caps)));assert.equal(teacher.teacherAssignments,true);assert.equal(teacher.studentAssignments,false);
  const student=desktopAccess(normalizeSession(server('student',['class.read',...caps])));assert.equal(student.teacherAssignments,false);assert.equal(student.studentAssignments,true);
  const limited=desktopAccess(normalizeSession(server('student',['meeting.read','work.read','work.manage','ai.use'])));assert.equal(limited.studentAssignments,false);
  const admin=desktopAccess(normalizeSession(server('org_admin',caps)));assert.equal(admin.teacherAssignments,false);assert.equal(admin.studentAssignments,false);
});
