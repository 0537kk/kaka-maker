// Native ASR request boundary. Accept only the exact canonical local preview
// and a current verified binding, never a destination URL, source file,
// project contents, audio capture or renderer-chosen classroom source.
const crypto=require('node:crypto');
const {validUpstreamModelId}=require('./named-model.cjs');
const ASR_PATH='/api/org/ai/asr-transcribe',ASR_MEETING_TEMPLATE=ASR_PATH+'/meetings/{meetingId}';
const PROVIDER='openai-compatible-asr',MIN_SAMPLES=16000,MAX_SAMPLES=960000,MAX_BYTES=44+MAX_SAMPLES*2;
const PREFIX='data:audio/wav;base64,',hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const err=(message,code='invalid_asr_request',status=400)=>Object.assign(Error(message),{code,status});
const positive=v=>Number.isSafeInteger(v)&&v>0;
function providerHost(v){
 if(typeof v!=='string'||v.length>255||!/^(?:\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::[0-9]{1,5})?$/i.test(v))return null;
 try{const u=new URL('http://'+v);if(u.username||u.password||u.pathname!=='/'||u.search||u.hash)return null;return v.toLowerCase();}catch{return null;}
}
function normalizeAsrBinding(v){
 if(!v||v.id!=='kaka-asr'||v.modality!=='asr'||v.provider!==PROVIDER||v.demo===true||!validUpstreamModelId(v.upstream_model)||!hex(v.binding_version)||
    typeof v.provider_label!=='string'||!v.provider_label.trim()||v.provider_label.length>120||/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(v.provider_label)||
    !providerHost(v.provider_host)||!positive(v.price_per_minute)||v.price_per_minute>1_000_000||v.transcribe_path!==ASR_PATH||v.meeting_transcribe_path!==ASR_MEETING_TEMPLATE)return null;
 return {id:'kaka-asr',modality:'asr',provider:PROVIDER,provider_label:v.provider_label.trim(),provider_host:providerHost(v.provider_host),upstream_model:v.upstream_model,binding_version:v.binding_version,price_per_minute:v.price_per_minute,transcribe_path:ASR_PATH,meeting_transcribe_path:ASR_MEETING_TEMPLATE};
}
function canonicalWav(uri){
 const invalid=()=>{throw err('仅可发送已本地重编码的 1–60 秒 16kHz 单声道 PCM16 WAV 预览。','invalid_audio');};
 if(typeof uri!=='string'||!uri.startsWith(PREFIX)||uri.length>PREFIX.length+Math.ceil(MAX_BYTES/3)*4)invalid();
 const encoded=uri.slice(PREFIX.length);
 if(!encoded.length||encoded.length%4||!(/^[A-Za-z0-9+/]+={0,2}$/).test(encoded))invalid();
 const b=Buffer.from(encoded,'base64');
 if(b.length<44+MIN_SAMPLES*2||b.length>MAX_BYTES||b.toString('base64')!==encoded||b.toString('latin1',0,4)!=='RIFF'||
    b.readUInt32LE(4)!==b.length-8||b.toString('latin1',8,16)!=='WAVEfmt '||b.readUInt32LE(16)!==16||
    b.readUInt16LE(20)!==1||b.readUInt16LE(22)!==1||b.readUInt32LE(24)!==16000||b.readUInt32LE(28)!==32000||
    b.readUInt16LE(32)!==2||b.readUInt16LE(34)!==16||b.toString('latin1',36,40)!=='data'||b.readUInt32LE(40)!==b.length-44||
    (b.length-44)%2)invalid();
 const sampleCount=(b.length-44)/2;
 if(sampleCount<MIN_SAMPLES||sampleCount>MAX_SAMPLES)invalid();
 return {sampleCount,durationMs:sampleCount/16,audioHash:crypto.createHash('sha256').update(b).digest('hex')};
}
function validateAsrRequest(body,expectedAudioHash){
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['confirmed','audio_data_uri','request_id','expected_provider','expected_upstream_model','expected_binding_version','review_id'].includes(k)))
   throw err('语音转文字请求不得携带路径、URL、项目或任意额外字段。');
 if(body.confirmed!==true)throw err('必须明确同意将这段选中的语音发送给所选服务。','confirmation_required');
 if(typeof body.request_id!=='string'||!/^[A-Za-z0-9_-]{16,128}$/.test(body.request_id))throw err('语音转写请求编号不合法。','invalid_request_id');
 if(body.expected_provider!==PROVIDER||!validUpstreamModelId(body.expected_upstream_model)||!hex(body.expected_binding_version))throw err('请重新确认真实语音转写服务绑定。','asr_model_changed',409);
 if(body.review_id!==undefined&&!positive(body.review_id))throw err('审核编号无效。','invalid_media_review');
 const audio=canonicalWav(body.audio_data_uri);
 if(!hex(expectedAudioHash)||audio.audioHash!==expectedAudioHash)throw err('音频预览内容已变化，请重新选择并确认。','asr_audio_changed',409);
 return {...audio,body:{confirmed:true,audio_data_uri:body.audio_data_uri,request_id:body.request_id,expected_provider:PROVIDER,expected_upstream_model:body.expected_upstream_model,expected_binding_version:body.expected_binding_version,...(body.review_id!==undefined?{review_id:body.review_id}:{})}};
}
function matchesAsrBinding(body,b){return Boolean(b&&body.expected_provider===b.provider&&body.expected_upstream_model===b.upstream_model&&body.expected_binding_version===b.binding_version);}
function asrPoints(b,sampleCount){
 if(!b||!positive(b.price_per_minute)||b.price_per_minute>1_000_000||!positive(sampleCount)||sampleCount<MIN_SAMPLES||sampleCount>MAX_SAMPLES)throw err('音频或费用配置不正确。');
 return Math.max(1,Math.ceil(b.price_per_minute*sampleCount/960000));
}
function asrMeetingPath(id){if(!positive(id))throw err('课堂编号不合法。','invalid_meeting');return ASR_PATH+'/meetings/'+id;}
function assertAsrResult(reply,parsed,binding,source){
 const d=reply?.data;
 if(!d||d.model!=='kaka-asr'||d.provider!==binding.provider||d.upstream_model!==binding.upstream_model||d.request_id!==parsed.body.request_id||
    typeof d.text!=='string'||!d.text.trim()||d.text.length>20000||d.usage?.points!==asrPoints(binding,parsed.sampleCount)||d.usage?.duration_ms!==parsed.durationMs||
    !Number.isFinite(d.balance_points)||d.balance_points<0|| (source?(d.meeting?.id!==source.meetingId||!positive(d.meeting?.cap_per_student)):d.meeting!==null))
   throw err('服务器未返回可核对的语音转写结果及实际用量，请检查机构记录。','invalid_asr_response',502);
 return {text:d.text,model:'kaka-asr',provider:binding.provider,provider_label:binding.provider_label,provider_host:binding.provider_host,upstream_model:binding.upstream_model,
   request_id:d.request_id,usage:{duration_ms:d.usage.duration_ms,points:d.usage.points},balance_points:d.balance_points,meeting:source?{id:d.meeting.id,cap_per_student:d.meeting.cap_per_student}:null};
}
module.exports={canonicalWav,providerHost,ASR_PATH,ASR_MEETING_TEMPLATE,normalizeAsrBinding,validateAsrRequest,asrPoints,matchesAsrBinding,asrMeetingPath,assertAsrResult};
