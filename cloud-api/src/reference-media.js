// Independent, explicitly confirmed Ark reference generation. Only documented
// public model IDs are eligible, never an inferred custom endpoint capability.
import {createHash} from 'node:crypto';
import {row,run,insertRow,tx,now} from './db.js';
import {HttpError} from './crud.js';
import {getMediaRuntime,getProviderState,upstreamUrl} from './ai-provider.js';
import {validateVisionImage} from './vision-input.js';
import {packageModelError} from './package-entitlements.js';
import {settleMedia} from './ai-media.js';

export const REFERENCE_ROOT='/api/org/ai/reference-media';
const IMAGES=new Set(['doubao-seedream-5-5-261028','doubao-seedream-5-0-pro-260628','doubao-seedream-5-0-flash-260915']);
const VIDEOS=new Set(['doubao-seedance-2-0-260128','doubao-seedance-2-0-fast-260128','doubao-seedance-2-0-mini-260615','doubao-seedance-2-6-261215','doubao-seedance-2-6-flash-261215','doubao-seedance-2-5-260628','doubao-seedance-2-5-flash-261115']);
const err=(status,msg,code)=>new HttpError(status,msg,code);
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const secureProvider=raw=>{try{const u=new URL(raw);return !u.username&&!u.password&&!u.hash&&!u.search&&(u.protocol==='https:'||process.env.NODE_ENV==='test'&&u.protocol==='http:'&&u.hostname==='127.0.0.1');}catch{return false;}};
export function referenceProviderFingerprint(db,provider){
 const p=getProviderState(db,provider);return hash([p.provider,p.base_url,p.api_key_enc]);
}
function runtime(db,kind){
 if(!['image','video'].includes(kind))throw err(400,'无效的参考生成类型','invalid_reference_media');
 const m=row(db,'SELECT * FROM ai_models WHERE name=?',['kaka-'+kind]);
 if(!m||m.modality!==kind||!m.enabled||m.provider!=='doubao'||!(kind==='image'?IMAGES:VIDEOS).has(m.upstream_model))
   throw err(503,'尚未绑定已核实支持参考图的真实模型，不会回退其他通道','model_not_configured');
 const rt=getMediaRuntime(db,m);
 const points=Math.max(1,Math.ceil(Number(m.price_per_call)||0));
 if(!Number.isSafeInteger(points)||points>1000000||!secureProvider(rt.baseUrl))throw err(503,'参考生成的实际供应商连接或计费配置不可用','model_not_configured');
 const modes=kind==='image'?['image_to_image']:['first_frame','reference_image'],providerFingerprint=referenceProviderFingerprint(db,rt.provider);
 const bindingVersion=hash([m.id,m.name,m.upstream_model,m.price_per_call,rt.baseUrl,providerFingerprint,modes]);
 return {...rt,kind,points,modes,bindingVersion,providerFingerprint};
}
const dto=r=>({id:r.modelRow.name,provider:r.provider,provider_label:r.label,provider_host:new URL(r.baseUrl).host,upstream_model:r.upstreamModel,modes:r.modes,price_per_call:r.points,binding_version:r.bindingVersion});
export function referenceModels(db,req,entitlement){
 if(!['teacher','org_admin'].includes(req.user?.role)||req.auth?.scope==='meeting')return [];
 return ['image','video'].flatMap(kind=>{if(packageModelError(entitlement,'kaka-'+kind))return [];try{return [dto(runtime(db,kind))];}catch(e){if(e instanceof HttpError)return [];throw e;}});
}
export function assertReferenceAdult(req){
 if(!['teacher','org_admin'].includes(req.user?.role)||req.auth?.scope==='meeting')throw err(403,'参考图生成暂未接入学生逐用途媒体审核；没有发送图片或扣费','student_media_review_unsupported');
 if(process.env.NODE_ENV==='production'&&req.protocol!=='https')throw err(403,'参考图必须使用 HTTPS 安全通道','reference_https_required');
}
export function prepareReference(db,kind,b){
 const keys=['confirmed','request_id','mode','prompt','image_data_uri','expected_provider','expected_upstream_model','expected_binding_version','expected_points','meeting_id'];
 if(!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).some(k=>!keys.includes(k))||b.confirmed!==true||
   typeof b.request_id!=='string'||!(/^[A-Za-z0-9_-]{16,128}$/).test(b.request_id)||typeof b.prompt!=='string'||!b.prompt.trim()||b.prompt.length>2000||
   typeof b.expected_binding_version!=='string'||!/^[a-f0-9]{64}$/.test(b.expected_binding_version)||
   !Number.isSafeInteger(b.expected_points)||b.expected_points<1||b.meeting_id!==undefined&&(!Number.isSafeInteger(b.meeting_id)||b.meeting_id<1))
   throw err(400,'请明确核对参考图片、描述、真实模型及预计积分','invalid_reference_media');
 const rt=runtime(db,kind);
 if(b.expected_provider!==rt.provider||b.expected_upstream_model!==rt.upstreamModel||b.expected_binding_version!==rt.bindingVersion||b.expected_points!==rt.points)
   throw err(409,'参考图模型、服务或积分已变化，请重新确认','reference_model_changed');
 if(!rt.modes.includes(b.mode))throw err(400,'该真实模型不支持所选参考方式','invalid_reference_mode');
 const p=validateVisionImage(b.image_data_uri),ratio=p.width/p.height;
 if(kind==='image'?(Math.min(p.width,p.height)<=14||ratio<1/16||ratio>16):(Math.min(p.width,p.height)<300||ratio<.4||ratio>2.5))
   throw err(400,kind==='image'?'参考图宽高均须大于14像素，宽高比1:16至16:1':'视频参考图宽高均须至少300像素，宽高比0.4至2.5','invalid_reference_dimensions');
 const prompt=b.prompt.trim();
 const body=kind==='image'?{model:rt.upstreamModel,prompt,image:b.image_data_uri,response_format:'b64_json',output_format:'png',size:'2K',watermark:true}:
   {model:rt.upstreamModel,content:[{type:'text',text:prompt},{type:'image_url',image_url:{url:b.image_data_uri},role:b.mode}]};
 return {rt,body,requestId:b.request_id,mode:b.mode};
}
function claim(db,r,orgId,userId,meetingId){
 return tx(db,()=>{
  if(row(db,'SELECT id FROM reference_media_requests WHERE org_id=? AND user_id=? AND request_id=?',[orgId,userId,r.requestId]))
   throw err(409,'此请求编号已提交，请核对用量与已有任务；不会重复发送或扣费','reference_request_exists');
  return insertRow(db,'reference_media_requests',{org_id:orgId,user_id:userId,meeting_id:meetingId,request_id:r.requestId,mode:r.mode,binding_version:r.rt.bindingVersion,provider_fingerprint:r.rt.providerFingerprint,status:'pending',created_at:now()});
 });
}
async function actualResponse(r){
 let response;
 try{
  response=await fetch(upstreamUrl(r.rt.baseUrl,r.rt.kind==='image'?'/images/generations':'/contents/generations/tasks'),{
   method:'POST',redirect:'error',headers:{Authorization:'Bearer '+r.rt.apiKey,'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify(r.body),
   signal:AbortSignal.timeout(r.rt.kind==='image'?180000:45000)});
 }catch{throw err(502,'真实参考生成连接失败，未记录平台积分扣费；供应商受理状态可能未知，请先核对记录','upstream_unreachable');}
 if(!response.ok){try{await response.body?.cancel();}catch{}throw err(response.status===429?429:502,'真实参考生成请求未成功，未记录平台积分扣费','upstream_error');}
 try{
  let count=0;const parts=[];
  for await(const chunk of response.body??[]){count+=chunk.length;if(count>12*1024*1024)throw Error('too large');parts.push(Buffer.from(chunk));}
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts)));
 }catch{throw err(502,'真实参考生成响应无效或过大，未记录平台积分扣费','upstream_bad_response');}
}
export async function executeReference(db,r,{orgId,userId,meetingId,revalidate,authTv}){
 const id=claim(db,r,orgId,userId,meetingId),rt=r.rt,model=rt.modelRow;
 try{
  revalidate();
  const payload=await actualResponse(r);
  let url=null,upstreamTaskId=null;
  if(rt.kind==='image'){
   // A valid single inline PNG is the delivery contract. No guessed image from
   // a URL, malformed payload, multi-output, placeholders or provider text.
   if(!Array.isArray(payload?.data)||payload.data.length!==1||typeof payload.data[0]?.b64_json!=='string')throw err(502,'真实模型未返回一张有效 PNG，未记录平台积分扣费','upstream_bad_response');
   url='data:image/png;base64,'+payload.data[0].b64_json;
   try{validateVisionImage(url,{generated:true});}catch{throw err(502,'真实模型未返回可安全保存的有效 PNG，未记录平台积分扣费','upstream_bad_response');}
  }else{
   upstreamTaskId=payload?.id;
   if(typeof upstreamTaskId!=='string'||!(/^[A-Za-z0-9_.:-]{1,256}$/).test(upstreamTaskId))throw err(502,'真实模型未返回任务编号，未记录平台积分扣费','upstream_bad_response');
  }
  const result=tx(db,()=>{
   const stamp=now();
   const current=row(db,'SELECT role,org_id,token_version,status FROM users WHERE id=?',[userId]);
   const withheld=!current||current.org_id!==orgId||!['teacher','org_admin'].includes(current.role)||current.status!=='active'||Number(current.token_version||0)!==authTv;
   const jobId=upstreamTaskId?insertRow(db,'ai_media_jobs',{org_id:orgId,user_id:userId,provider:rt.provider,model_name:model.name,upstream_model:rt.upstreamModel,upstream_task_id:upstreamTaskId,status:'submitted',points:rt.points,settled:1,refunded:0,student_review_required:withheld?1:0,created_at:stamp,updated_at:stamp}):null;
   const billed=settleMedia(db,{model,rt,orgId,userId,meetingId,points:rt.points,modality:rt.kind,detail:{mode:r.mode,...(jobId?{job_id:jobId,video_task_status:'submitted'}:{images:1})}});
   if(jobId)run(db,'UPDATE ai_media_jobs SET balance_points=?,usage_id=? WHERE id=?',[billed.balance_points,billed.usage_id,jobId]);
   run(db,"UPDATE reference_media_requests SET status='succeeded',usage_id=?,job_id=?,finished_at=? WHERE id=?",[billed.usage_id,jobId,stamp,id]);
   return {...(jobId?{status:'queued',task_id:jobId}:{url}),model:model.name,provider:rt.provider,provider_label:rt.label,upstream_model:rt.upstreamModel,...billed,request_id:r.requestId};
  });
  // An already accepted operation remains accounted only against its
  // original identity/context; never expose stale content after revocation.
  revalidate({delivery:true});
  return result;
 }catch(e){run(db,"UPDATE reference_media_requests SET status='failed',finished_at=? WHERE id=? AND status='pending'",[now(),id]);throw e;}
}
