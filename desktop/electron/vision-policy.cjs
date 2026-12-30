// Vision is an independent explicitly confirmed call, never a Hermes model.
// This main-process boundary accepts only one sanitized bounded PNG and an
// exact server binding fingerprint. It never reads a renderer-supplied path.
const {isCustomProvider,validUpstreamModelId}=require('./named-model.cjs');
const VISION_PATH='/api/org/ai/vision-analyze';
const VISION_MEETING_PATH=VISION_PATH+'/meetings/:meetingId';
const MAX_BYTES=5*1024*1024,MAX_EDGE=2048;
const PROVIDER_LABELS={doubao:'豆包',deepseek:'DeepSeek'};
const err=(message,code='invalid_vision_input',status=400)=>Object.assign(new Error(message),{code,status});
const clean=(v,max)=>typeof v==='string'?v.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,max):'';
function normalizeVisionBinding(v){
  if(!v||!['kaka-chat','kaka-vision'].includes(v.id)||v.modality!=='vision'||v.demo!==false||!(Object.hasOwn(PROVIDER_LABELS,v.provider)||isCustomProvider(v.provider))||
    !validUpstreamModelId(v.upstream_model)||v.analyze_path!==VISION_PATH||v.meeting_analyze_path!==VISION_MEETING_PATH||
    typeof v.binding_version!=='string'||!/^[a-f0-9]{64}$/.test(v.binding_version))return null;
  return {id:v.id,modality:'vision',demo:false,provider:v.provider,provider_label:PROVIDER_LABELS[v.provider]||v.provider,upstream_model:v.upstream_model,analyze_path:VISION_PATH,meeting_analyze_path:VISION_MEETING_PATH,binding_version:v.binding_version,label:clean(v.label,120)||'图片理解',description:clean(v.description,200)};
}
function checkPng(buf){
  if(buf.length<45||buf.length>MAX_BYTES||!buf.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))throw err('请选择本地重编码后的 PNG 图片。','invalid_image');
  let position=8,width=0,height=0,seenData=false,ended=false,seenHeader=false,seenPalette=false,seenTransparency=false;
  while(position+12<=buf.length){
    const len=buf.readUInt32BE(position),type=buf.toString('ascii',position+4,position+8),data=position+8,end=data+len+4;
    if(end>buf.length)throw err('PNG 图片格式不完整。','invalid_image');
    if(!seenHeader){
      if(type!=='IHDR'||len!==13)throw err('PNG 图片格式不正确。','invalid_image');
      width=buf.readUInt32BE(data);height=buf.readUInt32BE(data+4);
      if(!width||!height||width>MAX_EDGE||height>MAX_EDGE)throw err('PNG 尺寸不能超过 2048×2048。','invalid_image');
      seenHeader=true;
    }else if(type==='IDAT'){seenData=true;}
    else if(type==='PLTE'&&!seenData&&!seenPalette){seenPalette=true;}
    else if(type==='tRNS'&&!seenData&&!seenTransparency){seenTransparency=true;}
    else if(type==='IEND'&&len===0&&seenData){ended=true;position=end;break;}
    else throw err('图片必须先本地重编码为没有元数据的 PNG。','invalid_image');
    position=end;
  }
  if(!ended||position!==buf.length)throw err('PNG 图片格式不完整。','invalid_image');
  return {width,height};
}
function validateVisionPayload(body){
  if(!body||typeof body!=='object'||Array.isArray(body)||body.confirmed!==true)throw err('必须明确确认只共享选中的图片及问题。','confirmation_required');
  const keys=['confirmed','question','image_data_uri','expected_provider','expected_upstream_model','expected_binding_version','meeting_id','review_id'];
  if(Object.keys(body).some(k=>!keys.includes(k)))throw err('图片理解请求不能包含文件路径、链接或额外字段。');
  if(typeof body.question!=='string'||!body.question.trim()||body.question.length>2000)throw err('问题应为 1–2000 字。','invalid_question');
  if(!(Object.hasOwn(PROVIDER_LABELS,body.expected_provider)||isCustomProvider(body.expected_provider))||!validUpstreamModelId(body.expected_upstream_model)||typeof body.expected_binding_version!=='string'||!/^[a-f0-9]{64}$/.test(body.expected_binding_version))throw err('缺少需明确确认的视觉模型绑定。','vision_model_changed',409);
  const prefix='data:image/png;base64,',encoded=body.image_data_uri;
  if(typeof encoded!=='string'||!encoded.startsWith(prefix)||encoded.length>prefix.length+Math.ceil(MAX_BYTES/3)*4)throw err('请提供不超过 5 MiB 的 PNG 图片。','invalid_image');
  const base64=encoded.slice(prefix.length);
  if(base64.length%4!==0||!(/^[A-Za-z0-9+/]+={0,2}$/).test(base64))throw err('图片编码不正确。','invalid_image');
  const bytes=Buffer.from(base64,'base64');
  if(bytes.toString('base64')!==base64)throw err('图片编码不正确。','invalid_image');
  checkPng(bytes);
  if(body.meeting_id!==undefined&&(!Number.isSafeInteger(body.meeting_id)||body.meeting_id<1))throw err('课堂编号不正确。','invalid_meeting');
  if(body.review_id!==undefined&&(!Number.isSafeInteger(body.review_id)||body.review_id<1))throw err('审核编号无效。','invalid_media_review');
  return {confirmed:true,question:body.question.trim(),image_data_uri:encoded,expected_provider:body.expected_provider,expected_upstream_model:body.expected_upstream_model,expected_binding_version:body.expected_binding_version,...(body.meeting_id!==undefined?{meeting_id:body.meeting_id}:{}),...(body.review_id!==undefined?{review_id:body.review_id}:{})};
}
function matchesVisionBinding(payload,v){
  return Boolean(v&&payload.expected_provider===v.provider&&payload.expected_upstream_model===v.upstream_model&&payload.expected_binding_version===v.binding_version);
}
function visionMeetingPath(meetingId){if(!Number.isSafeInteger(meetingId)||meetingId<1)throw err('课堂编号不正确。','invalid_meeting');return VISION_PATH+'/meetings/'+meetingId;}
module.exports={VISION_PATH,VISION_MEETING_PATH,normalizeVisionBinding,validateVisionPayload,matchesVisionBinding,visionMeetingPath};
