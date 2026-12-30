import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSessionUser, can, canAccessRoute, filteredNav, homeForRole, canEditCourse, canDuplicateCourse } from '../src/permissions.js';
const user=(role,capabilities)=>({role,org_id:role==='org_admin'?42:null,capabilities});
test('capabilities are sourced from /auth/me, prefer server top-level and fail closed',()=>{
 const org=normalizeSessionUser({user:{role:'org_admin',capabilities:['account.manage']},capabilities:['course.read','course.read'],org:{id:42,name:'Synthetic'}});
 assert.deepEqual(org.capabilities,['course.read']);
 assert.equal(org.org_name,'Synthetic');
 assert.equal(can(org,'account.manage'),false);
 assert.equal(can({role:'platform_admin'},'platform.manage'),false);
 assert.equal(can(user('org_admin',['audit.read','course.read']),['audit.read','course.read']),true);
});
test('admin and org URLs have role + matching capability guard, including nested links',()=>{
 const org=user('org_admin',['org.read','course.read','audit.read']);
 const platform=user('platform_admin',['platform.manage','audit.read','course.read','course.manage']);
 assert.equal(canAccessRoute(org,'/org/courses/12/learn'),true);
 assert.equal(canAccessRoute(org,'/org/accounts'),false);
 assert.equal(canAccessRoute(org,'/org/permission-audit-logs'),true);
 assert.equal(canAccessRoute(org,'/admin/permission-audit-logs'),false);
 assert.equal(canAccessRoute(platform,'/admin/permission-audit-logs'),true);
 assert.equal(canAccessRoute(platform,'/org/permission-audit-logs'),false);
 assert.equal(canAccessRoute(user('teacher',['course.read','audit.read']),'/org/courses'),false);
 assert.equal(canAccessRoute(user('student',['course.read']),'/org/courses'),false);
 assert.equal(canAccessRoute(platform,'/admin/unregistered'),false);
 assert.equal(homeForRole('student'),'/org/desktop-required');
});
test('menu visibility is derived from same policy as direct route and removes empty groups',()=>{
 const org=user('org_admin',['course.read']);
 const nav=[{title:'课程',items:[{to:'/org/accounts'},{to:'/org/courses'}]},{title:'安全',items:[{to:'/org/permission-audit-logs'}]}];
 assert.deepEqual(filteredNav(org,nav),[{title:'课程',items:[{to:'/org/courses'}]}]);
});
test('read-only org course never exposes ownership-changing actions and official courses remain immutable',()=>{
 const reader=user('org_admin',['course.read']);
 const editor=user('org_admin',['course.read','course.manage']);
 assert.equal(canEditCourse(reader,{source:'school',org_id:42},'org'),false);
 assert.equal(canDuplicateCourse(reader,'org'),false);
 assert.equal(canEditCourse(editor,{source:'school',org_id:42},'org'),true);
 assert.equal(canEditCourse(editor,{source:'school',org_id:99},'org'),false);
 assert.equal(canEditCourse(editor,{source:'official',org_id:null},'org'),false);
 assert.equal(canDuplicateCourse(editor,'org'),true);
});
test('机构作业监督入口仅面向持有 assignment.read 的机构管理员',()=>{
 assert.equal(canAccessRoute(user('org_admin',['assignment.read']),'/org/assignments'),true);
 assert.equal(canAccessRoute(user('org_admin',[]),'/org/assignments'),false);
 for(const role of ['student','teacher','platform_admin'])assert.equal(canAccessRoute(user(role,['assignment.read']),'/org/assignments'),false);
});
test('removed parent product routes remain denied even with legacy role permissions; institution safety and inbox stay',()=>{
 const org=user('org_admin',['org.read','guardian.read','guardian.manage','notify.manage','student_protection.read','privacy.review','safety_report.review_org','public_share.review']);
 const platform=user('platform_admin',['platform.manage','guardian.read','report.read','notify.manage','billing.manage','ai.manage','operations.read']);
 for(const [actor,routes] of [[org,['/guardian','/org/guardian-links','/org/mp-notify']],[platform,['/guardian','/admin/guardian-links','/admin/mp-visitors','/admin/wechat-mini']]]){
  for(const route of routes)assert.equal(canAccessRoute(actor,route),false,route);
  assert.deepEqual(filteredNav(actor,[{title:'retired',items:routes.map(to=>({to}))}]),[]);
 }
 for(const route of ['/org/student-protection','/org/privacy-requests','/org/safety-reports','/org/public-shares','/org/inbox'])assert.equal(canAccessRoute(org,route),true,route);
 assert.equal(canAccessRoute(platform,'/admin/inbox'),true);
 assert.deepEqual(normalizeSessionUser({user:org,capabilities:org.capabilities}).capabilities.filter(x=>x.startsWith('guardian.')),[]);
});
