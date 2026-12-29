import test from 'node:test';
import assert from 'node:assert/strict';
import {studentAssignmentAccess,normalizeAssignment,eligibleWorks,normalizeRevisions,normalizeSnapshot,normalizeLearning,submissionPayload,submissionKey} from '../src/pages/student-assignments.mjs';
const session={epoch:3,user:{id:7,role:'student',org_id:9,status:'active'},org:{id:9,status:'active'},capabilities:['assignment.read','assignment.submit','learning.read','class.read','work.read']};
const submission={id:22,assignment_id:10,recipient_id:11,student_id:7,attempt_no:1,work_id:33,work_revision_id:44,work_title:'作品',status:'returned',late:1,note:'学生说明',feedback:'请修改',reviewed_at:'2026-12-29T00:00:00Z',submitted_at:'2026-12-28T00:00:00Z',revision:2};
const assignment={id:10,org_id:9,class_id:12,class_status:'active',class_name:'班级',meeting_id:13,lesson_id:15,lesson_title:'本课',title:'练习',instructions:'请完成',status:'published',due_at:'2026-12-27T00:00:00Z',revision:1,my_recipient:{recipient_id:11,student_id:7,assigned_at:'2026-12-26T00:00:00Z',status:'returned',can_submit:true,latest_submission:submission,submissions:[submission]}};
test('仅正常机构学生使用服务端权限，handoff、权限缩减及他角色都拒绝',()=>{
 assert.deepEqual(studentAssignmentAccess(session),{read:true,submit:true,learning:true});
 assert.deepEqual(studentAssignmentAccess({...session,capabilities:['assignment.read','assignment.submit','learning.read','work.read']}),{read:false,submit:false,learning:false});
 assert.deepEqual(studentAssignmentAccess({...session,user:{...session.user,role:'teacher'}}),{read:false,submit:false,learning:false});
 assert.deepEqual(studentAssignmentAccess({...session,capabilities:['assignment.read','class.read','learning.read']}),{read:true,submit:false,learning:true});
});
test('只展示本人历史尝试及服务端 can_submit；截止不自行禁止迟交',()=>{
 const a=normalizeAssignment(assignment,session);assert.equal(a.recipient.canSubmit,true);assert.equal(a.recipient.attempts[0].late,true);assert.equal(a.recipient.attempts[0].feedback,'请修改');
 assert.equal(normalizeAssignment({...assignment,status:'closed',my_recipient:{...assignment.my_recipient,can_submit:false}},session).recipient.canSubmit,false);
 assert.throws(()=>normalizeAssignment({...assignment,my_recipient:{...assignment.my_recipient,latest_submission:{...submission,student_id:99}}},session));
 const a2=normalizeAssignment({...assignment,my_recipient:{...assignment.my_recipient,can_submit:false}},session);assert.equal(a2.recipient.canSubmit,false);
});
test('作品和版本显式归属：不列他人、他班、他课堂或未同步/下架作品',()=>{
 const a=normalizeAssignment(assignment,session);
 const work={id:33,user_id:7,org_id:9,status:'draft',title:'作品',class_id:null,meeting_id:null,current_revision:{id:44,number:1},can_edit:true};
 const rows=eligibleWorks({data:[work,{...work,id:34,class_id:12,meeting_id:13},{...work,id:35,class_id:99,meeting_id:13},{...work,id:36,class_id:12,meeting_id:99},{...work,id:37,user_id:8},{...work,id:38,status:'taken_down'},{...work,id:39,current_revision:null}]},session,a);
 assert.deepEqual(rows.map(x=>x.id),[33,34]);
 assert.deepEqual(normalizeRevisions({data:[{id:44,work_id:33,number:1},{id:45,work_id:34,number:1}]},33).map(x=>x.id),[44]);
 const p=submissionPayload(a,rows[0],{id:44,workId:33,number:1},'备注','request-fixture-abc');
 assert.deepEqual(p,{work_id:33,work_revision_id:44,note:'备注',request_id:'request-fixture-abc'});
 assert.throws(()=>submissionPayload(a,rows[0],{id:45,workId:34,number:1},'备注','request-fixture-abc'));
 assert.equal(submissionKey(a,rows[0],{id:44},'备注'),submissionKey(a,rows[0],{id:44},'备注'));
 assert.notEqual(submissionKey(a,rows[0],{id:44},'备注'),submissionKey(a,rows[0],{id:45},'备注'));
});
test('精确版本预览纯文字并校验快照身份；学习记录仅使用后端数值',()=>{
 const r=normalizeSnapshot({data:{revision:{id:44,work_id:33,number:2},files:[{path:'index.html',encoding:'base64',content:Buffer.from('<script>window.executed=true</script>').toString('base64'),size:40},{path:'photo.png',encoding:'base64',content:'aGVsbG8=',size:5}]}},{id:44,workId:33});
 assert.equal(r.files[0].text,'<script>window.executed=true</script>');assert.equal(r.files[1].text,null);
 assert.throws(()=>normalizeSnapshot({data:{revision:{id:45,work_id:33,number:3},files:[]}},{id:44,workId:33}));
 const learning=normalizeLearning({data:{summary:{attended_meetings:5,ai_calls:4,assigned:6,submitted:2,reviewed:1,returned:1,pending:2},attendance:[{meeting_id:13,class_id:12,class_name:'班',title:'课',state:'ended',joined_at:'2026-01-01',ai_calls:2}],assignments:[assignment],total:5,page:1,page_size:30}},session);
 assert.equal(learning.summary.attended_meetings,5);assert.equal(learning.summary.assigned,6);assert.equal(learning.attendance[0].aiCalls,2);assert.equal(learning.assignments.length,1);
});
