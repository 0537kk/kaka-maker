export const SAFETY_ROOT='/api/org/safety-reports';
export const CATEGORIES={ai_safety:'AI 内容安全',privacy:'隐私与个人信息',community:'社区内容',bullying:'欺凌或骚扰',staff_behavior:'工作人员行为',classroom:'课堂学习',technical:'技术问题',other:'其他安全反馈'};
export const STATUSES={submitted:'已提交',handling:'处理中',replied:'已回复',closed:'已关闭'};
export const AUDIENCES={org_only:'仅机构管理员',org_and_class_teacher:'机构管理员和任课老师'};
export const SHAREABLE=new Set(['classroom','technical']);
export const validId=n=>Number.isSafeInteger(n)&&n>0;
export function safetyAccess(session){
 const role=session?.user?.role,caps=new Set(session?.capabilities||[]);
 const valid=Number.isSafeInteger(session?.epoch)&&session?.user?.status==='active'&&session?.org?.status==='active'&&session.user.org_id===session.org.id;
 const student=valid&&role==='student',handoff=student&&!caps.has('class.read');
 const create=student&&caps.has('safety_report.create'),own=student&&!handoff&&caps.has('safety_report.read_own');
 const teacher=valid&&role==='teacher'&&caps.has('class.read')&&caps.has('safety_report.review_class');
 return {create,own,teacher,handoff,allowed:Boolean(create||own||teacher)};
}
export const validPlain=v=>typeof v==='string'&&v.length<=500&&!/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff\p{Cs}]/u.test(v.replace(/\r\n/g,'\n'));
export function newSafetyRequestId(){const bytes=globalThis.crypto.getRandomValues(new Uint8Array(18));return 'report-'+[...bytes].map(n=>n.toString(16).padStart(2,'0')).join('');}
export function safeReport(v,detail=false,teacher=false){
 if(!v||!validId(v.id)||!validId(v.revision)||!Object.hasOwn(CATEGORIES,v.category)||!Object.hasOwn(AUDIENCES,v.audience)||!Object.hasOwn(STATUSES,v.status))return null;
 if(teacher&&(v.audience!=='org_and_class_teacher'||!SHAREABLE.has(v.category)||v.teacher_access_active!==true))return null;
 const dto={id:v.id,revision:v.revision,category:v.category,audience:v.audience,status:v.status,created_at:typeof v.created_at==='string'?v.created_at:'',updated_at:typeof v.updated_at==='string'?v.updated_at:'',class_name:typeof v.class_name==='string'?v.class_name.slice(0,120):null,class_id:validId(v.class_id)?v.class_id:null};
 if(teacher&&typeof v.student_name==='string')dto.student_name=v.student_name.slice(0,120);
 if(detail){
  if(v.description!=null&&!validPlain(v.description))return null;
  if(!Array.isArray(v.actions))return null;
  dto.description=v.description||'';
  dto.actions=v.actions.map(a=>{
   if(!a||!validId(a.id)||!['student','teacher','org_admin'].includes(a.actor_role)||!['submit','acknowledge','reply','close'].includes(a.action)||a.message!=null&&!validPlain(a.message))return null;
   return {id:a.id,actor_role:a.actor_role,action:a.action,message:a.message||'',created_at:typeof a.created_at==='string'?a.created_at:''};
  });
  if(dto.actions.some(a=>!a))return null;
  dto.can_acknowledge=teacher&&v.can_acknowledge===true&&v.status==='submitted';
  dto.can_reply=teacher&&v.can_reply===true&&v.status!=='closed';
 }
 return dto;
}
export function protectedContentMessage(code,message){
 const s=String(message||'');
 if(code==='student_output_protected'||/student_output_protected|本次回复未通过学生内容保护检查/.test(s))return '本次回复未通过学生内容保护检查，原始内容未展示。可以换一个安全的学习问题；需要帮助请找可信任的成年人。已实际发生的服务用量按原规则结算。';
 if(code!=='student_content_protected'&&!/student_content_protected|这段请求可能包含个人联系方式|这段请求可能涉及伤害方法|请求文本过长，暂无法安全核对/.test(s))return null;
 if(/伤害方法/.test(s))return '这段请求可能涉及伤害方法，暂不能发送。如果你或身边的人可能有危险，请先找可信任的成年人，紧急时联系当地应急服务。';
 if(/文本过长/.test(s))return '请求文本过长，暂无法安全核对；请缩短后再次确认发送。';
 if(/联系方式|证件号|密钥/.test(s))return '这段请求可能包含个人联系方式、证件号或密钥，请删除后再明确发送。不要上传真实个人信息。';
 return '这段请求暂不能发送。请修改内容后再明确发送；如需要帮助，可手动打开安全反馈。';
}
