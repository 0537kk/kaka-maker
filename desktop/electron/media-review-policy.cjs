// Strict fixed student media-review protocol. No renderer URL or token.
const crypto=require('node:crypto');
const {isCustomProvider}=require('./named-model.cjs');
const ROOT='/api/org/media-reviews',HASH=/^[a-f0-9]{64}$/,RID=/^[A-Za-z0-9_-]{16,128}$/;
const OPS={vision_input:'png',asr_input:'wav',image_output:'png',audio_output:'wav'};
const STATES=['generating','pending','approved','rejected','consumed','expired','retired','failed'];
const modelNames={image:'kaka-image',audio:'kaka-voice',video:'kaka-video'};
const positive=n=>Number.isSafeInteger(n)&&n>0;
const nullable=n=>n===null||positive(n);
const count=n=>Number.isSafeInteger(n)&&n>=0;
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const err=(message='无法核对学生媒体审核记录，请刷新。',code='media_review_invalid',status=409)=>Object.assign(Error(message),{code,status});
const iso=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
function normalizeReview(v,student,meeting){
 if(!v||!positive(v.id)||v.student_id!==student||!Object.hasOwn(OPS,v.operation)||v.format!==OPS[v.operation]||v.direction!==(v.operation.endsWith('_input')?'input':'output')||
 !STATES.includes(v.status)||!positive(v.revision)||!count(v.size_bytes)||v.size_bytes>5*1024*1024||v.meeting_id!==meeting||!iso(v.created_at)||!iso(v.expires_at)||Date.parse(v.expires_at)<=Date.parse(v.created_at)||
 v.reviewed_at!==null&&!iso(v.reviewed_at)||!nullable(v.usage_id)||v.points!==null&&!count(v.points)||v.balance_points!==null&&!count(v.balance_points)||
 v.sha256!==null&&(typeof v.sha256!=='string'||!HASH.test(v.sha256))||['pending','approved'].includes(v.status)&&(!v.sha256||!positive(v.size_bytes))||
 v.status==='approved'&&(!v.reviewed_at||v.revision<2))throw err();
 return Object.fromEntries(['id','student_id','operation','direction','status','revision','format','sha256','size_bytes','meeting_id','created_at','expires_at','reviewed_at','usage_id','points','balance_points'].map(k=>[k,v[k]]));
}
function normalizePolicy(v){
 if(!v||typeof v!=='object')throw err('学生媒体审核配置未核实。');
 const out={};
 for(const kind of ['image','audio','video']){
  const p=v[kind],format=kind==='image'?'png':kind==='audio'?'wav':null;
  if(!p||p.model!==modelNames[kind]||p.format!==format||typeof p.ready!=='boolean'||typeof p.enabled!=='boolean'||kind==='video'&&(p.ready||p.enabled)||
   p.ready&&(!p.enabled||!(p.provider==='doubao'||isCustomProvider(p.provider))||typeof p.upstream_model!=='string'||! /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(p.upstream_model)||typeof p.binding_version!=='string'||!HASH.test(p.binding_version)))throw err('学生媒体审核配置未核实。');
  out[kind]={ready:p.ready,enabled:p.enabled,model:p.model,format,provider:p.ready?p.provider:null,upstream_model:p.ready?p.upstream_model:null,binding_version:p.ready?p.binding_version:null};
 }
 return out;
}
function generationBody(body,kind,cfg){
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['prompt','model','request_id','confirmed_org_review','expected_binding_version'].includes(k))||!['image','audio'].includes(kind)||!cfg?.ready||body.model!==modelNames[kind]||body.model!==cfg.model||
 body.confirmed_org_review!==true||typeof body.request_id!=='string'||!RID.test(body.request_id)||typeof body.expected_binding_version!=='string'||body.expected_binding_version!==cfg.binding_version||!HASH.test(body.expected_binding_version)||typeof body.prompt!=='string'||!body.prompt.trim()||body.prompt.length>2000)throw err('须明确确认当前模型与机构人工媒体审核；学生视频审核当前未开通。','student_media_review_unavailable',403);
 return {...body,prompt:body.prompt.trim()};
}
function normalizeGeneration(v,student,meeting){
 const r=normalizeReview(v?.review,student,meeting);
 if(!r.operation.endsWith('_output')||!['pending_review','approved_review','review_unavailable'].includes(v.status)||!positive(v.usage_id)||r.usage_id!==v.usage_id||r.points!==v.points||r.balance_points!==v.balance_points||!count(v.points)||!count(v.balance_points)||v.model!==modelNames[r.operation==='image_output'?'image':'audio'])throw err();
 return {status:v.status,review:r,points:v.points,balance_points:v.balance_points,usage_id:v.usage_id,model:v.model};
}
function assertSaveReview(r,expectedHash){
 if(r.direction!=='output'||!['image_output','audio_output'].includes(r.operation)||r.status!=='approved'||!positive(r.usage_id)||!r.sha256||r.sha256!==expectedHash||Date.parse(r.expires_at)<=Date.now())throw err('只能保存本人已通过且未过期的确切审核媒体。','media_review_unavailable');
 return r.format==='png'?'image':'audio';
}
module.exports={ROOT,HASH,RID,positive,sha,err,normalizeReview,normalizePolicy,generationBody,normalizeGeneration,assertSaveReview};
