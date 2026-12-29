// 作业：冻结下发名单，提交精确作品版本，点评与学习档案只读真实历史。
import {row,rows,run,tx,insertRow,updateRow,now} from '../db.js';
import {guard} from '../auth.js';
import {HttpError} from '../crud.js';
import {auditAction} from '../permissions.js';
import {readRevisionFiles} from './works.js';

const base='/api/org/assignments';
const states=['draft','published','closed'];
const bad=(message,code='invalid_input')=>{throw new HttpError(400,message,code);};
const forbidden=(message='无权访问该资源')=>{throw new HttpError(403,message,'forbidden');};
const missing=(message='作业不存在')=>{throw new HttpError(404,message,'not_found');};
const conflict=(message='当前状态不允许此操作',code='invalid_state')=>{throw new HttpError(409,message,code);};
const idInput=(v,label='编号')=>{
  if(!Number.isSafeInteger(v)||v<1)bad(label+'不合法');
  return v;
};
const urlId=(v,label='编号')=>{
  if(typeof v!=='string'||!(/^[1-9][0-9]*$/).test(v))bad(label+'不合法');
  return idInput(Number(v),label);
};
const textField=(v,label,max,required=true)=>{
  if(v===undefined&&!required)return '';
  if(typeof v!=='string'||v.length>max||required&&!v.trim())bad(label+'不能为空或超过 '+max+' 字');
  return v.trim();
};
const deadline=v=>{
  if(v===null||v===undefined||v==='')return null;
  if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(v))bad('截止时间必须是UTC ISO时间','invalid_deadline');
  const d=new Date(v);if(!Number.isFinite(d.getTime()))bad('截止时间不合法','invalid_deadline');
  const expected=v.includes('.')?v:v.replace('Z','.000Z');
  if(d.toISOString()!==expected)bad('截止时间不合法','invalid_deadline');
  return d.toISOString();
};
const paging=(q={},fallback=50)=>{
  const parse=(v,def)=>v===undefined?def:urlId(v,'分页参数');
  const page=parse(q.page,1),page_size=Math.min(100,parse(q.page_size,fallback));
  const offset=(page-1)*page_size;if(!Number.isSafeInteger(offset))bad('分页参数不合法');
  return {page,page_size,offset};
};

export default async function assignmentRoutes(app,{db,cloudDir}){
  const read=guard(db,['student','teacher','org_admin'],'assignment.read');
  const manage=guard(db,['teacher'],'assignment.manage');
  const review=guard(db,['teacher'],'assignment.review');
  const submit=guard(db,['student'],'assignment.submit');
  const learning=guard(db,['student'],'learning.read');
  const org=req=>req.user.org_id;
  const activeMember=(a,student)=>Boolean(row(db,`SELECT 1 ok FROM class_members cm
    JOIN users u ON u.id=cm.user_id AND u.org_id=? AND u.role='student' AND u.status='active'
    WHERE cm.class_id=? AND cm.user_id=?`,[a.org_id,a.class_id,student]));
  const classFor=(req,id)=>{
    const c=row(db,'SELECT * FROM classes WHERE id=? AND org_id=?',[id,org(req)]);
    if(!c)missing('班级不存在');
    if(req.user.role==='teacher'&&c.teacher_id!==req.user.id)forbidden('只能操作本人任教班级');
    return c;
  };
  const ensureActive=a=>{if(a.class_status!=='active')conflict('已归档班级的作业只能查看','class_archived');};
  const recipient=(a,uid)=>row(db,'SELECT * FROM assignment_recipients WHERE assignment_id=? AND org_id=? AND student_id=?',[a.id,a.org_id,uid]);
  const selectBase=`FROM assignments a JOIN classes c ON c.id=a.class_id AND c.org_id=a.org_id
    LEFT JOIN lessons l ON l.id=a.lesson_id`;
  const select=`SELECT a.*,c.name class_name,c.status class_status,c.teacher_id,l.title lesson_title ${selectBase}`;
  const load=(req,id)=>{
    const a=row(db,select+' WHERE a.id=? AND a.org_id=?',[id,org(req)]);
    if(!a)missing();
    if(req.user.role==='teacher'&&a.teacher_id!==req.user.id)forbidden('只能访问本人任教班级作业');
    if(req.user.role==='student'&&(!recipient(a,req.user.id)||a.status==='draft'))forbidden('此作业未向你下发');
    return a;
  };
  const latestSelect=`SELECT s.* FROM assignment_submissions s WHERE s.recipient_id=? AND s.org_id=? ORDER BY s.attempt_no DESC`;
  const attemptDto=s=>s?{id:s.id,assignment_id:s.assignment_id,recipient_id:s.recipient_id,student_id:s.student_id,
    attempt_no:s.attempt_no,work_id:s.work_id,work_revision_id:s.work_revision_id,work_title:s.work_title,note:s.note,
    status:s.status,submitted_at:s.submitted_at,late:Boolean(s.late),feedback:s.feedback,
    reviewed_by:s.reviewed_by,reviewed_at:s.reviewed_at,revision:s.revision}:null;
  const attemptsFor=r=>rows(db,latestSelect,[r.id,r.org_id]);
  const latestFor=r=>row(db,latestSelect+' LIMIT 1',[r.id,r.org_id]);
  const canSubmit=(a,r,s)=>a.status==='published'&&a.class_status==='active'&&activeMember(a,r.student_id)&&(!s||s.status==='returned');
  const canReview=(a,r,s)=>a.status!=='draft'&&a.class_status==='active'&&activeMember(a,r.student_id)&&s?.status==='submitted';
  const recipientDto=(a,r,{teacher=false}={})=>{
    const hist=attemptsFor(r),latest=hist[0];
    return {recipient_id:r.id,student_id:r.student_id,...(teacher?{student_name:r.student_name}:{}),assigned_at:r.assigned_at,
      status:latest?.status||'pending',latest_submission:attemptDto(latest),submissions:hist.map(attemptDto),
      ...(teacher?{can_review:canReview(a,r,latest)}:{can_submit:canSubmit(a,r,latest)})};
  };
  const blankCounts=()=>({assigned:0,submitted:0,returned:0,reviewed:0,pending:0});
  const countsFor=(where,params)=>{
    const output=blankCounts();
    const list=rows(db,`SELECT COALESCE(s.status,'pending') state,COUNT(*) n FROM assignment_recipients r
      LEFT JOIN assignment_submissions s ON s.id=(SELECT q.id FROM assignment_submissions q
        WHERE q.recipient_id=r.id AND q.org_id=r.org_id ORDER BY q.attempt_no DESC LIMIT 1)
      WHERE ${where} GROUP BY COALESCE(s.status,'pending')`,params);
    for(const x of list){if(Object.hasOwn(output,x.state)){output[x.state]=Number(x.n);output.assigned+=Number(x.n);}}
    return output;
  };
  const assignmentDto=(req,a)=>{
    const {id,org_id,class_id,class_name,class_status,meeting_id,lesson_id,lesson_title,title,instructions,status,due_at,revision,created_at,published_at,closed_at,updated_at}=a;
    const dto={id,org_id,class_id,class_name,class_status,meeting_id,lesson_id,lesson_title,title,status,due_at,revision,created_at,published_at,closed_at,updated_at};
    if(req.user.role!=='org_admin')dto.instructions=instructions;
    if(req.user.role==='student'){
      const r=recipient(a,req.user.id);
      if(!r)forbidden('此作业未向你下发');
      dto.my_recipient=recipientDto(a,r);
    }else dto.counts=countsFor('r.assignment_id=? AND r.org_id=?',[a.id,a.org_id]);
    return dto;
  };
  const classScopeFor=(req,b)=>{
    let meeting=null;
    if(b.meeting_id!==null&&b.meeting_id!==undefined){
      meeting=row(db,'SELECT * FROM meetings WHERE id=? AND org_id=?',[idInput(b.meeting_id,'课堂编号'),org(req)]);
      if(!meeting)missing('课堂不存在');
      if(b.class_id!==undefined&&b.class_id!==meeting.class_id)forbidden('课堂与班级不符');
      if(b.lesson_id!==undefined&&b.lesson_id!==meeting.lesson_id)forbidden('课堂与课时不符');
    }
    const c=classFor(req,meeting?.class_id??idInput(b.class_id,'班级编号'));
    if(c.status!=='active')conflict('不能为归档班级下发作业','class_archived');
    const lessonId=meeting?meeting.lesson_id:(b.lesson_id===null||b.lesson_id===undefined?null:idInput(b.lesson_id,'课时编号'));
    if(lessonId!==null){
      const l=row(db,`SELECT l.id,l.status,s.source,s.org_id,s.status course_status,s.plaza_status
        FROM lessons l JOIN course_series s ON s.id=l.series_id WHERE l.id=?`,[lessonId]);
      // 下发内容只可引用学生实际可见的课时。
      if(!l||l.status!=='published'||l.course_status!=='published'||!(l.source==='official'||l.source==='school'&&l.org_id===org(req)||['school','plaza'].includes(l.source)&&l.plaza_status==='approved'))forbidden('该课时对本班不可见');
    }
    return {class_id:c.id,meeting_id:meeting?.id??null,lesson_id:lessonId};
  };
  const checkRev=(a,b)=>{
    idInput(b.revision,'版本号');
    if(b.revision!==a.revision)conflict('作业或提交已有更新，请刷新重试','stale_revision');
  };
  const audit=(req,a,action,detail={})=>auditAction(db,req,{action,target_type:'assignment',target_id:a.id,org_id:a.org_id,detail});
  const assignmentQuery=(req,q)=>{
    const clauses=['a.org_id=?'],params=[org(req)];
    if(req.user.role==='teacher'){clauses.push('c.teacher_id=?');params.push(req.user.id);}
    if(req.user.role==='student'){clauses.push("a.status<>'draft' AND EXISTS(SELECT 1 FROM assignment_recipients r WHERE r.assignment_id=a.id AND r.org_id=a.org_id AND r.student_id=?)");params.push(req.user.id);}
    if(q.status!==undefined&&q.status!=='all'){if(!states.includes(q.status))bad('作业状态不合法');clauses.push('a.status=?');params.push(q.status);}
    if(q.class_id!==undefined&&q.class_id!=='all'){
      const id=urlId(q.class_id,'班级编号');classFor(req,id);clauses.push('a.class_id=?');params.push(id);
    }
    return {where:' WHERE '+clauses.join(' AND '),params};
  };
  app.get(base,{preHandler:read},async req=>{
    const {page,page_size,offset}=paging(req.query),{where,params}=assignmentQuery(req,req.query||{});
    const total=Number(row(db,'SELECT COUNT(*) n '+selectBase+where,params).n);
    const data=rows(db,select+where+' ORDER BY COALESCE(a.published_at,a.created_at) DESC,a.id DESC LIMIT ? OFFSET ?',[...params,page_size,offset]).map(a=>assignmentDto(req,a));
    return {data,total,page,page_size};
  });
  app.get(base+'/:id',{preHandler:read},async req=>({data:assignmentDto(req,load(req,urlId(req.params.id,'作业编号')))}));

  app.post(base,{preHandler:manage},async(req,reply)=>{
    const b=req.body||{};
    const result=tx(db,()=>{
      const scope=classScopeFor(req,b);
      const id=insertRow(db,'assignments',{org_id:org(req),...scope,created_by:req.user.id,title:textField(b.title,'标题',120),
        instructions:textField(b.instructions,'作业说明',12000),due_at:deadline(b.due_at),created_at:now(),updated_at:now()});
      const a=load(req,id);audit(req,a,'assignment.create',{class_id:a.class_id,meeting_id:a.meeting_id});return assignmentDto(req,a);
    });
    return reply.code(201).send({data:result});
  });
  app.put(base+'/:id',{preHandler:manage},async req=>tx(db,()=>{
    const a=load(req,urlId(req.params.id,'作业编号')),b=req.body||{};checkRev(a,b);ensureActive(a);
    if(a.status!=='draft')conflict('已发布的作业内容不能修改');
    for(const field of ['class_id','lesson_id','meeting_id'])if(b[field]!==undefined&&b[field]!==a[field])conflict('作业的班级、课时、课堂不可更改');
    const patch={revision:a.revision+1,updated_at:now()};
    if(b.title!==undefined)patch.title=textField(b.title,'标题',120);
    if(b.instructions!==undefined)patch.instructions=textField(b.instructions,'作业说明',12000);
    if(b.due_at!==undefined)patch.due_at=deadline(b.due_at);
    updateRow(db,'assignments',a.id,patch);audit(req,a,'assignment.update',{revision:patch.revision});
    return {data:assignmentDto(req,load(req,a.id))};
  }));
  app.post(base+'/:id/publish',{preHandler:manage},async req=>tx(db,()=>{
    const a=load(req,urlId(req.params.id,'作业编号')),b=req.body||{};checkRev(a,b);ensureActive(a);
    if(a.status!=='draft')conflict('作业已下发或关闭');
    // Revalidate course visibility and authorization at publication, not only during draft creation.
    classScopeFor(req,{class_id:a.class_id,meeting_id:a.meeting_id,lesson_id:a.lesson_id});
    const members=rows(db,`SELECT u.id FROM class_members cm JOIN users u ON u.id=cm.user_id
      WHERE cm.class_id=? AND u.org_id=? AND u.role='student' AND u.status='active'`,[a.class_id,a.org_id]);
    if(!members.length)conflict('班级暂无有效学员','empty_class');
    const timestamp=now();
    for(const m of members)insertRow(db,'assignment_recipients',{assignment_id:a.id,org_id:a.org_id,student_id:m.id,assigned_at:timestamp});
    updateRow(db,'assignments',a.id,{status:'published',published_at:timestamp,updated_at:timestamp,revision:a.revision+1});
    audit(req,a,'assignment.publish',{recipient_count:members.length,revision:a.revision+1});
    return {data:assignmentDto(req,load(req,a.id))};
  }));
  app.post(base+'/:id/close',{preHandler:manage},async req=>tx(db,()=>{
    const a=load(req,urlId(req.params.id,'作业编号')),b=req.body||{};checkRev(a,b);ensureActive(a);
    if(a.status!=='published')conflict('只能关闭已发布的作业');
    updateRow(db,'assignments',a.id,{status:'closed',closed_at:now(),updated_at:now(),revision:a.revision+1});
    audit(req,a,'assignment.close',{revision:a.revision+1});return {data:assignmentDto(req,load(req,a.id))};
  }));

  app.get(base+'/:id/submissions',{preHandler:review},async req=>{
    const a=load(req,urlId(req.params.id,'作业编号')),{page,page_size,offset}=paging(req.query);
    const from=`FROM assignment_recipients r JOIN users u ON u.id=r.student_id AND u.org_id=r.org_id AND u.role='student' AND u.status='active'
      JOIN class_members cm ON cm.class_id=? AND cm.user_id=r.student_id WHERE r.assignment_id=? AND r.org_id=?`;
    const params=[a.class_id,a.id,a.org_id];
    const total=Number(row(db,'SELECT COUNT(*) n '+from,params).n);
    const data=rows(db,'SELECT r.*,u.name student_name '+from+' ORDER BY r.id LIMIT ? OFFSET ?',[...params,page_size,offset]).map(r=>recipientDto(a,r,{teacher:true}));
    return {data,total,page,page_size};
  });
  app.post(base+'/:id/submissions',{preHandler:submit},async(req,reply)=>{
    const b=req.body||{},requestId=b.request_id;
    if(typeof requestId!=='string'||!/^[A-Za-z0-9._:-]{1,120}$/.test(requestId))bad('提交请求编号不合法','invalid_request_id');
    const workId=idInput(b.work_id,'作品编号'),revisionId=idInput(b.work_revision_id,'作品版本编号'),note=textField(b.note,'提交说明',2000,false);
    const result=tx(db,()=>{
      const a=load(req,urlId(req.params.id,'作业编号')),r=recipient(a,req.user.id);
      const previous=row(db,'SELECT * FROM assignment_submissions WHERE recipient_id=? AND org_id=? AND request_id=?',[r.id,r.org_id,requestId]);
      if(previous){
        if(previous.work_id!==workId||previous.work_revision_id!==revisionId||previous.note!==note)conflict('同一请求编号不能用于不同提交','request_conflict');
        return {created:false,data:attemptDto(previous)};
      }
      if(!activeMember(a,req.user.id))forbidden('已不属于该班级，不能新增作业提交');
      ensureActive(a);
      if(a.status!=='published')conflict('该作业未发布或已关闭');
      const latest=latestFor(r);
      if(latest&&latest.status!=='returned')conflict('已有待点评或已点评提交，不能覆盖');
      const w=row(db,'SELECT * FROM works WHERE id=? AND org_id=?',[workId,a.org_id]);
      if(!w)missing('作品不存在');
      if(w.user_id!==req.user.id)forbidden('只能提交自己的作品');
      if(w.status==='taken_down')conflict('下架作品不能提交','work_taken_down');
      if(w.class_id!==null&&w.class_id!==a.class_id||a.meeting_id!==null&&w.meeting_id!==null&&a.meeting_id!==w.meeting_id)forbidden('作品不属于该作业的班级或课堂');
      const revision=row(db,'SELECT * FROM work_revisions WHERE id=? AND work_id=?',[revisionId,w.id]);
      if(!revision)bad('作品版本不存在或不属于该作品','invalid_work_revision');
      readRevisionFiles(cloudDir,revision,{requireIntact:true});
      const timestamp=now(),late=Boolean(a.due_at&&Date.now()>Date.parse(a.due_at));
      const id=insertRow(db,'assignment_submissions',{recipient_id:r.id,org_id:a.org_id,assignment_id:a.id,student_id:req.user.id,
        attempt_no:(latest?.attempt_no||0)+1,request_id:requestId,work_id:w.id,work_revision_id:revision.id,work_title:w.title,
        note,late,submitted_at:timestamp});
      audit(req,a,'assignment.submit',{submission_id:id,work_id:w.id,work_revision_id:revision.id,attempt_no:(latest?.attempt_no||0)+1});
      return {created:true,data:attemptDto(row(db,'SELECT * FROM assignment_submissions WHERE id=?',[id]))};
    });
    return reply.code(result.created?201:200).send({data:result.data});
  });
  function loadSubmission(req,a,id){
    const s=row(db,`SELECT s.* FROM assignment_submissions s
      JOIN assignment_recipients r ON r.id=s.recipient_id AND r.org_id=s.org_id AND r.assignment_id=s.assignment_id AND r.student_id=s.student_id
      WHERE s.id=? AND s.assignment_id=? AND s.org_id=?`,[id,a.id,a.org_id]);
    if(!s)missing('提交记录不存在');
    if(req.user.role==='student'&&s.student_id!==req.user.id)forbidden('只可访问本人提交');
    if(req.user.role==='teacher'&&!activeMember(a,s.student_id))forbidden('只能查看本人班级当前学员的提交');
    return s;
  }
  app.put(base+'/:id/submissions/:sid/review',{preHandler:review},async req=>tx(db,()=>{
    const a=load(req,urlId(req.params.id,'作业编号')),b=req.body||{},s=loadSubmission(req,a,urlId(req.params.sid,'提交编号'));
    checkRev(s,b);ensureActive(a);
    if(!['returned','reviewed'].includes(b.status))bad('点评状态不合法');
    if(a.status==='draft'||a.status==='closed'&&b.status==='returned')conflict('作业已关闭，不能再退回重交');
    const latest=latestFor({id:s.recipient_id,org_id:s.org_id});
    if(latest?.id!==s.id||s.status!=='submitted')conflict('仅可点评最新且待点评的提交');
    const feedback=textField(b.feedback,'点评反馈',4000);
    updateRow(db,'assignment_submissions',s.id,{status:b.status,feedback,reviewed_by:req.user.id,reviewed_at:now(),revision:s.revision+1});
    audit(req,a,'assignment.review',{submission_id:s.id,outcome:b.status,revision:s.revision+1});
    return {data:attemptDto(row(db,'SELECT * FROM assignment_submissions WHERE id=?',[s.id]))};
  }));
  const readSubmission=guard(db,['teacher','student'],'assignment.read');
  app.get(base+'/:id/submissions/:sid/files',{preHandler:readSubmission},async req=>{
    const a=load(req,urlId(req.params.id,'作业编号')),s=loadSubmission(req,a,urlId(req.params.sid,'提交编号'));
    const v=row(db,`SELECT v.* FROM work_revisions v JOIN works w ON w.id=v.work_id
      WHERE v.id=? AND v.work_id=? AND w.org_id=? AND w.user_id=?`,[s.work_revision_id,s.work_id,a.org_id,s.student_id]);
    if(!v)conflict('提交的原始快照不可用','snapshot_unavailable');
    return {data:readRevisionFiles(cloudDir,v,{requireIntact:true})};
  });
  app.get('/api/org/learning/me',{preHandler:learning},async req=>{
    const {page,page_size,offset}=paging(req.query,30),orgId=org(req),uid=req.user.id;
    const attendeeFrom=`FROM meeting_members mm JOIN meetings m ON m.id=mm.meeting_id AND m.org_id=?
      LEFT JOIN classes c ON c.id=m.class_id AND c.org_id=m.org_id LEFT JOIN lessons l ON l.id=m.lesson_id
      WHERE mm.user_id=?`;
    const params=[orgId,uid];
    const attended=Number(row(db,'SELECT COUNT(*) n '+attendeeFrom,params).n);
    const ai=Number(row(db,'SELECT COUNT(*) n FROM usage_records WHERE org_id=? AND user_id=? AND meeting_id IS NOT NULL',params).n);
    const attendance=rows(db,`SELECT m.id meeting_id,m.class_id,c.name class_name,m.lesson_id,l.title lesson_title,m.title,m.state,mm.joined_at,m.started_at,m.ended_at,
      (SELECT COUNT(*) FROM usage_records u WHERE u.meeting_id=m.id AND u.org_id=m.org_id AND u.user_id=mm.user_id) ai_calls
      ${attendeeFrom} ORDER BY mm.joined_at DESC,m.id DESC LIMIT ? OFFSET ?`,[...params,page_size,offset]);
    const counts=countsFor('r.org_id=? AND r.student_id=?',params);
    const {where,params:ap}=assignmentQuery(req,{}),assignments=rows(db,select+where+' ORDER BY a.published_at DESC,a.id DESC LIMIT ? OFFSET ?',[...ap,page_size,offset]).map(a=>assignmentDto(req,a));
    return {data:{summary:{attended_meetings:attended,ai_calls:ai,...counts},attendance,assignments,total:Math.max(attended,counts.assigned),page,page_size}};
  });
}
