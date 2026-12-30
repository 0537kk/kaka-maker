// Only the main process can associate a server conversation with a particular
// activated project. The renderer knows a local dialog ID, never a session ID.
const {validUpstreamModelId,isCustomProvider}=require('./named-model.cjs');
const {canonicalWav,providerHost,asrPoints}=require('./asr-policy.cjs');
const {assertPackagePaid,normalizePackageEntitlement}=require('./package-entitlement.cjs');

const PATH='/api/org/ai/voice-dialogue';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const uuid=value=>typeof value==='string'&&UUID.test(value);
const fail=(message,code='invalid_voice_request',status=400)=>{throw Object.assign(Error(message),{code,status});};
const plain=value=>typeof value==='string'&&value.trim()&&value.length<=120&&!/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value);
const keys=(value,names)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===names.length&&names.every(k=>Object.hasOwn(value,k));
const scopeFields=['projectId','expectedEpoch','expectedGeneration','dialogId'];
function normalizeBinding(v){
  if(!v||v.id!=='kaka-realtime'||v.modality!=='realtime'||v.demo===true||v.enabled===false||!isCustomProvider(v.provider)||!plain(v.provider_label)||
     !providerHost(v.provider_host)||!validUpstreamModelId(v.upstream_model)||!plain(v.voice)||!/^[A-Za-z0-9_-]{1,40}$/.test(v.voice)||v.dialogue_path!==PATH||
     typeof v.binding_version!=='string'||!/^[0-9a-f]{64}$/.test(v.binding_version)||
     !Number.isSafeInteger(v.price_per_minute)||v.price_per_minute<1||v.price_per_minute>1_000_000)return null;
  return {id:v.id,modality:v.modality,provider:v.provider,provider_label:v.provider_label,provider_host:providerHost(v.provider_host),upstream_model:v.upstream_model,
    binding_version:v.binding_version,price_per_minute:v.price_per_minute,voice:v.voice,dialogue_path:PATH};
}

function validReplyAudio(uri){
  const prefix='data:audio/wav;base64,',limit=6*1024*1024;
  if(typeof uri!=='string'||!uri.startsWith(prefix)||uri.length>prefix.length+limit*4/3)return false;
  const encoded=uri.slice(prefix.length),b=Buffer.from(encoded,'base64');
  if(b.length<46||b.length%2||b.toString('base64')!==encoded)return false;
  const hz=b.readUInt32LE(24);
  return hz>=8000&&hz<=48000&&b.length-44<=hz*2*120&&b.toString('latin1',0,4)==='RIFF'&&
    b.readUInt32LE(4)===b.length-8&&b.toString('latin1',8,16)==='WAVEfmt '&&b.readUInt32LE(16)===16&&
    b.readUInt16LE(20)===1&&b.readUInt16LE(22)===1&&b.readUInt32LE(28)===2*hz&&b.readUInt16LE(32)===2&&
    b.readUInt16LE(34)===16&&b.toString('latin1',36,40)==='data'&&b.readUInt32LE(40)===b.length-44;
}
function checkedResult(v,conversation,requestId,clip){
  const {binding,sessionId,turn}=conversation;
  if(!v||v.model!==binding.id||v.provider!==binding.provider||v.upstream_model!==binding.upstream_model||
     v.request_id!==requestId||typeof v.session_id!=='string'||!/^[a-f0-9]{48}$/.test(v.session_id)||sessionId&&v.session_id!==sessionId||
     v.turn!==turn+1||(conversation.meetingId?v.meeting?.id!==conversation.meetingId:v.meeting!==null)||v.usage?.duration_ms!==clip.durationMs||v.usage?.points!==asrPoints(binding,clip.sampleCount)||
     v.usage?.price_per_minute!==binding.price_per_minute||!Number.isFinite(v.balance_points)||v.balance_points<0||
     typeof v.transcript!=='string'||!v.transcript.trim()||v.transcript.length>4000||!validReplyAudio(v.audio_data_uri))
    fail('语音回复或费用无法核对，请查看用量记录。','invalid_voice_response',502);
  return {turn:v.turn,requestId,transcript:v.transcript,audioDataUri:v.audio_data_uri,durationMs:clip.durationMs,points:v.usage.points,balancePoints:v.balance_points};
}

function createVoiceDialogue({checkProject,checkClassroom,idle,cloudFetch}){
  let conversation=null,operation=null;
  function retire(){
    conversation=null;
    operation?.abort();
    operation=null;
  }
  function check(env,c){
    if(c!==conversation)fail('语音对话已经结束。','voice_cancelled',409);
    const source=checkProject(env);
    if(JSON.stringify(source)!==c.source)fail('课堂来源已变化。','invalid_classroom',409);
  }
  async function getBinding(env,c,signal){
    const r=await cloudFetch('GET','/api/org/ai/runtime-config',undefined,5000,undefined,{noRedirect:true,signal});
    check(env,c);
    if(!r.ok)fail(r.error?.message||'无法核对语音服务。',r.error?.code||'network_error',r.status||503);
    assertPackagePaid(normalizePackageEntitlement(r.data?.data?.package_entitlement),'kaka-realtime');
    const binding=normalizeBinding(r.data?.data?.voice_dialogue_model);
    if(!binding)fail('当前机构尚未开通语音对话，请联系管理员。','model_not_configured',503);
    return binding;
  }
  async function request(action,env){
    let op;
    try{
      const fields=action==='turn'?[...scopeFields,'confirmed','requestId','expectedTurn','audioDataUri','expectedAudioHash','binding','estimatedPoints']:scopeFields;
      if(!keys(env,fields)||!uuid(env.dialogId))fail('语音对话请求无效。');
      const key=JSON.stringify(scopeFields.map(k=>env[k]));
      if(action==='end'){
        if(key===conversation?.key)retire();
        return {ok:true};
      }
      const source=checkProject(env);
      if(!idle())fail('请先结束其他创作或录音。','voice_busy',409);
      if(action==='config'){
        const c={key,source:JSON.stringify(source),meetingId:source?.meetingId,turn:0,sessionId:null};
        conversation=c;
        c.binding=await getBinding(env,c);
        return {ok:true,data:c.binding};
      }
      const c=conversation;
      if(!c?.binding||c.key!==key||c.turn!==env.expectedTurn)fail('请重新打开语音对话。','voice_session_expired',409);
      if(c.turn>=20)fail('已完成 20 轮，请开启新对话。','voice_session_limit',409);
      check(env,c);
      if(env.confirmed!==true||!uuid(env.requestId))fail('请明确确认这一轮语音。','confirmation_required');
      const clip=canonicalWav(env.audioDataUri);
      if(clip.audioHash!==env.expectedAudioHash)fail('录音预览已发生变化。','voice_audio_changed',409);
      const b=c.binding;
      if(!keys(env.binding,Object.keys(b))||Object.keys(b).some(k=>b[k]!==env.binding[k])||env.estimatedPoints!==asrPoints(b,clip.sampleCount))
        fail('请重新确认语音服务和预计积分。','voice_quote_changed',409);
      op=new AbortController();operation=op;
      if(source)await checkClassroom(source,env.expectedEpoch,{needsQuota:true});
      check(env,c);
      const latest=await getBinding(env,c,op.signal);
      if(Object.keys(b).some(k=>b[k]!==latest[k]))fail('服务或价格已更改，请开启新对话。','voice_model_changed',409);
      check(env,c);
      const body={confirmed:true,expected_turn:c.turn,audio_data_uri:env.audioDataUri,request_id:env.requestId,expected_provider:b.provider,
        expected_upstream_model:b.upstream_model,expected_binding_version:b.binding_version,
        ...(source?{meeting_id:source.meetingId}:{}),...(c.sessionId?{session_id:c.sessionId}:{})};
      const r=await cloudFetch('POST',PATH,body,150000,undefined,{signal:op.signal,noRedirect:true,noStore:true,maxResponseBytes:9*1024*1024});
      check(env,c);
      if(!r.ok)return r;
      const result=checkedResult(r.data?.data,c,env.requestId,clip);
      c.sessionId=r.data.data.session_id;
      c.turn=result.turn;
      return {ok:true,data:result};
    }catch(e){
      return {ok:false,status:e.status||409,error:{code:e.code||'voice_unavailable',message:e.message||'未能完成语音对话。'}};
    }finally{if(operation===op)operation=null;}
  }
  return {request,retire,busy:()=>!!operation};
}
module.exports={createVoiceDialogue,normalizeBinding,PATH};
