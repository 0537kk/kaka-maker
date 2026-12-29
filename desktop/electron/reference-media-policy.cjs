const {createHash}=require('node:crypto');
const {validateVisionPayload}=require('./vision-policy.cjs');
const {decodeMediaDataUrl,validateMediaUrl}=require('./media-assets.cjs');
const ROOT='/api/org/ai/reference-media',hash=/^[a-f0-9]{64}$/;
const err=(message,code='invalid_reference_media',status=400)=>Object.assign(Error(message),{code,status});
function referencePath(kind,meetingId=null){
 if(!['image','video'].includes(kind)||meetingId!==null&&(!Number.isSafeInteger(meetingId)||meetingId<1))throw err('参考生成入口或课堂无效。');
 return ROOT+'/'+kind+(meetingId===null?'':'/meetings/'+meetingId);
}
function normalizeReferenceModels(list){
 if(!Array.isArray(list))return [];
 const result=[];
 for(const v of list){
  if(!v||!['kaka-image','kaka-video'].includes(v.id)||v.provider!=='doubao'||v.provider_label!=='豆包'||typeof v.provider_host!=='string'||v.provider_host.length>255||
    !/^(?:\[[a-f0-9:.]+\]|[a-z0-9.-]+)(?::\d{1,5})?$/i.test(v.provider_host)||
    typeof v.upstream_model!=='string'||!/^[A-Za-z0-9._:-]{1,128}$/.test(v.upstream_model)||
    typeof v.binding_version!=='string'||!hash.test(v.binding_version)||!Number.isSafeInteger(v.price_per_call)||v.price_per_call<1||v.price_per_call>1000000||
    !Array.isArray(v.modes)||!v.modes.length||new Set(v.modes).size!==v.modes.length||v.modes.some(x=>!(v.id==='kaka-image'?['image_to_image']:['first_frame','reference_image']).includes(x)))continue;
  if(result.some(x=>x.id===v.id))throw err('服务端返回重复参考模型。','reference_model_changed',409);
  result.push({id:v.id,provider:v.provider,provider_label:v.provider_label,provider_host:v.provider_host,upstream_model:v.upstream_model,modes:[...v.modes],price_per_call:v.price_per_call,binding_version:v.binding_version});
 }
 return result;
}
function referenceBindingMatches(input,binding){
 return !!binding&&binding.modes.includes(input.mode)&&input.expected_provider===binding.provider&&input.expected_upstream_model===binding.upstream_model&&input.expected_binding_version===binding.binding_version&&input.expected_points===binding.price_per_call;
}
function prepareReferenceInput(input,expectedImageHash){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['confirmed','request_id','mode','prompt','image_data_uri','expected_provider','expected_upstream_model','expected_binding_version','expected_points'].includes(k))||
   typeof input.request_id!=='string'||!(/^[A-Za-z0-9_-]{16,128}$/).test(input.request_id)||!Number.isSafeInteger(input.expected_points)||input.expected_points<1||!['image_to_image','first_frame','reference_image'].includes(input.mode))
   throw err('参考生成必须明确选中单张图片、方式、真实模型和预计积分。');
 const v=validateVisionPayload({confirmed:input.confirmed,question:input.prompt,image_data_uri:input.image_data_uri,expected_provider:input.expected_provider,expected_upstream_model:input.expected_upstream_model,expected_binding_version:input.expected_binding_version});
 if(typeof expectedImageHash!=='string'||!hash.test(expectedImageHash)||createHash('sha256').update(Buffer.from(v.image_data_uri.split(',')[1],'base64')).digest('hex')!==expectedImageHash)throw err('已选参考图片与确认的内容不一致。','reference_image_changed',409);
 return {confirmed:true,request_id:input.request_id,mode:input.mode,prompt:v.question,image_data_uri:v.image_data_uri,expected_provider:v.expected_provider,expected_upstream_model:v.expected_upstream_model,expected_binding_version:v.expected_binding_version,expected_points:input.expected_points};
}
function checkReferenceResult(payload,binding,id){
 const d=payload?.data;
 if(!d||d.model!==binding.id||d.provider!==binding.provider||d.upstream_model!==binding.upstream_model||d.points!==binding.price_per_call||d.request_id!==id)
   throw err('服务端未确认真实生成结果及积分，请核对记录。','invalid_reference_response',502);
 if(binding.id==='kaka-image'){
   if(typeof d.url!=='string'||!d.url.startsWith('data:image/png;base64,')||d.url.length>12*1024*1024)throw err('生成图片未返回安全的 PNG。','invalid_reference_response',502);
   decodeMediaDataUrl('image',d.url);return {kind:'image',url:d.url,status:'succeeded',points:d.points};
 }
 if(!Number.isSafeInteger(d.task_id)||d.task_id<1||!['queued','running','submitted','pending'].includes(d.status))throw err('真实视频任务编号未经确认。','invalid_reference_response',502);
 return {kind:'video',taskId:d.task_id,status:d.status,points:d.points};
}
function checkReferencePoll(payload,receipt){
 const d=payload?.data;
 if(!d||d.task_id!==receipt.taskId||d.model!==receipt.binding.id)throw err('视频结果不匹配已提交任务。','invalid_reference_response',502);
 if(['failed','expired'].includes(d.status)&&d.refunded===true&&d.points===0)return {status:d.status,refunded:true,points:0};
 if(d.points!==receipt.binding.price_per_call)throw err('真实任务用量与已提交记录不符。','invalid_reference_response',502);
 if(d.status==='succeeded'){
  if(d.provider!==receipt.binding.provider||d.upstream_model!==receipt.binding.upstream_model)throw err('视频模型结果不匹配已提交任务。','invalid_reference_response',502);
  const url=validateMediaUrl(d.url,false);if(url.hash)throw err('视频地址无效。','invalid_reference_response',502);
  return {status:d.status,url:url.href,points:d.points};
 }
 if(!['queued','running','submitted','pending'].includes(d.status))throw err('真实任务状态无法核对。','invalid_reference_response',502);
 return {status:d.status,points:d.points};
}
module.exports={ROOT,referencePath,normalizeReferenceModels,referenceBindingMatches,prepareReferenceInput,checkReferenceResult,checkReferencePoll};
