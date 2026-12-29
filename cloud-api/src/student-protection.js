// Independent, institution-verified safety scopes for every student account.
// No evidence documents, guardian identity, age or free-text personal data.
import {row,rows,run,tx,insertRow} from './db.js';
import {HttpError} from './crud.js';
import {assertStudentContentSafe} from './student-content-safety.js';
import {recordStudentContentEvent} from './student-content-events.js';
import {auditAction,identityError,hasPermission} from './permissions.js';
import {verifyGuardianOrgAdmin,guardianStudentLabel} from './guardian-accounts.js';

export const STUDENT_SAFETY_SCOPES=Object.freeze(['external_ai','media_upload','public_share']);
const YEAR=365*86400000;
const allowedScope=s=>STUDENT_SAFETY_SCOPES.includes(s),validId=v=>Number.isSafeInteger(v)&&v>0;
const err=(s,m,c)=>new HttpError(s,m,c);
function check(ok,s,m,c){if(!ok)throw err(s,m,c);}
function iso(v){return v==null?null:new Date(v).toISOString();}
function student(db,orgId,id){return row(db,"SELECT u.id,u.name,u.org_id FROM users u JOIN orgs o ON o.id=u.org_id WHERE u.id=? AND u.org_id=? AND u.role='student' AND u.status='active' AND o.status='active'",[id,orgId]);}
function notFound(){throw err(404,'本机构有效学生不存在','not_found');}
function idValue(v){const n=Number(v);check(typeof v!=='object'&&typeof v!=='boolean'&&/^[1-9]\d*$/.test(String(v))&&validId(n),400,'请选择有效学生','invalid_student');return n;}
function noQuery(req){check(!Object.keys(req.query||{}).length,400,'不允许指定其他学生','invalid_request');}
function get(db,org,id,scope){return row(db,'SELECT * FROM student_safety_consents WHERE org_id=? AND student_id=? AND scope=?',[org,id,scope]);}
function proof(db,c){
 if(!c||c.status!=='granted'||!validId(c.verified_by)||!validId(c.verified_ms)||c.expires_ms!==c.verified_ms+YEAR||c.revoked_ms!==null||c.revoked_by!==null||!validId(c.revision))return false;
 const e=row(db,'SELECT revision,action,status,actor_id,occurred_ms FROM student_safety_consent_events WHERE org_id=? AND student_id=? AND scope=? ORDER BY revision DESC LIMIT 1',[c.org_id,c.student_id,c.scope]);
 return !!e&&e.revision===c.revision&&['grant','renew'].includes(e.action)&&e.status==='granted'&&e.actor_id===c.verified_by&&e.occurred_ms===c.verified_ms;
}
export function studentConsentGranted(db,orgId,studentId,scope,at=Date.now()){
 if(!allowedScope(scope)||!validId(orgId)||!validId(studentId)||!student(db,orgId,studentId))return false;
 const c=get(db,orgId,studentId,scope);
 return !!c&&c.verified_ms<=at&&c.expires_ms>at&&proof(db,c);
}
function event(db,c,action,actor,at){
 insertRow(db,'student_safety_consent_events',{org_id:c.org_id,student_id:c.student_id,scope:c.scope,action,status:c.status,actor_id:actor??null,occurred_ms:at,revision:c.revision});
}
function audit(db,req,c,action){auditAction(db,req,{action:'student_protection.'+action,target_type:'student_safety_consent',target_id:c.student_id,org_id:c.org_id,detail:{scope:c.scope,status:c.status,revision:c.revision}});}
function expiredInTransaction(db,orgId,id,at){
 const expired=rows(db,"SELECT * FROM student_safety_consents WHERE org_id=? AND student_id=? AND status='granted' AND expires_ms<=?",[orgId,id,at]);
 for(const c of expired){
  const revision=c.revision+1;
  if(run(db,"UPDATE student_safety_consents SET status='expired',revision=?,updated_ms=? WHERE org_id=? AND student_id=? AND scope=? AND status='granted' AND revision=? AND expires_ms<=?",[revision,at,orgId,id,c.scope,c.revision,at]).changes===1){
   const next=get(db,orgId,id,c.scope);event(db,next,'expire',null,at);audit(db,{},next,'expire');
  }
 }
}
// Expiration is materialized only when needed (no background jobs). Every
// authorization check independently compares the current clock; unavailable
// records never become valid just because expiration has not yet been written.
export function expireStudentConsents(db,orgId,id,at=Date.now()){
 if(!validId(orgId)||!validId(id)||!row(db,"SELECT 1 ok FROM student_safety_consents WHERE org_id=? AND student_id=? AND status='granted' AND expires_ms<=? LIMIT 1",[orgId,id,at]))return;
 if(db.isTransaction)expiredInTransaction(db,orgId,id,at);else tx(db,()=>expiredInTransaction(db,orgId,id,at));
}
function view(db,org,id){
 const at=Date.now();expireStudentConsents(db,org,id,at);
 return {scopes:Object.fromEntries(STUDENT_SAFETY_SCOPES.map(scope=>{
  const c=get(db,org,id,scope),empty={granted:false,status:'not_granted',verified_at:null,expires_at:null,revoked_at:null};
  if(!c)return [scope,empty];
  if(c.status==='granted'&&!studentConsentGranted(db,org,id,scope,at))return [scope,empty];
  return [scope,{granted:c.status==='granted',status:c.status,verified_at:iso(c.verified_ms),expires_at:iso(c.expires_ms),revoked_at:iso(c.revoked_ms)}];
 }))};
}
function validateBody(b){
 const allowed=['scope','granted','confirm','guardian_permission_verified'];
 check(b&&typeof b==='object'&&!Array.isArray(b)&&Object.keys(b).every(k=>allowed.includes(k))&&allowedScope(b.scope)&&typeof b.granted==='boolean'&&b.confirm===true&&
   (b.granted?b.guardian_permission_verified===true:!Object.hasOwn(b,'guardian_permission_verified')||typeof b.guardian_permission_verified==='boolean'),400,'须明确确认独立用途及已线下核实的监护许可','invalid_student_consent');
}
function verifyActor(db,req){
 const a=verifyGuardianOrgAdmin(db,req);check(hasPermission(a,'student_protection.manage'),403,'无权登记学生监护许可','forbidden');return a;
}
// The route authenticates the institution administrator, and this transaction
// independently verifies current role/tenant/status. No supplied expiry,
// child identity, guardian record or evidence material is accepted.
export function changeStudentConsent(db,req,id,b){
 noQuery(req);validateBody(b);id=idValue(id);
 return tx(db,()=>{
  const actor=verifyActor(db,req),child=student(db,actor.org_id,id);if(!child)notFound();
  const org=actor.org_id,at=Date.now();expiredInTransaction(db,org,id,at);
  const old=get(db,org,id,b.scope);
  if((!b.granted&&old?.status==='revoked')||(b.granted&&studentConsentGranted(db,org,id,b.scope,at)))return {student_id:id,student_name:guardianStudentLabel(child),...view(db,org,id)};
  const revision=(old?.revision??0)+1,status=b.granted?'granted':'revoked',action=b.granted?(old?.verified_ms!=null?'renew':'grant'):'revoke';
  const verified_by=b.granted?actor.id:old?.verified_by??null,verified_ms=b.granted?at:old?.verified_ms??null,expires_ms=b.granted?at+YEAR:old?.expires_ms??null,revoked_by=b.granted?null:actor.id,revoked_ms=b.granted?null:at;
  if(old)check(run(db,'UPDATE student_safety_consents SET status=?,revision=?,verified_by=?,verified_ms=?,expires_ms=?,revoked_by=?,revoked_ms=?,updated_ms=? WHERE org_id=? AND student_id=? AND scope=? AND revision=?',[status,revision,verified_by,verified_ms,expires_ms,revoked_by,revoked_ms,at,org,id,b.scope,old.revision]).changes===1,409,'学生监护许可已变更，请刷新','stale_revision');
  else insertRow(db,'student_safety_consents',{org_id:org,student_id:id,scope:b.scope,status,revision,verified_by,verified_ms,expires_ms,revoked_by,revoked_ms,updated_ms:at});
  const next=get(db,org,id,b.scope);event(db,next,action,actor.id,at);audit(db,req,next,action);
  return {student_id:id,student_name:guardianStudentLabel(child),...view(db,org,id)};
 });
}
function currentUser(db,req){
 const u=req.user,a=u&&row(db,'SELECT * FROM users WHERE id=?',[u.id]);
 check(a&&a.status==='active'&&a.role===u.role&&a.org_id===u.org_id&&Number(a.token_version||0)===Number(u.token_version||0)&&(!req.auth||Number(a.token_version||0)===req.auth.tv&&req.auth.exp>Math.floor(Date.now()/1000))&&!identityError(db,a),401,'登录状态已失效','session_revoked');return a;
}
export function assertStudentConsent(db,orgId,studentId,scope){
 // Runtime checks usually run outside a transaction; materialize expiration
 // before rejection so subsequent status reads/audits reflect expiry.
 if(!db.isTransaction)expireStudentConsents(db,orgId,studentId);
 if(!studentConsentGranted(db,orgId,studentId,scope)){
  const label=scope==='external_ai'?'外部 AI 服务':scope==='media_upload'?'向外部 AI 服务发送媒体资料':'公开作品分享';
  throw err(403,'学生尚未获得或已失去'+label+'的独立监护许可，请联系机构管理员','student_consent_required');
 }
}
export function createStudentProtectionManager(db){
 return {
  orgGet(req){return tx(db,()=>{
   const actor=verifyGuardianOrgAdmin(db,req);
   check(Object.keys(req.query||{}).length===1&&req.query.student_id!==undefined,400,'请选择本机构学生','invalid_request');
   const id=idValue(req.query.student_id),child=student(db,actor.org_id,id);if(!child)notFound();return {student_id:id,student_name:guardianStudentLabel(child),...view(db,actor.org_id,id)};
  });},
  change: (req,id,b)=>changeStudentConsent(db,req,id,b),
  studentGet(req){return tx(db,()=>{noQuery(req);const a=currentUser(db,req);check(a.role==='student',403,'仅学生可查看本人监护许可','forbidden');return view(db,a.org_id,a.id);});},
  guardianGet(org,id){if(!student(db,org,id))notFound();return view(db,org,id);}
 };
}
// Conservative media detection across actual outbound inputs. Normal code,
// ordinary non-media URLs, plain text and ordinary tool JSON schemas continue
// to work; native binary/structured uploads require the dedicated, confirmed
// vision/ASR channel rather than bypassing its re-encoding and model pin.
const DATA=/\bdata:(?:image|audio|video|application|model)\/[a-z0-9.+-]+(?:;[a-z0-9=.+-]+)*\s*,\s*[a-z0-9+/_=-]+/i;
const MEDIA_URL=/https?:\/\/[^\s<>"'\x60]+?\.(?:png|jpe?g|gif|webp|svg|bmp|tiff?|heic|avif|mp3|wav|ogg|flac|m4a|aac|mp4|mov|webm|avi|mkv|pdf|zip)(?:[?#][^\s<>"'\x60]*)?(?=$|[\s<>"'\x60),\]])/i;
const MARKDOWN_MEDIA=/!\[[^\]\r\n]{0,200}\]\(\s*https?:\/\//i;
const topFields=new Set(['model','messages','meeting_id','stream','stream_options','max_tokens','max_completion_tokens','n','temperature','top_p','stop','frequency_penalty','presence_penalty','seed','tools','tool_choice','functions','function_call','parallel_tool_calls','response_format','logit_bias','logprobs','top_logprobs','thinking','reasoning_effort','user','service_tier']);
const chatRoles=new Set(['system','developer','user','assistant','tool','function']);
const messageFields=new Set(['role','content','name','tool_call_id','tool_calls','function_call','reasoning_content','reasoning','refusal','cache_control']);
function outboundTextFlags(value){
 let media=false,raw=false;const stack=[value];let visited=0;
 while(stack.length){
  const v=stack.pop();if(++visited>100000){raw=true;break;}
  if(typeof v==='string'){if(DATA.test(v)){media=true;raw=true;}else if(MEDIA_URL.test(v)||MARKDOWN_MEDIA.test(v))media=true;}
  else if(v&&typeof v==='object'){for(const x of Object.values(v))stack.push(x);}
 }
 return {media:media||raw,raw};
}
function hermesFlags(body){
 const flags=outboundTextFlags(body);
 if(Object.keys(body||{}).some(k=>!topFields.has(k)))flags.raw=true;
 // Provider-native tools and unknown attachment/extension protocols cannot
 // become a file-upload side door. Local Hermes function schemas remain valid.
 if(body?.tools!==undefined&&(!Array.isArray(body.tools)||body.tools.some(t=>!t||t.type!=='function'||!t.function||typeof t.function!=='object'||Object.keys(t).some(k=>!['type','function'].includes(k)))))flags.raw=true;
 for(const m of body?.messages||[]){
  if(!m||typeof m!=='object'||Array.isArray(m)||Object.keys(m).some(k=>!messageFields.has(k))||typeof m.role!=='string'||!chatRoles.has(m.role)){flags.raw=true;continue;}
  for(const k of ['name','tool_call_id','reasoning_content','reasoning','refusal'])if(m[k]!==undefined&&m[k]!==null&&typeof m[k]!=='string')flags.raw=true;
  if(m.tool_calls!==undefined&&(!Array.isArray(m.tool_calls)||m.tool_calls.some(t=>!t||t.type!=='function'||typeof t.id!=='string'||typeof t.function?.name!=='string'||typeof t.function?.arguments!=='string'||Object.keys(t).some(k=>!['id','type','function','index'].includes(k))||Object.keys(t.function).some(k=>!['name','arguments'].includes(k)))))flags.raw=true;
  if(m.function_call!==undefined&&m.function_call!==null&&(typeof m.function_call.name!=='string'||typeof m.function_call.arguments!=='string'||Object.keys(m.function_call).some(k=>!['name','arguments'].includes(k))))flags.raw=true;
  const c=m.content;
  if(c!==null&&c!==undefined&&typeof c!=='string'){
   if(!Array.isArray(c)||c.some(x=>!x||typeof x!=='object'||!['text','input_text'].includes(x.type)||typeof x.text!=='string'||Object.keys(x).some(k=>!['type','text','cache_control'].includes(k))))flags.raw=true;
  }
 }
 return {media:flags.media||flags.raw,raw:flags.raw};
}
export function assertStudentAiRequest(db,req,{media=false,text,hermesBody}={}){
 if(!db.isTransaction&&req.user?.role==='student')expireStudentConsents(db,req.user.org_id,req.user.id);
 const verify=()=>{
  const a=currentUser(db,req);check(hasPermission(a,'ai.use'),403,'无权使用 AI','forbidden');
  if(a.role!=='student')return;
  assertStudentConsent(db,a.org_id,a.id,'external_ai');
  const flags=hermesBody?hermesFlags(hermesBody):outboundTextFlags(text);
  if(media||flags.media)assertStudentConsent(db,a.org_id,a.id,'media_upload');
  if(flags.raw||flags.media)throw err(403,'学生的媒体及外部媒体引用不能通过普通对话绕过逐份人工审核，请使用专用图片理解或语音转写入口','student_media_gateway_required');
  assertStudentContentSafe(hermesBody??text);
 };
 // Both independent permissions and current tenant/role are checked against
 // one SQLite snapshot. Do not hold the transaction across external I/O.
 if(db.isTransaction)return verify();
 db.exec('BEGIN');try{verify();db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');if(e.code==='student_content_protected')recordStudentContentEvent(db,req,{stage:'input',reason:e.safetyReason});throw e;}
}
