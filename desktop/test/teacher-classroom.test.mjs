
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {classroomAccess,activeClasses,publishedCourses,publishedLessons,buildStartPayload,buildCapPayload,normalizeAttendance,openClassroom,lessonSelection,loadPublishedCourses} from '../src/pages/teacher-classroom.mjs';
const session={user:{id:8,role:'teacher',status:'active',org_id:10},org:{id:10,status:'active'},capabilities:['class.read','course.read','meeting.read','meeting.manage']};
const cls={id:1,org_id:10,teacher_id:8,status:'active',name:'A班',phone:'不得传递'};
const course={id:2,org_id:10,source:'school',status:'published',title:'校本课程'};
const lesson={id:3,series_id:2,status:'published',title:'第一课',note:'私人备注'};
test('教师权限与课程/班级选项按当前账号、已发布和状态收敛',()=>{
 assert.deepEqual(classroomAccess(session),{read:true,manage:true});
 assert.deepEqual(classroomAccess({...session,user:{...session.user,role:'student'}}),{read:false,manage:false});
 assert.equal(classroomAccess({...session,capabilities:['class.read','course.read','meeting.read']}).manage,false);
 const list=activeClasses([cls,{...cls,id:4,teacher_id:9},{...cls,id:5,org_id:11},{...cls,id:6,status:'archived'}],session);
 assert.equal(list.length,1);assert.equal(list[0].phone,undefined);
 assert.deepEqual(publishedCourses([course,{...course,id:4,status:'draft'},{...course,id:5,org_id:11},{...course,id:6,org_id:11,plaza_status:'approved'},{...course,id:7,source:'official',org_id:null}],session).map(x=>x.id),[2,6,7]);
 assert.deepEqual(publishedLessons([{...lesson,id:4,status:'archived'},lesson,{...lesson,id:5,series_id:4}],course.id).map(x=>x.id),[3]);
 assert.equal(publishedLessons([lesson],2)[0].note,undefined);
 assert.deepEqual(lessonSelection({class_id:1,courseId:'2',lesson_id:3,meeting_id:4}),{classId:'1',courseId:'2',lessonId:'3',meetingId:'4'});
});
test('开课及额度只接受本班已发布课时、1至100整数，额度更新必须有版本',()=>{
 assert.deepEqual(buildStartPayload({session,cls,course,lesson,title:'  课堂  ',cap:'5'}),{class_id:1,lesson_id:3,title:'课堂',cap_per_student:5});
 for(const cap of ['0','101','1.5','1e2','',null])assert.throws(()=>buildStartPayload({session,cls,course,lesson,title:'课堂',cap}),/1.*100/);
 assert.throws(()=>buildStartPayload({session,cls:{...cls,teacher_id:9},course,lesson,title:'课堂',cap:5}),/班级/);
 assert.throws(()=>buildStartPayload({session,cls,course,lesson:{...lesson,status:'draft'},title:'课堂',cap:5}),/课时/);
 assert.throws(()=>buildStartPayload({session,cls,course,lesson,title:'',cap:5}),/标题/);
 const a={meeting_id:11,state:'live',revision:3,cap_per_student:5};
 assert.deepEqual(buildCapPayload(a,'12'),{cap_per_student:12,revision:3});
 assert.throws(()=>buildCapPayload({...a,state:'ended'},8),/课堂/);
 assert.throws(()=>buildCapPayload({...a,revision:null},8),/状态/);
});
test('已开课必须读取真实当前课堂后拦截，不发送第二个开课 POST',async()=>{
 const payload={class_id:1,lesson_id:3,title:'课堂',cap_per_student:5};
 let calls=[];const existing={id:11,class_id:1,state:'live',title:'仍在上课',join_code:'123456'};
 let reply=await openClassroom(async(path,opts)=>{calls.push([path,opts]);return {data:[existing]};},payload);
 assert.equal(reply.kind,'existing');assert.equal(reply.meeting.id,11);assert.equal(calls.length,1);
 calls=[];reply=await openClassroom(async(path,opts)=>{calls.push([path,opts]);return path.includes('?')?{data:[]}:{data:existing};},payload);
 assert.equal(reply.kind,'created');assert.equal(calls.length,2);assert.deepEqual(calls[1][1],{method:'POST',body:payload});
 let allow=true;calls=[];await assert.rejects(openClassroom(async(path)=>{calls.push(path);allow=false;return {data:[]};},payload,()=>allow),/已取消/);assert.equal(calls.length,1);
});
test('签到视图只保留服务端课堂名单与次数字段，不泄露手机号、财务、私人备注',()=>{
 const a=normalizeAttendance({meeting_id:11,class_id:1,state:'live',revision:2,cap_per_student:4,current_roster_count:2,joined_count:2,current_joined_count:1,expected_scope:'current_roster',members:[{user_id:22,name:'小明',status:'active',in_current_roster:true,joined_at:'2026-12-29 10:00:00',used:1,cap:4,remaining:3,phone:'sensitive',balance_points:999},{user_id:23,name:'历史学员',in_current_roster:false,joined_at:'2026-12-29 10:00:00',used:4,cap:4,remaining:0}],private:'secret'});
 assert.equal(a.members[0].remaining,3);assert.equal(a.members[1].in_current_roster,false);assert.equal(a.members[0].phone,undefined);assert.equal(a.private,undefined);
 assert.equal(a.current_joined_count,1);
});
test('课程分页真实读取多页并过滤未发布内容',async()=>{
 let calls=0;
 const list=await loadPublishedCourses(async()=>{calls++;return {total:101,data:calls===1?Array.from({length:100},(_,i)=>({...course,id:i+1,status:i===99?'draft':'published'})):[{...course,id:101}]};},session);
 assert.equal(calls,2);assert.equal(list.length,100);assert.equal(list.at(-1).id,101);
});

test('开课竞争返回 class_in_meeting 时重新查询已存在课堂而非重试 POST',async()=>{
 let attempted=0,reads=0;
 const live={id:14,class_id:1,state:'live',title:'并行已创建',join_code:'888888'};
 const r=await openClassroom(async(p,opts)=>{
   if(opts?.method==='POST'){attempted++;const e=new Error('正在开课');e.status=409;e.code='class_in_meeting';throw e;}
   reads++;return {data:reads===1?[]:[live]};
 },{class_id:1,lesson_id:3,title:'并行课堂',cap_per_student:6});
 assert.equal(r.kind,'existing');assert.equal(r.meeting.id,14);assert.equal(attempted,1);assert.equal(reads,2);
});
test('独立课堂组件可构建和渲染，教师有开课表单而学生不能进入',async()=>{
 const {build}=await import('esbuild');
 const {createRequire}=await import('node:module');
 const {runInNewContext}=await import('node:vm');
 const require=createRequire(import.meta.url);
 const React=require('react'),{renderToStaticMarkup}=require('react-dom/server');
 const {outputFiles}=await build({entryPoints:[fileURLToPath(new URL('../src/pages/TeacherClassroom.jsx',import.meta.url))],bundle:true,format:'cjs',platform:'node',write:false,loader:{'.css':'empty'},external:['react','react-dom']});
 const holder={exports:{}};
 runInNewContext(outputFiles[0].text,{module:holder,exports:holder.exports,require,console});
 const TeacherClassroom=holder.exports.default;
 const allowed=renderToStaticMarkup(React.createElement(TeacherClassroom,{session,initialSelection:{classId:1}}));
 assert.match(allowed,/课堂管理/);assert.match(allowed,/任教班级/);assert.match(allowed,/确认开课/);assert.match(allowed,/学员/);
 const denied=renderToStaticMarkup(React.createElement(TeacherClassroom,{session:{...session,user:{...session.user,role:'student'}}}));
 assert.match(denied,/未开通教师课堂权限/);assert.doesNotMatch(denied,/确认开课/);
 const readOnly=renderToStaticMarkup(React.createElement(TeacherClassroom,{session:{...session,capabilities:['class.read','course.read','meeting.read']}}));
 assert.match(readOnly,/只能查看课堂记录/);assert.doesNotMatch(readOnly,/确认开课/);
});
