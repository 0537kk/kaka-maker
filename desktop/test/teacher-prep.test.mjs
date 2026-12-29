import test from 'node:test';
import assert from 'node:assert/strict';
import {teacherPrepAccess,teacherPrepSessionKey,visibleTeacherClasses,teachingWorks,teacherCourseQuery,lessonPrepPaths,newRequestGate,teacherClassQuery} from '../src/pages/teacher-prep.mjs';
const teacher={epoch:1,user:{id:5,role:'teacher',status:'active',org_id:12},org:{id:12,status:'active'},capabilities:['class.read','course.read','course.prepare','work.read','work.review']};
test('teacher prep uses verified role, org and explicit capabilities only',()=>{
 const caps=teacherPrepAccess(teacher);assert.equal(caps.classes,true);assert.equal(caps.courses,true);assert.equal(caps.prepare,true);assert.equal(caps.works,true);
 assert.equal(teacherPrepAccess({...teacher,user:{...teacher.user,role:'student'}}).classes,false);
 assert.equal(teacherPrepAccess({...teacher,org:{id:99,status:'active'}}).classes,false);
 assert.equal(teacherPrepAccess({...teacher,capabilities:['course.read']}).courses,true);assert.equal(teacherPrepAccess({...teacher,capabilities:['course.read']}).prepare,false);
 assert.equal(teacherPrepAccess({...teacher,capabilities:['class.read','work.read']}).works,false);
 assert.notEqual(teacherPrepSessionKey(teacher),teacherPrepSessionKey({...teacher,epoch:2}));
});
test('class and teaching work filters enforce own teacher and own org before display',()=>{
 const classes=visibleTeacherClasses(teacher,[{id:1,org_id:12,teacher_id:5},{id:2,org_id:12,teacher_id:9},{id:3,org_id:99,teacher_id:5},{id:'bad',org_id:12,teacher_id:5}]);
 assert.deepEqual(classes.map(c=>c.id),[1]);
 const works=[{id:1,org_id:12,class_id:1,user_id:9},{id:2,org_id:12,class_id:2,user_id:9},{id:3,org_id:99,class_id:1,user_id:9},{id:4,org_id:12,class_id:1,user_id:10}];
 assert.deepEqual(teachingWorks(teacher,classes[0],works).map(w=>w.id),[1,4]);
 assert.deepEqual(teachingWorks(teacher,{id:2,org_id:12,teacher_id:9},works),[]);
});
test('API queries encode filter values and never send identity overrides',()=>{
 const query=new URL(teacherCourseQuery({source:'plaza',q:'A&B',page:2}),'http://fixture.local');
 assert.equal(query.pathname,'/api/org/courses');assert.equal(query.searchParams.get('source'),'plaza');assert.equal(query.searchParams.get('q'),'A&B');assert.equal(query.searchParams.get('page'),'2');
 assert.equal(query.searchParams.has('teacher_id'),false);
 const classes=new URL(teacherClassQuery({status:'archived',q:'abc'}),'http://fixture.local');assert.equal(classes.searchParams.get('status'),'archived');
 const paths=lessonPrepPaths(20);assert.equal(paths.board,'/api/org/lessons/20/prompt-board');assert.equal(paths.override,'/api/org/lessons/20/override');assert.equal(paths.note,'/api/org/lessons/20/note');
 assert.throws(()=>lessonPrepPaths('../2'),/无效/);
});
test('latest-request gate rejects stale selection or closed-session response',()=>{
 const gate=newRequestGate(),first=gate.begin(),second=gate.begin();assert.equal(gate.isCurrent(first),false);assert.equal(gate.isCurrent(second),true);gate.invalidate();assert.equal(gate.isCurrent(second),false);
});
