import {can} from '../permissions.js';

export const SAFETY_CATEGORIES=Object.freeze({ai_safety:'AI 使用安全',privacy:'隐私与个人资料',community:'作品社区内容',bullying:'欺凌或不当行为',staff_behavior:'工作人员行为',classroom:'课堂相关',technical:'技术问题',other:'其他安全问题'});
export const SAFETY_AUDIENCES=Object.freeze({org_only:'仅机构管理员',org_and_class_teacher:'机构及学生明确选择的任课老师'});
export const SAFETY_STATUSES=Object.freeze({submitted:'待受理',handling:'内部处理中',replied:'已记录学生可见回复',closed:'内部处理已结束'});
export const SAFETY_ACTIONS=Object.freeze({submit:'学生主动提交',acknowledge:'标记已受理',reply:'记录学生可见回复',close:'结束内部处理'});
export const SAFETY_ROLES=Object.freeze({student:'反馈学生本人',teacher:'授权任课老师',org_admin:'机构管理员'});
const FLAGS=['can_acknowledge','can_reply','can_close'],pos=n=>Number.isSafeInteger(n)&&n>0,count=n=>Number.isSafeInteger(n)&&n>=0;
const iso=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(v)&&Number.isFinite(Date.parse(v));
const simple=(v,max=160)=>{if(typeof v!=='string'||!v.trim()||v.length>max||/[\p{Cc}\p{Cf}\p{Cs}]/u.test(v))throw Error('反馈关联信息未能核对。');return v;};
function content(v,{optional=false,normalize=false}={}){
 if(optional&&v==null)return null;
 if(typeof v!=='string'||!v.isWellFormed()||v.length>500)throw Error('反馈文本格式或长度不符。');
 const s=normalize?v.replace(/\r\n/g,'\n').trim():v;
 if(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/u.test(s))throw Error('反馈文本含不支持字符。');
 return s;
}
export function safetyOrgAccess(user){return Boolean(user?.role==='org_admin'&&pos(user.id)&&pos(user.org_id)&&can(user,'safety_report.review_org'));}
export function safetyAggregateAccess(user){return Boolean(user?.role==='platform_admin'&&user.org_id==null&&pos(user.id)&&can(user,'safety_report.aggregate'));}
export function parseSafetyReport(raw,{detail=false}={}){
 if(!raw||![raw.id,raw.student_id,raw.revision].every(pos)||!Object.hasOwn(SAFETY_CATEGORIES,raw.category)||!Object.hasOwn(SAFETY_AUDIENCES,raw.audience)||!Object.hasOwn(SAFETY_STATUSES,raw.status)||!iso(raw.created_at)||!iso(raw.updated_at)||Date.parse(raw.updated_at)<Date.parse(raw.created_at)||!FLAGS.every(k=>typeof raw[k]==='boolean'))throw Error('安全反馈记录未能核对。');
 const class_id=raw.class_id==null?null:raw.class_id,class_name=raw.class_name==null?null:simple(raw.class_name);
 if(class_id!==null&&!pos(class_id)||class_id===null&&class_name!==null||raw.audience==='org_and_class_teacher'&&(!['classroom','technical'].includes(raw.category)||!class_id||!class_name))throw Error('安全反馈可见范围未能核对。');
 const out={id:raw.id,student_id:raw.student_id,student_name:simple(raw.student_name),category:raw.category,audience:raw.audience,status:raw.status,revision:raw.revision,created_at:raw.created_at,updated_at:raw.updated_at,class_id,class_name,...Object.fromEntries(FLAGS.map(k=>[k,raw[k]===true]))};
 if(detail){
  if(!Object.hasOwn(raw,'description'))throw Error('反馈详情正文状态未能核对。');
  out.description=content(raw.description,{optional:true})??'';
  if(!Array.isArray(raw.actions)||raw.actions.length!==raw.revision||raw.actions.length>10000)throw Error('安全反馈处理历史未能核对。');
  const seen=new Set();let submissions=0;
  out.actions=raw.actions.map(a=>{
   if(!a||!pos(a.id)||seen.has(a.id)||!Object.hasOwn(SAFETY_ACTIONS,a.action)||!Object.hasOwn(SAFETY_ROLES,a.actor_role)||!iso(a.created_at)||a.action==='submit'&&a.actor_role!=='student'||a.action!=='submit'&&a.actor_role==='student'||a.action==='close'&&a.actor_role!=='org_admin'||a.actor_role==='teacher'&&raw.audience!=='org_and_class_teacher')throw Error('反馈处理记录未能核对。');
   seen.add(a.id);if(a.action==='submit')submissions++;
   const message=content(a.message,{optional:true});if(a.action==='reply'&&!message?.trim()||a.action==='submit'&&message)throw Error('反馈处理文本未能核对。');
   return {id:a.id,actor_role:a.actor_role,action:a.action,message:message||null,created_at:a.created_at};
  });
  if(submissions!==1)throw Error('反馈创建历史未能核对。');
 }
 return out;
}
export function parseSafetyReportPage(reply,page,status=''){if(!Array.isArray(reply?.data)||!count(reply.total)||reply.page!==page||!pos(reply.page_size)||reply.page_size>100||reply.total<reply.data.length)throw Error('安全反馈列表未能核对。');
 const seen=new Set(),rows=reply.data.map(d=>{const r=parseSafetyReport(d);if(seen.has(r.id)||status&&r.status!==status)throw Error('安全反馈列表状态未能核对。');seen.add(r.id);return r;});return {rows,total:reply.total};}
export function verifySafetyDetail(raw,before){const r=parseSafetyReport(raw,{detail:true});if(!before||r.id!==before.id||r.student_id!==before.student_id||r.category!==before.category||r.audience!==before.audience||r.class_id!==before.class_id||r.created_at!==before.created_at||r.revision<before.revision)throw Error('返回反馈与原选中记录不一致。');return r;}
export function safetyReportActions(record,user){const active=safetyOrgAccess(user)&&record&&record.status!=='closed';return {acknowledge:Boolean(active&&record.status==='submitted'&&record.can_acknowledge),reply:Boolean(active&&record.can_reply),close:Boolean(active&&record.can_close)};}
export function safetyActionBody(record,action,response,confirmed){if(!record||!pos(record.revision)||!['acknowledge','reply','close'].includes(action)||confirmed!==true||record.status==='closed'||action==='acknowledge'&&record.status!=='submitted')throw Error('请明确确认此次内部处理。');const message=content(response??'',{normalize:true});if(action==='reply'&&!message.trim())throw Error('请输入面向该学生本人可见的回复。');return {revision:record.revision,action,confirm:true,...(message?{response:message}:{})};}
export function verifySafetyUpdate(raw,before,action,body){const r=verifySafetyDetail(raw,before),expected=({acknowledge:'handling',reply:'replied',close:'closed'})[action];
 if(!expected||r.status!==expected||r.revision!==before.revision+1||r.description!==before.description)throw Error('反馈处理结果未能确认。');
 const old=new Map(before.actions.map(a=>[a.id,a])),added=r.actions.filter(a=>!old.has(a.id));if(added.length!==1||added[0].actor_role!=='org_admin'||added[0].action!==action||body&&(added[0].message||'')!==(body.response||''))throw Error('反馈处理历史与提交操作不符。');
 for(const a of r.actions)if(old.has(a.id)){const b=old.get(a.id);if(Object.keys(b).some(k=>b[k]!==a[k]))throw Error('既有反馈处理历史未能核对。');}
 return r;
}
export function parseSafetySummary(reply,period){const d=reply?.data??reply;if(!d||![30,90].includes(period)||d.period_days!==period||!iso(d.period_start)||!iso(d.period_end)||Date.parse(d.period_end)-Date.parse(d.period_start)!==period*86400000||!count(d.total)||!d.counts||!Object.keys(SAFETY_STATUSES).every(k=>count(d.counts[k]))||Object.keys(SAFETY_STATUSES).reduce((sum,k)=>sum+d.counts[k],0)!==d.total)throw Error('全局匿名汇总未能核对。');
 return {period_days:period,period_start:d.period_start,period_end:d.period_end,total:d.total,counts:Object.fromEntries(Object.keys(SAFETY_STATUSES).map(k=>[k,d.counts[k]]))};}
export function safetyReportFailure(e){if(e?.status===403||e?.status===404)return '当前账号无权读取或处理此反馈，或记录已不可访问。';if(e?.status===409)return '反馈状态或版本已变化，请重新读取记录并再次明确确认。';if(e?.status===400)return '处理方式、确认或纯文本回复未能通过核对。';if(e?.status===429)return '操作频率受限，请稍后刷新再试。';return '服务器操作结果未能核对。请重新读取实际记录，不要重复提交。';}
