export const PRIVACY_ROOT='/api/org/privacy-requests',PRIVACY_CANDIDATES='/api/org/privacy-candidates';
export const PRIVACY_STATES={pending:'待机构处理',processing:'清理核对中',completed:'已完成',partial:'部分保留／待核对',rejected:'未批准',withdrawn:'已撤回'};
export const PRIVACY_REASONS={published_history:'曾有公开或发布历史',classroom_history:'有关联班级或课堂历史',assignment_history:'有作业提交历史',public_share_history:'有公开分享历史',hackathon_history:'有竞赛历史',lesson_example_history:'有教学示例历史',legacy_unverified:'旧草稿无法证明从未公开',draft_changed:'申请后作品已有变化',draft_unavailable:'原作品已不可核对',storage_unverified:'存储无法安全核验，需要人工处理',storage_cleanup_retry:'文件清理尚未核实，等待机构重试'};
export const positive=n=>Number.isSafeInteger(n)&&n>0;
export function privacyAccess(session){
 const caps=new Set(session?.capabilities||[]),u=session?.user;
 return Number.isSafeInteger(session?.epoch)&&u?.role==='student'&&u.status==='active'&&session.org?.status==='active'&&session.org.id===u.org_id&&caps.has('class.read')&&caps.has('privacy.read_own')&&caps.has('privacy.request');
}
export function privacyId(){return 'privacy-'+Array.from(crypto.getRandomValues(new Uint8Array(18)),x=>x.toString(16).padStart(2,'0')).join('');}
export function safePrivacy(v){
 if(!v||!positive(v.id)||!positive(v.revision)||!['export','delete'].includes(v.kind)||!Object.hasOwn(PRIVACY_STATES,v.status)||!v.targets||typeof v.targets.expired_media!=='boolean'||!Array.isArray(v.targets.work_ids)||v.targets.work_ids.length>20||v.targets.work_ids.some(x=>!positive(x))||!v.results||!Array.isArray(v.results.works)||v.results.works.length>20)return null;
 const works=v.results.works.map(w=>positive(w?.work_id)&&['deleted','retained','cleanup_pending'].includes(w.status)&&(w.retained_reason===null||Object.hasOwn(PRIVACY_REASONS,w.retained_reason))?{work_id:w.work_id,status:w.status,metadata_removed:w.metadata_removed===true,retained_reason:w.retained_reason}:null);
 if(works.some(w=>!w))return null;
 const media=v.results.media;if(media!==null&&(!media||!Number.isSafeInteger(media.cleared)||media.cleared<0||!Number.isSafeInteger(media.already_absent)||media.already_absent<0))return null;
 return {id:v.id,revision:v.revision,status:v.status,kind:v.kind,requested_at:v.requested_at,updated_at:v.updated_at,targets:{expired_media:v.targets.expired_media,work_ids:[...v.targets.work_ids]},results:{media,works},can_withdraw:v.status==='pending'&&v.can_withdraw===true,can_download:v.status==='completed'&&v.kind==='export'&&v.can_download===true};
}
export function safeCandidates(v){
 if(!v||!Array.isArray(v.data)||v.data.length>100||!Number.isSafeInteger(v.total)||v.total<0||typeof v.truncated!=='boolean')return null;
 const data=v.data.map(w=>positive(w?.work_id)&&typeof w.title==='string'&&typeof w.eligible==='boolean'&&(w.retained_reason===null||Object.hasOwn(PRIVACY_REASONS,w.retained_reason))?{work_id:w.work_id,title:w.title.slice(0,120),eligible:w.eligible&&w.retained_reason===null,retained_reason:w.retained_reason}:null);
 if(data.some(w=>!w)||new Set(data.map(w=>w.work_id)).size!==data.length)return null;
 return {data,total:v.total,truncated:v.truncated};
}
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const validDate=v=>v===null||typeof v==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v));
const validStates=(v,allowed)=>allowed.includes(v);
const bounded=(x,fn)=>Array.isArray(x)&&x.length<=10000&&x.every(fn);
export function safeJsonExport(doc,userId){
 if(!exact(doc,['schema_version','generated_at','account','attendance','assignments','authorizations','usage','safety_requests','privacy_requests'])||doc.schema_version!==1||!validDate(doc.generated_at))return null;
 const a=doc.account;
 if(!exact(a,['id','name','role','status','account_expires_at','created_at'])||a.id!==userId||a.role!=='student'||a.status!=='active'||typeof a.name!=='string'||a.name.length>120||!validDate(a.account_expires_at)||!validDate(a.created_at))return null;
 const b=doc.attendance;
 if(!exact(b,['classroom_joins','confirmed_attendance'])||!bounded(b.classroom_joins,r=>exact(r,['meeting_id','state','joined_at','started_at','ended_at'])&&positive(r.meeting_id)&&validStates(r.state,['live','ended','unknown'])&&validDate(r.joined_at)&&validDate(r.started_at)&&validDate(r.ended_at))||
  !bounded(b.confirmed_attendance,r=>exact(r,['session_id','start_at','status'])&&positive(r.session_id)&&validDate(r.start_at)&&validStates(r.status,['present','late','absent','excused','unknown'])))return null;
 if(!bounded(doc.assignments,r=>exact(r,['assignment_id','assignment_state','status','assigned_at','due_at','submitted_at'])&&positive(r.assignment_id)&&validStates(r.assignment_state,['draft','published','closed','unknown'])&&validStates(r.status,['pending','submitted','returned','reviewed'])&&validDate(r.assigned_at)&&validDate(r.due_at)&&validDate(r.submitted_at)))return null;
 if(!Array.isArray(doc.authorizations)||doc.authorizations.length!==3||new Set(doc.authorizations.map(x=>x?.scope)).size!==3||!doc.authorizations.every(r=>exact(r,['scope','granted','status','verified_at','expires_at','revoked_at'])&&['external_ai','media_upload','public_share'].includes(r.scope)&&typeof r.granted==='boolean'&&validStates(r.status,['granted','not_granted','expired','revoked'])&&validDate(r.verified_at)&&validDate(r.expires_at)&&validDate(r.revoked_at)))return null;
 if(!exact(doc.usage,['calls','points'])||!Number.isSafeInteger(doc.usage.calls)||doc.usage.calls<0||!Number.isSafeInteger(doc.usage.points))return null;
 if(!bounded(doc.safety_requests,r=>exact(r,['id','category','status','requested_at','updated_at'])&&positive(r.id)&&['ai_safety','privacy','community','bullying','staff_behavior','classroom','technical','other'].includes(r.category)&&['submitted','handling','replied','closed'].includes(r.status)&&validDate(r.requested_at)&&validDate(r.updated_at)))return null;
 if(!bounded(doc.privacy_requests,r=>exact(r,['id','kind','status','requested_at','updated_at'])&&positive(r.id)&&['export','delete'].includes(r.kind)&&Object.hasOwn(PRIVACY_STATES,r.status)&&validDate(r.requested_at)&&validDate(r.updated_at)))return null;
 const text=JSON.stringify(doc,null,2);return new TextEncoder().encode(text).length<=8*1024*1024?text:null;
}
// Server CSV is a fixed local text attachment with every cell quoted. Reject
// unexpected structure, HTML, or an unescaped formula-like spreadsheet value.
export function safeCsvExport(raw){
 if(typeof raw!=='string'||new TextEncoder().encode(raw).length>8*1024*1024)return null;
 const header='"section","record_id","status","created_at","updated_at","metric","value"';
 const s=raw.startsWith('\ufeff')?raw.slice(1):raw;if(!s.startsWith(header+'\r\n'))return null;
 let i=0,rowCount=0;
 while(i<s.length){
  let fields=0,section='';
  for(;;){
   if(s[i++]!=='"')return null;let value='',closed=false;
   for(;i<s.length;){const c=s[i++];if(c==='"'){if(s[i]==='"'){value+='"';i++;}else{closed=true;break;}}else value+=c;if(value.length>1024)return null;}
   if(!closed||/^[\s\p{Cf}]*[=+\-@\u2212]/u.test(value)||/^[\t\r\n]/.test(value))return null;
   if(fields===0)section=value;fields++;
   if(s[i]===','){i++;continue;}
   if(s[i]==='\r'&&s[i+1]==='\n'){i+=2;break;}
   return null;
  }
  if(fields!==7||rowCount++>60000||!['section','account','classroom_join','confirmed_attendance','assignment','authorization','usage','safety_request','privacy_request'].includes(section))return null;
 }
 return raw;
}
