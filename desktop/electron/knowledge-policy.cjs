// Knowledge chunks are opaque versioned references. Main never accepts
// document text from the renderer, never composes a Hermes instruction and
// never invokes tools for knowledge answers.
const crypto=require('node:crypto');
const {isCustomProvider,validUpstreamModelId}=require('./named-model.cjs');
const ROOT='/api/org/knowledge';
const ANSWER_PATH=ROOT+'/answer';
const MEETING_TEMPLATE=ANSWER_PATH+'/meetings/:meetingId';
const PROVIDER_LABELS={deepseek:'DeepSeek',doubao:'豆包'};
const SLOTS=new Set(['kaka-chat']);
const HASH=/^[a-f0-9]{64}$/;
const REF_KEYS=['kb_id','doc_id','start','end','content_hash','excerpt_hash'];
const positive=v=>Number.isSafeInteger(v)&&v>0;
const nonnegative=v=>Number.isSafeInteger(v)&&v>=0;
const problem=(message,code='invalid_knowledge_reference',status=400)=>Object.assign(new Error(message),{code,status});
const hash=v=>typeof v==='string'&&HASH.test(v);
function readRef(r){
  if(!r||typeof r!=='object'||Array.isArray(r)||Object.keys(r).length!==REF_KEYS.length||REF_KEYS.some(k=>!Object.hasOwn(r,k))||!positive(r.kb_id)||!positive(r.doc_id)||
    !nonnegative(r.start)||!positive(r.end)||r.end<=r.start||r.end-r.start>800||!hash(r.content_hash)||!hash(r.excerpt_hash))throw problem('知识引用格式不正确，请重新从检索结果选择。');
  return Object.fromEntries(REF_KEYS.map(k=>[k,r[k]]));
}
const refKey=r=>JSON.stringify(REF_KEYS.map(k=>r[k]));
function normalizeRefs(refs){
  if(!Array.isArray(refs)||!refs.length||refs.length>5)throw problem('请选择 1–5 个真实知识片段。');
  const out=refs.map(readRef);
  if(new Set(out.map(refKey)).size!==out.length||out.reduce((n,r)=>n+r.end-r.start,0)>4000)throw problem('引用重复或总字符超过 4000。');
  return out;
}
function normalizePin(p){
  if(!p||typeof p!=='object'||!SLOTS.has(p.id)||!(Object.hasOwn(PROVIDER_LABELS,p.provider)||isCustomProvider(p.provider))||!validUpstreamModelId(p.upstream_model)||!hash(p.binding_version))return null;
  return {id:p.id,provider:p.provider,upstream_model:p.upstream_model,binding_version:p.binding_version};
}
function normalizeKnowledgeModels(raw){
  const rows=Array.isArray(raw?.knowledge_models)?raw.knowledge_models:[];
  const out=[];
  for(const r of rows){const p=normalizePin(r);if(!p||r.answer_path!==ANSWER_PATH||r.meeting_answer_path!==MEETING_TEMPLATE||out.some(x=>x.id===p.id))continue;
    out.push({...p,provider_label:PROVIDER_LABELS[p.provider]||p.provider,answer_path:ANSWER_PATH,meeting_answer_path:MEETING_TEMPLATE});
  }
  return out;
}
function samePin(a,b){
  return Boolean(a&&b&&a.id===b.id&&a.provider===b.provider&&a.upstream_model===b.upstream_model&&a.binding_version===b.binding_version);
}
function validateKnowledgeSend({instruction,refs,confirmed,confirmedModel}={}){
  if(confirmed!==true)throw problem('请确认仅发送已选择的知识片段给当前真实模型。','knowledge_confirmation_required');
  if(typeof instruction!=='string'||!instruction.trim()||instruction.length>2000)throw problem('引用问答的问题应为 1–2000 字。','invalid_question');
  const pin=normalizePin(confirmedModel);
  if(!pin)throw problem('请选择已配置的真实对话模型并明确确认引用。','knowledge_model_required',409);
  return {question:instruction.trim(),refs:normalizeRefs(refs),pin};
}
function assertResolvedReferences(reply,refs){
  const d=reply?.data,rows=d?.results;
  if(d?.method!=='keyword-bigram'||!Array.isArray(rows)||rows.length!==refs.length)throw problem('服务器未确认全部引用，请重新检索选择。','knowledge_reference_stale',409);
  const expected=new Set(refs.map(refKey)),seen=new Set();
  for(const s of rows){
    const r=readRef(s?.ref),key=refKey(r);
    if(!expected.has(key)||seen.has(key)||REF_KEYS.some(k=>s[k]!==r[k])||typeof s.excerpt!=='string'||s.excerpt.length!==r.end-r.start||
      crypto.createHash('sha256').update(s.excerpt,'utf8').digest('hex')!==r.excerpt_hash)throw problem('知识片段已变化，请重新检索选择。','knowledge_reference_stale',409);
    seen.add(key);
  }
  return true;
}
function assertKnowledgeAnswer(reply,refs,pin){
  const a=reply?.data;
  if(!a||a.model!==pin.id||a.provider!==pin.provider||a.upstream_model!==pin.upstream_model||
    typeof a.text!=='string'||!a.text.trim()||!a.usage||typeof a.usage.points!=='number'||!Number.isFinite(a.usage.points)||a.usage.points<0)throw problem('服务器未返回可核对的引用回答，请查看用量记录。','knowledge_answer_invalid',502);
  assertResolvedReferences({data:{method:'keyword-bigram',results:a.references}},refs);
  // Only expose literal response text and exact cited excerpts; no tool calls,
  // commands, links, arbitrary action fields or model history are returned.
  const tokens=v=>nonnegative(v)?v:null;
  const references=a.references.map(s=>({...readRef(s.ref),ref:readRef(s.ref),kb_name:typeof s.kb_name==='string'?s.kb_name.slice(0,300):'',doc_title:typeof s.doc_title==='string'?s.doc_title.slice(0,300):'',excerpt:s.excerpt}));
  return {text:a.text.slice(0,40000),truncated:a.text.length>40000,model:pin.id,provider:pin.provider,provider_label:PROVIDER_LABELS[pin.provider]||pin.provider,upstream_model:pin.upstream_model,references,usage:{points:a.usage.points,input_tokens:tokens(a.usage.input_tokens),output_tokens:tokens(a.usage.output_tokens)}};
}
function knowledgeAnswerPath(meetingId=null){if(meetingId===null)return ANSWER_PATH;if(!positive(meetingId))throw problem('课堂编号不正确。','invalid_meeting');return ANSWER_PATH+'/meetings/'+meetingId;}
module.exports={ROOT,ANSWER_PATH,normalizeKnowledgeModels,validateKnowledgeSend,assertResolvedReferences,assertKnowledgeAnswer,samePin,knowledgeAnswerPath};
