// One native audio-in/audio-out Chat Completions request per confirmed turn.
// No ASR, text chat, or TTS subrequests. Only the current input is metered.
import {createHash,randomBytes} from 'node:crypto';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import {getProviderState,upstreamUrl,validateApiKey} from './ai-provider.js';
import {isValidCatalogModelId} from './ai-provider-catalog.js';
import {approvedConnection,customProvider} from './ai-connection-policy.js';
import {ASR_BODY_LIMIT,asrPoints,isPublicAddress,validateAsrAudio} from './asr-service.js';
import {HttpError} from './crud.js';
import {addPoints,insertRow,now,parseJson,row,run,tx} from './db.js';
import {assertPackageModel,packageModelError} from './package-entitlements.js';
import {assertStudentAiRequest} from './student-protection.js';

const ID='kaka-realtime', PATH='/api/org/ai/voice-dialogue';
const SESSION_MS=10*60*1000, MAX_TURNS=20, MAX_HISTORY=4, MAX_SAMPLES=120*16000;
const MAX_OUTPUT=6*1024*1024, MAX_BASE64=MAX_OUTPUT*4/3, MAX_RESPONSE=MAX_BASE64+65536;
const fields=new Set(['confirmed','audio_data_uri','request_id','expected_provider','expected_upstream_model','expected_binding_version','meeting_id','session_id','expected_turn']);
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const staff=req=>['teacher','org_admin'].includes(req.user?.role)&&!req.auth?.scope;
const invalidOutput=()=>new HttpError(502,'语音模型未返回有效的语音和回复文字，本轮未扣积分','upstream_bad_response');
const unreachable=()=>new HttpError(502,'语音模型连接失败，本轮未扣积分','upstream_unreachable');

function runtime(db){
  const model=row(db,"SELECT * FROM ai_models WHERE name=? AND modality='realtime' AND enabled=1",[ID]);
  if(!model||!customProvider(model.provider)||!isValidCatalogModelId(model.upstream_model))return null;
  const opts=parseJson(model.options_json,null);
  if(!opts||typeof opts!=='object'||Array.isArray(opts))return null;
  const price=model.price_per_call,voice=opts.voice===undefined?'alloy':opts.voice;
  if(!Number.isSafeInteger(price)||price<1||price>1000000||typeof voice!=='string'||!/^[A-Za-z0-9_-]{1,40}$/.test(voice))return null;
  try{
    const p=getProviderState(db,model.provider);
    if(!p?.enabled||p.protocol!=='openai'||!p.apiKey||p.keyError||!p.api_key_enc||p.provider!==model.provider)return null;
    const apiKey=validateApiKey(p.apiKey),base=approvedConnection(p.base_url,p.provider),u=new URL(base);
    const local=process.env.NODE_ENV==='test'&&u.protocol==='http:'&&u.hostname==='127.0.0.1'&&!!u.port;
    if(!local&&u.protocol!=='https:')return null;
    if(u.username||u.password||u.search||u.hash||/[?#%\\\s]/.test(base)||/\/(?:\.|\.\.)(?:\/|$)/.test(base))return null;
    const label=p.label;
    if(typeof label!=='string'||!label.trim()||label.length>100||/[\p{Cc}\p{Cf}]/u.test(label))return null;
    const info={id:ID,modality:'realtime',provider:model.provider,provider_label:label,provider_host:u.host,
      upstream_model:model.upstream_model,price_per_minute:price,voice,dialogue_path:PATH};
    if(JSON.stringify(info).includes(apiKey))return null;
    const binding_version=hash([info,base,p.api_key_enc]);
    return {info:{...info,binding_version},apiKey,base,pointsPerMinute:price};
  }catch{return null;}
}

export function voiceDialogueModelForClient(db,req,access){
  if(!staff(req)||packageModelError(access,ID))return null;
  return runtime(db)?.info??null;
}

function boundRuntime(db,b){
  const rt=runtime(db);
  if(!rt)throw new HttpError(503,'语音对话尚未配置或已停用，请联系平台管理员','model_not_configured');
  const m=rt.info;
  if(b.expected_provider!==m.provider||b.expected_upstream_model!==m.upstream_model||b.expected_binding_version!==m.binding_version)
    throw new HttpError(409,'语音供应商、模型、音色或价格已变更，请重新确认','voice_model_changed');
  return rt;
}

function validateRequest(b){
  if(!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).some(k=>!fields.has(k))||
    typeof b.request_id!=='string'||!/^[A-Za-z0-9_-]{16,128}$/.test(b.request_id)||
    typeof b.expected_provider!=='string'||typeof b.expected_upstream_model!=='string'||
    b.expected_turn!==undefined&&(!Number.isSafeInteger(b.expected_turn)||b.expected_turn<0||b.expected_turn>MAX_TURNS)||
    typeof b.expected_binding_version!=='string'||!/^[a-f0-9]{64}$/.test(b.expected_binding_version)||
    b.meeting_id!==undefined&&(!Number.isSafeInteger(b.meeting_id)||b.meeting_id<1)||
    b.session_id!==undefined&&(typeof b.session_id!=='string'||!/^[a-f0-9]{48}$/.test(b.session_id)))
    throw new HttpError(400,'请核对语音请求、课堂和会话信息','invalid_voice_request');
  if(b.confirmed!==true)throw new HttpError(400,'请确认向所示供应商发送本轮录音和对话上下文','voice_confirmation_required');
}

// Providers may insert LIST or other RIFF chunks. Strip all metadata and
// reconstruct a canonical PCM16 mono WAV before returning anything playable.
function replyWav(encoded,apiKey){
  if(typeof encoded!=='string'||encoded.length>MAX_BASE64||encoded.length%4||encoded.includes(apiKey))throw invalidOutput();
  const wav=Buffer.from(encoded,'base64');
  if(wav.length<46||wav.toString('base64')!==encoded||wav.toString('latin1',0,4)!=='RIFF'||
    wav.readUInt32LE(4)!==wav.length-8||wav.toString('latin1',8,12)!=='WAVE')throw invalidOutput();
  let fmt,pcm,chunks=0;
  for(let offset=12;offset<wav.length;){
    if(++chunks>32||offset+8>wav.length)throw invalidOutput();
    const name=wav.toString('latin1',offset,offset+4),size=wav.readUInt32LE(offset+4);
    const start=offset+8,end=start+size;
    offset=end+(size&1);
    if(offset>wav.length)throw invalidOutput();
    if(name==='fmt '){
      if(fmt||size!==16)throw invalidOutput();
      fmt=wav.subarray(start,end);
    }else if(name==='data'){
      if(pcm||!fmt||!size||size%2)throw invalidOutput();
      pcm=wav.subarray(start,end);
    }
  }
  if(!fmt||!pcm)throw invalidOutput();
  const rate=fmt.readUInt32LE(4);
  if(rate<8000||rate>48000||fmt.readUInt16LE(0)!==1||fmt.readUInt16LE(2)!==1||
    fmt.readUInt32LE(8)!==rate*2||fmt.readUInt16LE(12)!==2||fmt.readUInt16LE(14)!==16||
    pcm.length>120*rate*2||pcm.length<rate/5||pcm.includes(apiKey))throw invalidOutput();
  const header=Buffer.alloc(44);
  header.write('RIFF');header.writeUInt32LE(36+pcm.length,4);header.write('WAVEfmt ',8);
  header.writeUInt32LE(16,16);fmt.copy(header,20);header.write('data',36);header.writeUInt32LE(pcm.length,40);
  return 'data:audio/wav;base64,'+Buffer.concat([header,pcm]).toString('base64');
}

function projectReply(data,rt){
  const c=data?.choices?.[0],msg=c?.message,transcript=msg?.audio?.transcript;
  if(!Array.isArray(data?.choices)||data.choices.length!==1||data.error||msg?.role!=='assistant'||
    msg.tool_calls||msg.function_call||msg.refusal||c.finish_reason!=null&&c.finish_reason!=='stop'||
    typeof transcript!=='string'||!transcript.trim()||transcript.length>4000||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(transcript)||
    transcript.includes(rt.apiKey)||transcript.includes(rt.base))throw invalidOutput();
  // Detach the short transcript from the potentially large decoded JSON.
  return {audio_data_uri:replyWav(msg.audio.data,rt.apiKey),transcript:Buffer.from(transcript.trim()).toString('utf8')};
}

// Resolve exactly once, reject mixed public/private DNS answers and connect
// to that address while keeping hostname verification and SNI intact.
async function resolveAddress(u){
  if(process.env.NODE_ENV==='test'&&u.protocol==='http:'&&u.hostname==='127.0.0.1')return {address:'127.0.0.1',family:4};
  let timer;
  try{
    const answers=await Promise.race([
      dns.lookup(u.hostname,{all:true,verbatim:true}),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(unreachable()),5000);})
    ]);
    if(!answers.length||!answers.every(r=>isPublicAddress(r.address)))throw unreachable();
    return answers[0];
  }catch{throw unreachable();}finally{clearTimeout(timer);}
}

async function complete(rt,history,wav,revalidate){
  const dest=new URL(upstreamUrl(rt.base)),{address,family}=await resolveAddress(dest);
  const user=bytes=>({role:'user',content:[{type:'input_audio',input_audio:{format:'wav',data:bytes.toString('base64')}}]});
  const messages=[{role:'system',content:'你叫咔咔，是咔咔创客的语音创作伙伴，陪青少年做有意思的项目。用提问者的语言简短、自然地回答，每次只讲一两个要点。'}];
  for(const turn of history)messages.push(user(turn.wav),{role:'assistant',content:turn.transcript});
  messages.push(user(wav));
  const body=Buffer.from(JSON.stringify({model:rt.info.upstream_model,messages,modalities:['text','audio'],
    audio:{voice:rt.info.voice,format:'wav'},max_completion_tokens:2048,store:false,stream:false}));
  revalidate();
  const transport=dest.protocol==='https:'?https:http;
  const lookup=(_host,opts,cb)=>opts?.all?cb(null,[{address,family}]):cb(null,address,family);
  const response=await new Promise((resolve,reject)=>{
    const req=transport.request(dest,{method:'POST',agent:false,lookup,family,autoSelectFamily:false,
      servername:dest.hostname,rejectUnauthorized:true,signal:AbortSignal.timeout(120000),
      headers:{Authorization:'Bearer '+rt.apiKey,Accept:'application/json','Content-Type':'application/json','Content-Length':body.length}
    },resolve);
    req.on('error',reject);
    req.end(body);
  }).catch(()=>{throw unreachable();});
  if(response.statusCode!==200){
    response.destroy();
    throw new HttpError(response.statusCode===429?429:502,'语音供应商请求失败，本轮未扣积分','upstream_error');
  }
  try{
    let size=0;
    const chunks=[];
    for await(const chunk of response){
      size+=chunk.length;
      if(size>MAX_RESPONSE)throw invalidOutput();
      chunks.push(chunk);
    }
    const json=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
    return projectReply(JSON.parse(json),rt);
  }catch{throw invalidOutput();}
}

// Keep a rolling window in RAM only. Evict old conversations under memory
// pressure and never silently start a new one with a supplied session id.
function conversations(app){
  const sessions=new Map(),active=new Set();
  const expires=setInterval(()=>{
    for(const [id,s] of sessions)if(s.until<=Date.now())sessions.delete(id);
  },10000).unref();
  app.addHook('onClose',async()=>{clearInterval(expires);sessions.clear();});
  function prepare(id,owner,expectedTurn){
    const s=id?sessions.get(id):{id:randomBytes(24).toString('hex'),owner,turn:0,history:[]};
    if(!s||s.owner!==owner||id&&s.until<=Date.now()||expectedTurn!==undefined&&expectedTurn!==s.turn)
      throw new HttpError(409,'语音会话已失效，请开启新对话','voice_session_expired');
    if(s.turn>=MAX_TURNS)throw new HttpError(409,'已完成 20 轮，请开启新对话','voice_session_limit');
    if(active.has(s.id))throw new HttpError(409,'上一轮语音还在处理中','voice_session_busy');
    if(active.size>=8)throw new HttpError(429,'语音服务繁忙，请稍后再试','voice_busy');
    return s;
  }
  function remember(s,audio,transcript){
    const history=[...s.history,{wav:audio.wav,samples:audio.sampleCount,transcript}].slice(-MAX_HISTORY);
    let samples=history.reduce((total,t)=>total+t.samples,0);
    while(samples>MAX_SAMPLES)samples-=history.shift().samples;
    sessions.delete(s.id);
    const turn=s.turn+1;
    sessions.set(s.id,{id:s.id,owner:s.owner,turn,until:Date.now()+SESSION_MS,
      history:turn===MAX_TURNS?[]:history,samples:turn===MAX_TURNS?0:samples});
    let total=0;
    for(const item of sessions.values())total+=item.samples;
    for(const [id,item] of sessions){
      if(sessions.size<=128&&total*2<=64*1024*1024)break;
      sessions.delete(id);total-=item.samples;
    }
  }
  return {prepare,remember,active};
}

function settle(db,{orgId,userId,meetingId,key,model,audio,points,revalidate}){
  return tx(db,()=>{
    revalidate();
    const usage={duration_ms:audio.duration_ms,points,price_per_minute:model.price_per_minute};
    const usageId=insertRow(db,'usage_records',{
      org_id:orgId,user_id:userId,meeting_id:meetingId,model:ID,modality:'realtime',source:model.provider,
      input_tokens:0,output_tokens:0,points,upstream_cost:0,created_at:now(),
      detail:JSON.stringify({...usage,mode:'voice-dialogue',sample_count:audio.sampleCount,voice:model.voice,
        provider_label:model.provider_label,upstream_model:model.upstream_model,cost_basis:'仅按本轮输入录音采样时长计费，积分向上取整'})
    });
    const balance_points=addPoints(db,orgId,{userId,kind:'ai_usage',points:-points,note:'语音对话 · '+ID,refType:'voice_dialogue_usage',refId:usageId});
    const done=run(db,"UPDATE voice_dialogue_requests SET status='succeeded',usage_id=?,sample_count=?,points=?,finished_at=? WHERE org_id=? AND user_id=? AND request_id=? AND status='pending'",[usageId,audio.sampleCount,points,now(),...key]);
    if(done.changes!==1)throw new HttpError(409,'语音请求已结束','voice_request_finished');
    return {usage,balance_points};
  });
}

export function registerVoiceDialogue(app,{db,orgAny,orgOf,contextMeeting,withBudget}){
  const sessions=conversations(app);
  const onRequest=async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');
    if(process.env.NODE_ENV==='production'&&req.protocol!=='https')
      throw new HttpError(403,'语音对话必须使用 HTTPS 安全通道','voice_https_required');
  };
  app.post(PATH,{onRequest,preHandler:orgAny,bodyLimit:ASR_BODY_LIMIT,logLevel:'silent'},async req=>{
    if(!staff(req))throw new HttpError(403,'学生语音对话暂不支持逐轮审核，请改用审核后转写。没有向供应商发送录音或扣费。','student_media_review_unsupported');
    const b=req.body,orgId=orgOf(req),userId=req.user.id;
    validateRequest(b);
    assertPackageModel(db,userId,ID);
    const meeting=contextMeeting(req,b),meetingId=meeting?.id??null;
    const rt=boundRuntime(db,b),model=rt.info;
    const key=[orgId,userId,hash(b.request_id)];
    const duplicate=()=>new HttpError(409,'该请求已提交，请核对用量。不会重复发送或扣费。','voice_request_exists');
    if(row(db,'SELECT 1 FROM voice_dialogue_requests WHERE org_id=? AND user_id=? AND request_id=?',key))throw duplicate();
    const owner=hash([orgId,userId,req.headers.authorization,meetingId,model.binding_version]);
    const s=sessions.prepare(b.session_id,owner,b.expected_turn);
    const audio=validateAsrAudio(b.audio_data_uri),points=asrPoints(rt,audio);
    const revalidate=()=>{
      assertStudentAiRequest(db,req,{media:true});
      assertPackageModel(db,userId,ID);
      boundRuntime(db,b);
      if((contextMeeting(req,b,meetingId)?.id??null)!==meetingId)
        throw new HttpError(409,'当前课堂已变更，请重新确认','meeting_changed');
      if(row(db,'SELECT balance_points FROM orgs WHERE id=?',[orgId]).balance_points<points)
        throw new HttpError(402,'机构积分余额不足','insufficient_points');
    };
    return withBudget(req,orgId,meeting,points,ID,async()=>{
      const claim=run(db,"INSERT INTO voice_dialogue_requests(org_id,user_id,request_id,status,created_at) VALUES (?,?,?,'pending',?) ON CONFLICT DO NOTHING",[...key,now()]);
      if(!claim.changes)throw duplicate();
      sessions.active.add(s.id);
      try{
        const output=await complete(rt,s.history,audio.wav,revalidate);
        const billed=settle(db,{orgId,userId,meetingId,key,model,audio,points,revalidate});
        sessions.remember(s,audio,output.transcript);
        return {data:{session_id:s.id,turn:s.turn+1,request_id:b.request_id,model:ID,provider:model.provider,
          provider_label:model.provider_label,upstream_model:model.upstream_model,
          meeting:meeting?{id:meeting.id,cap_per_student:meeting.cap_per_student}:null,...output,...billed}};
      }catch(error){
        run(db,"UPDATE voice_dialogue_requests SET status='failed',finished_at=? WHERE org_id=? AND user_id=? AND request_id=? AND status='pending'",[now(),...key]);
        throw error;
      }finally{sessions.active.delete(s.id);}
    });
  });
}
