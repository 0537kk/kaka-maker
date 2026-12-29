// Exact fixed native bridge for authenticated learner reports and explicitly
// teacher-shared class reports. No project context, attachments, actor IDs or
// arbitrary routes are derived from renderer input.
const ROOT='/api/org/safety-reports';
const CATEGORIES=new Set(['ai_safety','privacy','community','bullying','staff_behavior','classroom','technical','other']);
const CLASS_CATEGORIES=new Set(['classroom','technical']);
const STATUSES=new Set(['all','submitted','handling','replied','closed']);
const positive=n=>Number.isSafeInteger(n)&&n>0;
const safeRecord=v=>v&&typeof v==='object'&&!Array.isArray(v);
const plain=v=>typeof v==='string'&&v.length<=500&&!/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff\p{Cs}]/u.test(v.replace(/\r\n/g,'\n'));
const fail=(message='安全反馈请求不正确。',code='invalid_safety_report',status=400)=>Object.assign(new Error(message),{code,status});
const denied=()=>fail('当前账号不能访问此安全反馈操作。','forbidden',403);
function prepare({apiPath,method,body,role,can,epoch,expectedEpoch,projectId,lockId,expectedGeneration}){
 if(!Number.isSafeInteger(expectedEpoch)||expectedEpoch!==epoch||projectId!==undefined||lockId!==undefined||expectedGeneration!==undefined)throw denied();
 if(typeof apiPath!=='string'||!['GET','POST'].includes(method)||apiPath.length>512)throw denied();
 const handoff=role==='student'&&!can('class.read');
 const writeStudent=role==='student'&&can('safety_report.create');
 const readStudent=role==='student'&&!handoff&&can('safety_report.read_own');
 const teacher=role==='teacher'&&can('class.read')&&can('safety_report.review_class');
 if(method==='GET'){
  if(!readStudent&&!teacher||body!==undefined)throw denied();
  if(apiPath===ROOT||apiPath.startsWith(ROOT+'?')){
   const u=new URL(apiPath,'https://fixture.invalid');
   if(u.pathname!==ROOT||u.hash)throw denied();
   const params=[...u.searchParams.entries()];
   if(params.some(([k,v])=>!['page','page_size','status'].includes(k)||k==='status'&&!STATUSES.has(v)||k!=='status'&&(!/^[1-9]\d{0,6}$/.test(v)||!positive(Number(v))||k==='page_size'&&Number(v)>100))||new Set(params.map(([k])=>k)).size!==params.length)throw fail();
   return {method,path:ROOT+(params.length?'?'+u.searchParams.toString():''),body:undefined};
  }
  const m=apiPath.match(/^\/api\/org\/safety-reports\/([1-9]\d{0,15})$/);
  if(!m||!positive(Number(m[1])))throw denied();
  return {method,path:ROOT+'/'+Number(m[1]),body:undefined};
 }
 if(apiPath===ROOT){
  if(!writeStudent)throw denied();
  if(!safeRecord(body)||Object.keys(body).some(k=>!['request_id','category','audience','class_id','description','confirm_share'].includes(k))||
     typeof body.request_id!=='string'||!/^[-A-Za-z0-9_]{16,128}$/.test(body.request_id)||!CATEGORIES.has(body.category)||!['org_only','org_and_class_teacher'].includes(body.audience)||
     body.confirm_share!==true||body.description!==undefined&&!plain(body.description))throw fail();
  if(body.audience==='org_and_class_teacher'&&!CLASS_CATEGORIES.has(body.category))throw denied();
  if(handoff&&body.class_id!==undefined||!handoff&&body.class_id!==undefined&&(!positive(body.class_id)||!CLASS_CATEGORIES.has(body.category))||
     !handoff&&body.audience==='org_and_class_teacher'&&!positive(body.class_id))throw fail('请明确选择本人有效任教班。');
  const clean={request_id:body.request_id,category:body.category,audience:body.audience,confirm_share:true};
  if(body.description!==undefined)clean.description=body.description;
  if(!handoff&&body.class_id!==undefined)clean.class_id=body.class_id;
  return {method,path:ROOT,body:clean};
 }
 const m=apiPath.match(/^\/api\/org\/safety-reports\/([1-9]\d{0,15})\/actions$/);
 if(!teacher||!m||!positive(Number(m[1])))throw denied();
 if(!safeRecord(body)||Object.keys(body).some(k=>!['revision','action','confirm','response'].includes(k))||!positive(body.revision)||body.confirm!==true||
   !['acknowledge','reply'].includes(body.action)||body.action==='reply'&&(!plain(body.response)||!body.response.trim())||body.action==='acknowledge'&&body.response!==undefined)throw fail();
 return {method,path:ROOT+'/'+Number(m[1])+'/actions',body:{revision:body.revision,action:body.action,confirm:true,...(body.action==='reply'?{response:body.response}:{})}};
}
function handoffReceipt(r){
 if(!r?.ok)return r;
 const v=r.data?.data;
 if(!v||!positive(v.id)||!positive(v.revision)||!CATEGORIES.has(v.category)||!['org_only','org_and_class_teacher'].includes(v.audience)||!['submitted','handling','replied','closed'].includes(v.status))throw fail('服务器未确认本次课堂反馈回执。','invalid_safety_receipt',502);
 return {ok:true,status:r.status,data:{data:{id:v.id,category:v.category,audience:v.audience,status:'submitted',revision:1,created_at:typeof v.created_at==='string'?v.created_at:'',updated_at:typeof v.created_at==='string'?v.created_at:'',class_id:positive(v.class_id)?v.class_id:null,class_name:typeof v.class_name==='string'?v.class_name.slice(0,120):null,can_acknowledge:false,can_reply:false,can_close:false}}};
}
module.exports={ROOT,prepare,handoffReceipt};
