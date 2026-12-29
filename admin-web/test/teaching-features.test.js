import test from 'node:test';
import assert from 'node:assert/strict';
import {canAccessRoute} from '../src/permissions.js';
import {teachingFeatureAccess,normalizeTeachingFeature,normalizeLegacyConnector,buildPlatformFeatureUpdate,buildOrgFeatureUpdate,featureStatus,teachingFeaturesPath,teachingFeaturePath,historyPath} from '../src/pages/teaching-features.js';
const admin={id:1,role:'platform_admin',status:'active',org_id:null,capabilities:['teaching_tools.manage']};
const org={id:3,role:'org_admin',status:'active',org_id:4,org:{id:4,status:'active'},capabilities:['teaching_tools.manage']};
const tool={key:'course_lesson_outline',type:'tool',name:'课程资料',description:'只读课时概要',enabled:false,revision:1,updated_at:null};
const skill={key:'storyboard_plan',type:'skill',name:'创作故事板',description:'纯文本指导',template:'写三幕故事；不执行命令',enabled:true,revision:2};
const orgTool={...tool,platform_enabled:true,enabled:false,student_enabled:false,effective_enabled:false,effective_student_enabled:false};
test('manager route requires explicit role/capability; only five fixed items and matching types',()=>{
 assert.equal(canAccessRoute(admin,'/admin/mcp-connectors'),true);
 assert.equal(canAccessRoute(org,'/org/teaching-tools'),true);
 assert.equal(canAccessRoute(org,'/admin/mcp-connectors'),false);
 assert.equal(canAccessRoute({...org,capabilities:['teaching_tools.use']},'/org/teaching-tools'),false);
 assert.equal(teachingFeatureAccess({...org,role:'student'},'org'),false);
 assert.equal(teachingFeatureAccess({...org,org:{id:9,status:'active'}},'org'),false);
 assert.ok(normalizeTeachingFeature(admin,'admin',tool));assert.equal(normalizeTeachingFeature(admin,'admin',{...tool,key:'arbitrary-stdio'}),null);
 assert.equal(normalizeTeachingFeature(admin,'admin',{...tool,type:'skill'}),null);
 assert.equal(normalizeTeachingFeature(admin,'admin',{...tool,enabled:undefined}),null);
 const normalized=normalizeTeachingFeature(admin,'admin',{...skill,command:'secret',endpoint:'secret'});assert.equal(normalized.template,skill.template);assert.equal(normalized.command,undefined);
});
test('platform updates require exact fixed key and revision, never endpoint or arbitrary command',()=>{
 const row=normalizeTeachingFeature(admin,'admin',tool);
 assert.deepEqual(buildPlatformFeatureUpdate(admin,row,true),{enabled:true,revision:1});
 assert.throws(()=>buildPlatformFeatureUpdate(org,row,true),/权限/);
 assert.throws(()=>buildPlatformFeatureUpdate(admin,{...row,key:'dangerous'},true));
 assert.equal(teachingFeaturesPath('admin'),'/admin/teaching-features');
 assert.equal(teachingFeaturePath('org','classroom_timer'),'/org/teaching-features/classroom_timer');
 assert.throws(()=>teachingFeaturePath('org','../bad'));
});
test('org authorization is platform-bounded; students need explicit approval; disabling revokes student',()=>{
 const row=normalizeTeachingFeature(org,'org',orgTool);
 assert.deepEqual(buildOrgFeatureUpdate(org,row,{enabled:true,studentEnabled:false}),{enabled:true,student_enabled:false,revision:1});
 assert.throws(()=>buildOrgFeatureUpdate(org,row,{enabled:true,studentEnabled:true}),/确认/);
 assert.deepEqual(buildOrgFeatureUpdate(org,row,{enabled:true,studentEnabled:true,confirmStudent:true}),{enabled:true,student_enabled:true,revision:1,confirm_student_use:true});
 assert.throws(()=>buildOrgFeatureUpdate(org,{...row,platformEnabled:false},{enabled:true,studentEnabled:false}),/平台/);
 const active=normalizeTeachingFeature(org,'org',{...orgTool,enabled:true,student_enabled:true,effective_enabled:true,effective_student_enabled:true});
 assert.deepEqual(buildOrgFeatureUpdate(org,active,{enabled:false,studentEnabled:true}),{enabled:false,student_enabled:false,revision:1});
 assert.equal(featureStatus(active,'org').label,'本机构已启用');
 const blocked=normalizeTeachingFeature(org,'org',{...orgTool,platform_enabled:false,enabled:true,student_enabled:true,effective_enabled:true,effective_student_enabled:true});
 assert.equal(blocked.effectiveEnabled,false);assert.equal(blocked.effectiveStudentEnabled,false);assert.equal(featureStatus(blocked,'org').label,'平台未开放');
});
test('legacy entries never become executable or editable, only server-masked history retained',()=>{
 const old=normalizeLegacyConnector(admin,{id:9,name:'旧连接',transport:'stdio',endpoint_hint:'已登记启动命令（已隐藏）',endpoint:'dangerous-raw-command',enabled:1,legacy:true});
 assert.equal(old.endpointHint,'已登记启动命令（已隐藏）');assert.equal(old.endpoint,undefined);assert.equal(old.enabled,false);assert.equal(old.legacy,true);
 assert.equal(normalizeLegacyConnector(org,{id:9,legacy:true}),null);
 assert.equal(historyPath(2),'/admin/mcp-connectors?page=2&page_size=50');
});
