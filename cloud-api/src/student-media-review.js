import crypto from 'node:crypto';
import {row,rows,run,tx,insertRow} from './db.js';
import {HttpError} from './crud.js';
import {identityError,hasPermission,auditAction} from './permissions.js';
import {assertStudentAiRequest,studentConsentGranted} from './student-protection.js';
import {validateVisionImage} from './vision-input.js';
import {validateAsrAudio} from './asr-service.js';
import {getMediaRuntime} from './ai-provider.js';
const TTL=24*60*60*1000,MAX=5*1024*1024;
const SHA=/^[a-f0-9]{64}$/,RID=/^[A-Za-z0-9_-]{16,128}$/,positive=n=>Number.isSafeInteger(n)&&n>0;
const hash=v=>crypto.createHash('sha256').update(v).digest('hex');
const fail=(status,message,code)=>{throw new HttpError(status,message,code);};
const bad=()=>fail(400,'媒体审核请求参数无效','invalid_media_review');
const missing=()=>fail(404,'媒体审核记录不存在','not_found');
const unavailable=()=>fail(409,'此媒体审核未通过、已变更、已过期或不能重复使用','media_review_unavailable');
const unavailablePolicy=()=>fail(503,'学生媒体生成尚未配置已核实的人工审核交付通道，本次不发外部请求、不扣积分','student_media_review_unavailable');
const keys=(b,allowed)=>{if(!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).some(k=>!allowed.includes(k)))bad();return b;};
const reqid=v=>{if(typeof v!=='string'||v.length<16||v.length>128||!RID.test(v))bad();return hash('student-media-request-v1\0'+v);};
const id=v=>{if(typeof v==='string'&&/^[1-9][0-9]{0,15}$/.test(v))v=Number(v);if(!positive(v))missing();return v;};
const inputOp=op=>op==='vision_input'||op==='asr_input';
const outputOp=kind=>kind==='image'?'image_output':'audio_output';
const inputFormat=op=>op==='vision_input'?'png':'wav';
const noQuery=req=>{if(Object.keys(req.query||{}).length)bad();};
const actor=(db,req)=>{
 const a=req.user&&row(db,'SELECT * FROM users WHERE id=?',[req.user.id]);
 if(!a||a.role!==req.user.role||a.org_id!==req.user.org_id||a.token_version!==req.auth?.tv||identityError(db,a))fail(401,'登录状态已失效','session_revoked');
 return a;
};
function currentPerms(db,org,student){
 const child=row(db,"SELECT * FROM users WHERE id=? AND org_id=? AND role='student'",[student,org]);
 if(!child||identityError(db,child)||!studentConsentGranted(db,org,student,'external_ai')||!studentConsentGranted(db,org,student,'media_upload'))return null;
 const consent=scope=>row(db,'SELECT revision FROM student_safety_consents WHERE org_id=? AND student_id=? AND scope=?',[org,student,scope])?.revision;
 const external_rev=consent('external_ai'),media_rev=consent('media_upload');
 return positive(external_rev)&&positive(media_rev)?{external_rev,media_rev}:null;
}
function context(db,req,requested){
 const a=req.user,active=row(db,`SELECT m.id,m.class_id FROM meetings m JOIN classes c ON c.id=m.class_id AND c.org_id=m.org_id AND c.status='active'
 JOIN meeting_members mm ON mm.meeting_id=m.id JOIN class_members cm ON cm.class_id=m.class_id AND cm.user_id=mm.user_id
 WHERE m.org_id=? AND mm.user_id=? AND m.state='live' ORDER BY m.started_at DESC,m.id DESC LIMIT 1`,[a.org_id,a.id]);
 if(requested!==undefined&&requested!==null&&!positive(requested))bad();
 const forced=req.auth?.scope==='meeting'?req.auth.meeting_id:active?.id??null;
 if(requested!=null&&requested!==forced||req.auth?.scope==='meeting'&&active?.id!==forced)unavailable();
 if(forced!=null){
  const m=row(db,`SELECT m.id,m.class_id FROM meetings m JOIN lessons l ON l.id=m.lesson_id JOIN course_series c ON c.id=l.series_id
   WHERE m.id=? AND m.org_id=? AND m.state='live' AND l.status='published' AND c.status='published'
   AND (c.source='official' OR (c.source='school' AND c.org_id=m.org_id) OR (c.source IN('school','plaza') AND c.plaza_status='approved'))`,[forced,a.org_id]);
  if(!m||!active||m.class_id!==active.class_id)unavailable();
  return {meeting_id:m.id,class_id:m.class_id};
 }
 return {meeting_id:null,class_id:null};
}
function relationship(db,r){
 if(r.meeting_id===null)return true;
 const m=row(db,`SELECT m.state,c.status,m.class_id FROM meetings m JOIN classes c ON c.id=m.class_id AND c.org_id=m.org_id
   JOIN class_members cm ON cm.class_id=c.id AND cm.user_id=? JOIN meeting_members mm ON mm.meeting_id=m.id AND mm.user_id=cm.user_id
   WHERE m.id=? AND m.org_id=? AND m.class_id=? AND c.status='active'`,[r.student_id,r.meeting_id,r.org_id,r.class_id]);
 return !!m&&(!inputOp(r.operation)||m.state==='live');
}
function currentProof(db,r){
 const p=currentPerms(db,r.org_id,r.student_id);
 return !!p&&p.external_rev===r.external_rev&&p.media_rev===r.media_rev&&relationship(db,r);
}
export function expireMediaReviews(db,at=Date.now()){
 // The receipt remains; bytes are no longer retained by the application.
 run(db,"UPDATE student_media_reviews SET status='expired',payload=NULL,revision=revision+1,updated_ms=? WHERE status IN('generating','pending','approved') AND expires_ms<=?",[at,at]);
 // Time passing can also expire the original account, organization, or
 // consent without a write-trigger. Retire the precise outstanding records.
 for(const r of rows(db,"SELECT id,org_id,student_id,meeting_id,class_id,operation,external_rev,media_rev FROM student_media_reviews WHERE status IN('generating','pending','approved')")){
  if(!currentProof(db,r))run(db,"UPDATE student_media_reviews SET status='retired',payload=NULL,revision=revision+1,updated_ms=? WHERE id=? AND status IN('generating','pending','approved')",[at,r.id]);
 }
}
function dto(r){
 return {id:r.id,student_id:r.student_id,operation:r.operation,direction:inputOp(r.operation)?'input':'output',status:r.status,revision:r.revision,sha256:r.sha256,format:r.format,size_bytes:r.size_bytes,meeting_id:r.meeting_id,created_at:new Date(r.created_ms).toISOString(),expires_at:new Date(r.expires_ms).toISOString(),reviewed_at:r.reviewed_ms===null?null:new Date(r.reviewed_ms).toISOString(),usage_id:r.usage_id,points:r.points,balance_points:r.balance_points};
}
function readRow(db,id){return row(db,'SELECT * FROM student_media_reviews WHERE id=?',[id]);}
function scoped(db,req,rawId){
 const a=actor(db,req);
 if(!['student','org_admin'].includes(a.role)||a.role==='org_admin'&&!hasPermission(a,'student_protection.manage'))missing();
 const w=['id=?','org_id=?'],args=[id(rawId),a.org_id];
 if(a.role==='student'){w.push('student_id=?');args.push(a.id);}
 if(req.auth.scope==='meeting'){w.push('meeting_id=?');args.push(req.auth.meeting_id);}
 const r=row(db,'SELECT * FROM student_media_reviews WHERE '+w.join(' AND '),args);
 if(!r)missing();return r;
}
function audit(db,req,r,action){auditAction(db,req,{action:'student_media.'+action,target_type:'student_media_review',target_id:r.id,org_id:r.org_id,detail:{operation:r.operation,status:r.status,revision:r.revision,size_bytes:r.size_bytes}});}
function checkedBytes(format,uri){
 if(format==='png'){validateVisionImage(uri);return Buffer.from(uri.slice('data:image/png;base64,'.length),'base64');}
 return validateAsrAudio(uri).wav;
}
const mediaUri=(format,b)=>'data:'+ (format==='png'?'image/png':'audio/wav')+';base64,'+Buffer.from(b).toString('base64');
function reviewProof(r){
 return positive(r.reviewed_by)&&Number.isSafeInteger(r.reviewed_ms)&&r.reviewed_ms>=r.created_ms&&r.reviewed_ms<r.expires_ms&&r.revision>=2;
}
function verifiedPayload(r){
 if(!r.payload||!SHA.test(r.sha256??'')||r.size_bytes<1||r.size_bytes>MAX)unavailable();
 const b=Buffer.from(r.payload);if(b.length!==r.size_bytes||hash(b)!==r.sha256)unavailable();
 try{checkedBytes(r.format,mediaUri(r.format,b));}catch{unavailable();}
 return b;
}
function ensureQuota(db,org,student,bytes){
 // Reserve maximum output size before a new real generation. No unbounded
 // queue or implicit cache of child content.
 const count=row(db,"SELECT COUNT(*) n FROM student_media_reviews WHERE org_id=? AND student_id=? AND status IN('generating','pending','approved')",[org,student]).n;
 const orgBytes=row(db,"SELECT COALESCE(SUM(CASE WHEN status='generating' THEN 5242880 ELSE size_bytes END),0) n FROM student_media_reviews WHERE org_id=? AND status IN('generating','pending','approved')",[org]).n;
 const all=row(db,"SELECT COALESCE(SUM(CASE WHEN status='generating' THEN 5242880 ELSE size_bytes END),0) n FROM student_media_reviews WHERE status IN('generating','pending','approved')").n;
 if(count>=6||Number(row(db,"SELECT COUNT(*) n FROM student_media_reviews WHERE org_id=? AND status IN('generating','pending','approved')",[org]).n)>=64||Number(row(db,"SELECT COUNT(*) n FROM student_media_reviews WHERE status IN('generating','pending','approved')").n)>=128||orgBytes+bytes>64*1024*1024||all+bytes>256*1024*1024)fail(409,'短期媒体审核容量已满，请先处理或等待现有审核过期','media_review_quota');
}
function questionFor(op,b){if(op==='vision_input'){if(typeof b.question!=='string'||!b.question.trim()||b.question.length>2000)bad();return b.question.trim();}if(b.question!==undefined)bad();return '';}
const intent=(operation,mediaHash,text,m,binding=null)=>hash(JSON.stringify([operation,mediaHash,text,m.meeting_id,m.class_id,binding]));
export function createInputReview(db,req){
 noQuery(req);const b=keys(req.body,['request_id','operation','confirmed_org_review','meeting_id','image_data_uri','audio_data_uri','question']);
 const a=actor(db,req);if(a.role!=='student'||!inputOp(b.operation)||b.confirmed_org_review!==true)bad();
 const q=questionFor(b.operation,b),format=inputFormat(b.operation);
 if(format==='png'&&b.audio_data_uri!==undefined||format==='wav'&&b.image_data_uri!==undefined)bad();
 assertStudentAiRequest(db,req,{media:true,text:q});
 const bytes=checkedBytes(format,format==='png'?b.image_data_uri:b.audio_data_uri),sha256=hash(bytes),request_digest=reqid(b.request_id);
 return tx(db,()=>{
  expireMediaReviews(db);
  const perms=currentPerms(db,a.org_id,a.id);if(!perms)unavailable();
  const m=context(db,req,b.meeting_id),intent_digest=intent(b.operation,sha256,q,m);
  const old=row(db,'SELECT * FROM student_media_reviews WHERE org_id=? AND student_id=? AND operation=? AND request_digest=?',[a.org_id,a.id,b.operation,request_digest]);
  if(old){if(old.intent_digest!==intent_digest)fail(409,'审核请求标识已用于其他媒体或课堂','media_review_conflict');return {fresh:false,data:dto(old)};}
  ensureQuota(db,a.org_id,a.id,bytes.length);const at=Date.now(),record=Number(run(db,`INSERT INTO student_media_reviews(org_id,student_id,operation,request_digest,intent_digest,meeting_id,class_id,external_rev,media_rev,format,sha256,size_bytes,payload,status,created_ms,expires_ms,updated_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',?,?,?)`,[a.org_id,a.id,b.operation,request_digest,intent_digest,m.meeting_id,m.class_id,perms.external_rev,perms.media_rev,format,sha256,bytes.length,bytes,at,at+TTL,at]).lastInsertRowid);
  const r=readRow(db,record);audit(db,req,r,'requested');return {fresh:true,data:dto(r)};
 });
}
export function listMediaReviews(db,req){
 expireMediaReviews(db);const a=actor(db,req),q=keys(req.query||{},['page','page_size','status']);
 if(!['student','org_admin'].includes(a.role)||a.role==='org_admin'&&!hasPermission(a,'student_protection.manage'))missing();
 const allowed=['generating','pending','approved','rejected','consumed','expired','retired','failed'];if(q.status!==undefined&&!allowed.includes(q.status))bad();
 const paging=(v,def,max)=>{if(v===undefined)return def;if(typeof v!=='string'||!/^[1-9][0-9]*$/.test(v)||Number(v)>max)bad();return Number(v);};
 const page=paging(q.page,1,10000),page_size=paging(q.page_size,20,100),where=['org_id=?'],args=[a.org_id];
 if(a.role==='student'){where.push('student_id=?');args.push(a.id);}
 if(req.auth.scope==='meeting'){where.push('meeting_id=?');args.push(req.auth.meeting_id);}
 if(q.status){where.push('status=?');args.push(q.status);}
 const w=where.join(' AND '),total=row(db,'SELECT COUNT(*) n FROM student_media_reviews WHERE '+w,args).n;
 // Do not select payload on a list endpoint.
 const fields='id,student_id,operation,status,revision,sha256,format,size_bytes,meeting_id,created_ms,expires_ms,reviewed_ms,usage_id,points,balance_points';
 return {data:rows(db,'SELECT '+fields+' FROM student_media_reviews WHERE '+w+' ORDER BY id DESC LIMIT ? OFFSET ?',[...args,page_size,(page-1)*page_size]).map(dto),total,page,page_size};
}
export function getMediaReview(db,req,id){noQuery(req);expireMediaReviews(db);return dto(scoped(db,req,id));}
export function getMediaReviewContent(db,req,id){
 noQuery(req);expireMediaReviews(db);const r=scoped(db,req,id);
 if(!currentProof(db,r)||!['pending','approved'].includes(r.status)||r.status==='approved'&&!reviewProof(r)||req.user.role==='student'&&r.status!=='approved')unavailable();
 return {bytes:verifiedPayload(r),format:r.format,sha256:r.sha256};
}
export function decideMediaReview(db,req,id){
 noQuery(req);const b=keys(req.body,['revision','decision','confirm']);if(req.user.role!=='org_admin'||!positive(b.revision)||!['approved','rejected'].includes(b.decision)||b.confirm!==true)bad();
 expireMediaReviews(db);return tx(db,()=>{
  const r=scoped(db,req,id);if(r.status!=='pending'||r.revision!==b.revision)fail(409,'审核状态已变化，请刷新','stale_revision');
  if(!currentProof(db,r))unavailable();if(b.decision==='approved')verifiedPayload(r);
  const at=Date.now();if(at>=r.expires_ms)unavailable();const res=run(db,"UPDATE student_media_reviews SET status=?,payload=CASE WHEN ?='rejected' THEN NULL ELSE payload END,reviewed_by=?,reviewed_ms=?,updated_ms=?,revision=revision+1 WHERE id=? AND status='pending' AND revision=?",[b.decision,b.decision,req.user.id,at,at,r.id,b.revision]);
  if(res.changes!==1)unavailable();const next=readRow(db,r.id);audit(db,req,next,b.decision);return dto(next);
 });
}
export function withdrawMediaReview(db,req,id){
 noQuery(req);const b=keys(req.body,['revision','confirm']);if(req.user.role!=='student'||!positive(b.revision)||b.confirm!==true)bad();
 expireMediaReviews(db);return tx(db,()=>{
  const r=scoped(db,req,id);
  if(!['pending','approved'].includes(r.status)||r.revision!==b.revision)fail(409,'审核状态已变化，请刷新','stale_revision');
  const outcome=run(db,"UPDATE student_media_reviews SET status='retired',payload=NULL,revision=revision+1,updated_ms=? WHERE id=? AND revision=? AND status IN('pending','approved')",[Date.now(),r.id,b.revision]);
  if(outcome.changes!==1)unavailable();const next=readRow(db,r.id);audit(db,req,next,'withdrawn');return dto(next);
 });
}
export function validateInputReview(db,req,{id:reviewId,operation,uri,question='',meetingId,consume=false}){
 if(req.user?.role!=='student')return;
 if(!positive(reviewId))fail(403,'请先将此具体媒体提交机构人工审核，审核通过后再明确发送','student_media_review_required');
 expireMediaReviews(db);
 const bytes=checkedBytes(inputFormat(operation),uri),digest=hash(bytes);
 const check=()=>{
  const r=scoped(db,req,reviewId),m=context(db,req,meetingId);
  if(r.operation!==operation||r.status!=='approved'||!reviewProof(r)||!currentProof(db,r)||r.meeting_id!==m.meeting_id||r.class_id!==m.class_id||r.sha256!==digest||r.intent_digest!==intent(operation,digest,question,m)||r.expires_ms<=Date.now()||!verifiedPayload(r).equals(bytes))unavailable();
  if(consume){const out=run(db,"UPDATE student_media_reviews SET status='consumed',payload=NULL,revision=revision+1,updated_ms=? WHERE id=? AND status='approved' AND revision=?",[Date.now(),r.id,r.revision]);if(out.changes!==1)unavailable();audit(db,req,readRow(db,r.id),'consumed');}
 };
 if(consume)return tx(db,check);return check();
}
const kinds={image:{model:'kaka-image',format:'png'},audio:{model:'kaka-voice',format:'wav'}};
function binding(db,kind){
 const target=kinds[kind];if(!target)return null;
 const model=row(db,'SELECT * FROM ai_models WHERE name=? AND modality=?',[target.model,kind]);
 try{
  const rt=getMediaRuntime(db,model),provider=row(db,'SELECT api_key_enc FROM ai_providers WHERE provider=?',[rt.provider]);
  if(!provider?.api_key_enc)return null;
  const parts=[kind,model.id,model.name,rt.provider,rt.upstreamModel,rt.baseUrl,provider.api_key_enc,model.price_per_call,target.format];
  if(model.options_json && model.options_json!=='{}')parts.push(model.options_json);
  const version=hash(JSON.stringify(parts));
  return {model:target.model,format:target.format,provider:rt.provider,upstream_model:rt.upstreamModel,binding_version:version,model_id:model.id};
 }catch{return null;}
}
export function mediaPolicyStatus(db){
 const info=kind=>{const b=binding(db,kind),p=row(db,'SELECT * FROM student_media_policies WHERE kind=?',[kind]),enabled=p?.enabled===1,ready=!!b&&enabled&&p.binding_version===b.binding_version;return {model:kinds[kind].model,format:kinds[kind].format,provider:b?.provider??null,upstream_model:b?.upstream_model??null,binding_version:b?.binding_version??null,enabled,ready,reason:ready?'ready':!b?'model_not_configured':enabled?'binding_changed':'review_delivery_not_configured'};};
 return {image:info('image'),audio:info('audio'),video:{model:'kaka-video',format:null,provider:null,upstream_model:null,binding_version:null,enabled:false,ready:false,reason:'verified_video_delivery_unavailable'}};
}
export function configureMediaPolicy(db,req,kind){
 noQuery(req);const a=actor(db,req),b=keys(req.body,['enabled','confirm_inline_output','expected_binding_version']);
 if(a.role!=='platform_admin'||!hasPermission(a,'ai.manage')||!Object.hasOwn(kinds,kind)||typeof b.enabled!=='boolean'||b.confirm_inline_output!==true||b.enabled&&(typeof b.expected_binding_version!=='string'||!SHA.test(b.expected_binding_version))||!b.enabled&&b.expected_binding_version!==undefined&&b.expected_binding_version!==null&&(typeof b.expected_binding_version!=='string'||!SHA.test(b.expected_binding_version)))bad();
 return tx(db,()=>{const current=binding(db,kind);if(b.enabled&&(!current||current.binding_version!==b.expected_binding_version))fail(409,'媒体模型或供应商绑定已变化，请重新核对','media_review_binding_changed');
  run(db,`INSERT INTO student_media_policies(kind,enabled,binding_version,updated_by,updated_ms) VALUES(?,?,?,?,?)
   ON CONFLICT(kind) DO UPDATE SET enabled=excluded.enabled,binding_version=excluded.binding_version,updated_by=excluded.updated_by,updated_ms=excluded.updated_ms`,[kind,b.enabled?1:0,b.enabled?current.binding_version:null,a.id,Date.now()]);
  auditAction(db,req,{action:'student_media.policy',target_type:'student_media_policy',detail:{kind,enabled:b.enabled,format:kinds[kind].format}});
  return mediaPolicyStatus(db);
 });
}
export function assertStudentMediaPolicy(db,req,kind,model,prompt,meetingId,{claim=false}={}){
 if(req.user?.role!=='student')return null;
 if(kind==='video')unavailablePolicy();
 const cfg=mediaPolicyStatus(db)[kind],b=keys(req.body,['prompt','model','meeting_id','request_id','confirmed_org_review','expected_binding_version']);
 // A default-off entry must reject new calls before requesting any more form
 // data. Known paid receipts remain queryable by their original exact intent.
 const maybeKey=typeof b.request_id==='string'&&RID.test(b.request_id)?reqid(b.request_id):null;
 if(!cfg?.ready&&!maybeKey)unavailablePolicy();
 if(model.name!==kinds[kind]?.model)unavailablePolicy();
 const a=actor(db,req),operation=outputOp(kind);
 if(cfg?.ready)assertStudentAiRequest(db,req,{media:true,text:prompt});
 const work=()=>{
  expireMediaReviews(db);
  const m=context(db,req,meetingId);
  const existing=maybeKey?row(db,'SELECT * FROM student_media_reviews WHERE org_id=? AND student_id=? AND operation=? AND request_digest=?',[a.org_id,a.id,operation,maybeKey]):null;
  if(existing){
   if(b.confirmed_org_review!==true||b.expected_binding_version!==existing.binding_version||existing.intent_digest!==intent(operation,null,prompt,m,existing.binding_version))fail(409,'生成请求标识已用于其他媒体或课堂','media_review_conflict');
   if(existing.usage_id!==null)return {replay:true,record:existing};
   fail(409,'之前的生成请求已受理或结束，不能自动重发','media_review_request_finished');
  }
  if(!cfg?.ready)unavailablePolicy();
  if(b.confirmed_org_review!==true)fail(400,'请明确确认生成媒体先交机构人工审核','media_review_confirmation_required');
  if(b.expected_binding_version!==cfg.binding_version)fail(409,'媒体模型或审核绑定已变更，请重新确认','media_review_binding_changed');
  assertStudentAiRequest(db,req,{media:true,text:prompt});
  const perms=currentPerms(db,a.org_id,a.id);if(!perms)unavailable();
  const request_digest=reqid(b.request_id),intent_digest=intent(operation,null,prompt,m,cfg.binding_version);
  if(!claim)return {replay:false};
  ensureQuota(db,a.org_id,a.id,MAX);const at=Date.now(),review=insertRow(db,'student_media_reviews',{org_id:a.org_id,student_id:a.id,operation,request_digest,intent_digest,...m,...perms,binding_version:cfg.binding_version,format:cfg.format,sha256:null,size_bytes:0,status:'generating',created_ms:at,expires_ms:at+TTL,updated_ms:at});
  return {replay:false,record:readRow(db,review)};
 };
 if(claim)return tx(db,work);return work();
}
export function inlineGeneratedBytes(kind,value){
 // Only inline canonical bytes, never network URLs, file paths, or a sniffed
 // filename. A provider returning another format is not a delivery success.
 try{return checkedBytes(kinds[kind].format,value);}catch{fail(502,'供应商未交付可人工审核的有效内联媒体；平台未扣积分，请联系管理员核对供应商能力','media_review_output_unavailable');}
}
export function completeStudentGeneration(db,req,review,bytes,billed){
 const r=readRow(db,review.id);if(!r||r.usage_id!==null)unavailable();
 const valid=r.status==='generating'&&r.expires_ms>Date.now()&&currentProof(db,r);
 // Legitimately returned actual bytes incur one charge even if permission
 // changed in flight, but never become visible in that case.
 const sha=hash(bytes),at=Date.now();
 run(db,`UPDATE student_media_reviews SET status=?,payload=?,sha256=?,size_bytes=?,usage_id=?,points=?,balance_points=?,revision=revision+1,updated_ms=? WHERE id=? AND usage_id IS NULL`,
 [valid?'pending':(r.status==='generating'?'retired':r.status),valid?bytes:null,sha,bytes.length,billed.usage_id,billed.points,billed.balance_points,at,r.id]);
 const next=readRow(db,r.id);audit(db,req,next,valid?'generated':'retired');return next;
}
export function failStudentGeneration(db,r){
 if(r)run(db,"UPDATE student_media_reviews SET status='failed',payload=NULL,revision=revision+1,updated_ms=? WHERE id=? AND status='generating' AND usage_id IS NULL",[Date.now(),r.id]);
}
export function generationReceipt(r,model,rt){
 return {status:r.status==='pending'?'pending_review':r.status==='approved'?'approved_review':'review_unavailable',review:dto(r),model:model.name,upstream_model:rt?.upstreamModel??null,provider:rt?.provider??null,points:r.points,balance_points:r.balance_points,usage_id:r.usage_id,demo_notice:null};
}
