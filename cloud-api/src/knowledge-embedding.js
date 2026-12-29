// Explicit, optional manager-only real embedding operations. Default lexical
// search remains local. No arbitrary endpoint, automatic indexing, user IDs,
// student content or server-wide history leaves this service.
import {createHash} from 'node:crypto';
import {row,rows,run,tx,insertRow,now} from './db.js';
import {HttpError} from './crud.js';
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const fail=(status,message,code)=>new HttpError(status,message,code);
export const MAX_EMBED_CHUNKS=64,MAX_EMBED_DOCS=128,MAX_EMBED_TOTAL=4096;
const MODELS={'text-embedding-3-small':1536,'text-embedding-3-large':3072};
export function embeddingRuntime(env=process.env){
 if(env.KAKA_KNOWLEDGE_EMBEDDING_ENABLED!=='true')return null;
 const endpoint=env.KAKA_KNOWLEDGE_EMBEDDING_BASE_URL||'https://api.openai.com/v1',model=env.KAKA_KNOWLEDGE_EMBEDDING_MODEL,key=env.KAKA_KNOWLEDGE_EMBEDDING_KEY,dim=Number(env.KAKA_KNOWLEDGE_EMBEDDING_DIMENSIONS);
 let u;try{u=new URL(endpoint);}catch{return null;}
 // The production target is exact official HTTPS, not an arbitrary
 // OpenAI-compatible URL that could redirect to a private network.
 const official=endpoint==='https://api.openai.com/v1';
 const test=env.NODE_ENV==='test'&&env.KAKA_KNOWLEDGE_EMBEDDING_TEST_LOOPBACK==='1'&&u.protocol==='http:'&&u.hostname==='127.0.0.1'&&!!u.port&&u.pathname==='/v1'&&!u.username&&!u.password&&!u.search&&!u.hash;
 if(!(official||test)||official&&typeof key==='string'&&key.length<32||!Object.hasOwn(MODELS,model)||!Number.isSafeInteger(dim)||dim<8||dim>Math.min(MODELS[model],1536)||typeof key!=='string'||!(/^[!-~]{8,512}$/).test(key))return null;
 return {endpoint,model,key,dim,host:u.host,binding:hash([endpoint,model,dim,key])};
}
export function embeddingPublic(rt){return rt?{configured:true,provider:'openai',provider_host:rt.host,upstream_model:rt.model,binding_version:rt.binding,dimensions:rt.dim,max_chunks_per_document:MAX_EMBED_CHUNKS,max_documents_per_library:MAX_EMBED_DOCS,max_chunks_per_library:MAX_EMBED_TOTAL,index_daily_limit:20,query_daily_limit:100}:{configured:false,provider:null,provider_host:null,upstream_model:null,binding_version:null,dimensions:null};}
export function requireEmbeddingBinding(body){
 const rt=embeddingRuntime();
 if(!rt)throw fail(503,'真实语义向量服务尚未显式配置，不会外发或假装为向量检索','knowledge_embedding_unavailable');
 if(body.expected_binding_version!==rt.binding)throw fail(409,'真实语义模型、服务商或绑定已变化，请重新核对','knowledge_embedding_changed');
 return rt;
}
export function checkEmbeddingRequest(b,keys){
 if(!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).some(k=>!keys.includes(k))||b.confirmed!==true||
    typeof b.request_id!=='string'||!(/^[A-Za-z0-9_-]{16,128}$/).test(b.request_id)||typeof b.expected_binding_version!=='string'||!(/^[a-f0-9]{64}$/).test(b.expected_binding_version)||
    !Number.isSafeInteger(b.expected_library_revision)||b.expected_library_revision<0)
   throw fail(400,'请明确确认服务商、文本共享授权及当前真实模型','knowledge_embedding_confirmation_required');
}
export function checkEmbeddingPrivacy(input){
 // Additional common identifier preflight; not a claim of automatic PII
 // recognition. The administrator must personally approve exact text.
 for(const s of input)if(typeof s!=='string'||!s.trim()||s.length>800||
   /(?:\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b|(?:^|\D)(?:\+?86[ -]?)?1[3-9]\d{9}(?:\D|$)|(?:^|\D)\d{17}[0-9Xx](?:\D|$)|(?:姓名|学号|身份证号|手机号|住址)\s*[:：]\s*\S+|\bsk-[A-Za-z0-9_-]{8,})/u.test(s))
   throw fail(400,'文本含可能的个人标识或凭据；请在本机删去隐私信息后重新明确确认','knowledge_embedding_private_content');
}
function admit(db,{kind,scope,userId,requestId,binding}){
 return tx(db,()=>{
  if(row(db,'SELECT id FROM knowledge_embedding_requests WHERE user_id=? AND request_id=?',[userId,requestId]))throw fail(409,'此向量请求已提交，不会自动重发；请先核对记录','knowledge_embedding_request_exists');
  const at=Date.now(),day=at-86400000,minute=at-60000,limit=kind==='index'?20:100;
  const n=(sql,args)=>row(db,sql,args).n;
  if(n('SELECT COUNT(*) n FROM knowledge_embedding_requests WHERE scope_id=? AND kind=? AND created_ms>?',[scope,kind,day])>=limit||
     n('SELECT COUNT(*) n FROM knowledge_embedding_requests WHERE user_id=? AND kind=? AND created_ms>?',[userId,kind,day])>=limit||
     n('SELECT COUNT(*) n FROM knowledge_embedding_requests WHERE scope_id=? AND kind=? AND created_ms>?',[scope,kind,minute])>=(kind==='index'?3:10)||
     n('SELECT COUNT(*) n FROM knowledge_embedding_requests WHERE kind=? AND created_ms>?',[kind,day])>=(kind==='index'?100:400))
   throw fail(429,'语义向量请求已达到安全调用上限，请稍后重新核对额度','knowledge_embedding_rate_limited');
  return insertRow(db,'knowledge_embedding_requests',{scope_id:scope,user_id:userId,request_id:requestId,kind,binding_version:binding,status:'pending',created_ms:at});
 });
}
const normVector=(v,dim)=>{
 if(!Array.isArray(v)||v.length!==dim||v.some(x=>typeof x!=='number'||!Number.isFinite(x)||Math.abs(x)>1e9))throw fail(502,'服务商未返回有效的真实向量','knowledge_embedding_bad_response');
 const scale=Math.hypot(...v);if(!scale||!Number.isFinite(scale))throw fail(502,'服务商返回零向量或无效向量','knowledge_embedding_bad_response');
 const b=Buffer.alloc(dim*4);for(let i=0;i<dim;i++)b.writeFloatLE(v[i]/scale,i*4);return b;
};
export function cosine(a,b,dim){
 if(!(a instanceof Uint8Array)||!(b instanceof Uint8Array)||a.length!==dim*4||b.length!==dim*4)return null;
 const aa=Buffer.from(a),bb=Buffer.from(b);let dot=0,an=0,bn=0;
 for(let i=0;i<dim;i++){const x=aa.readFloatLE(i*4),y=bb.readFloatLE(i*4);if(!Number.isFinite(x)||!Number.isFinite(y))return null;dot+=x*y;an+=x*x;bn+=y*y;}
 return an>0&&bn>0?Math.max(-1,Math.min(1,dot/Math.sqrt(an*bn))):null;
}
export async function performEmbedding(db,{rt,kind,scope,userId,requestId,input,revalidate,finish}){
 if(!Array.isArray(input)||!input.length||input.length>MAX_EMBED_CHUNKS||input.reduce((n,s)=>n+(typeof s==='string'?s.length:50001),0)>50000)
  throw fail(400,'向量分段数或字数超限，请拆分文件','knowledge_embedding_limit');
 checkEmbeddingPrivacy(input);
 const id=admit(db,{kind,scope,userId,requestId,binding:rt.binding});
 try{
  revalidate();
  if(embeddingRuntime()?.binding!==rt.binding)throw fail(409,'实际语义向量服务配置已变化','knowledge_embedding_changed');
  let response;try{response=await fetch(rt.endpoint+'/embeddings',{method:'POST',redirect:'error',headers:{Authorization:'Bearer '+rt.key,'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({model:rt.model,input,dimensions:rt.dim,encoding_format:'float'}),signal:AbortSignal.timeout(45000)});}catch{throw fail(502,'实际向量服务请求未完成，受理及供应商费用可能未知；不会自动重试','knowledge_embedding_upstream');}
  if(!response.ok){try{await response.body?.cancel();}catch{}throw fail(response.status===429?429:502,'真实向量服务请求失败，请核对供应商用量','knowledge_embedding_upstream');}
  let payload;try{let len=0,parts=[];for await(const c of response.body??[]){len+=c.length;if(len>8*1024*1024)throw Error('too large');parts.push(Buffer.from(c));}payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts)));}catch{throw fail(502,'向量服务响应无效或过大','knowledge_embedding_bad_response');}
  if(payload?.model!==rt.model||!Array.isArray(payload.data)||payload.data.length!==input.length||!Number.isSafeInteger(payload.usage?.prompt_tokens)||payload.usage.prompt_tokens<1||payload.usage.prompt_tokens>300000)
   throw fail(502,'向量服务未返回对应文本的真实模型、向量和用量','knowledge_embedding_bad_response');
  const vectors=new Array(input.length);
  for(const item of payload.data){if(!Number.isSafeInteger(item?.index)||item.index<0||item.index>=vectors.length||vectors[item.index])throw fail(502,'向量服务返回的位置不匹配','knowledge_embedding_bad_response');vectors[item.index]=normVector(item.embedding,rt.dim);}
  const tokens=payload.usage.prompt_tokens;
  // Current tenant, document version, publication and provider pin are
  // rechecked before persisting or displaying actual results.
  revalidate();if(embeddingRuntime()?.binding!==rt.binding)throw fail(409,'向量配置已变化，结果不交付','knowledge_embedding_changed');
  return tx(db,()=>{const out=finish(vectors,tokens);run(db,"UPDATE knowledge_embedding_requests SET status='succeeded',tokens=?,finished_at=? WHERE id=?",[tokens,now(),id]);return out;});
 }catch(e){run(db,"UPDATE knowledge_embedding_requests SET status='failed',finished_at=? WHERE id=? AND status='pending'",[now(),id]);throw e;}
}
export function dropDocumentEmbedding(db,id){run(db,'DELETE FROM knowledge_embeddings WHERE doc_id=?',[id]);run(db,'DELETE FROM knowledge_embedding_indexes WHERE doc_id=?',[id]);}
export function dropLibraryEmbeddings(db,id){run(db,'DELETE FROM knowledge_embeddings WHERE kb_id=?',[id]);run(db,'DELETE FROM knowledge_embedding_indexes WHERE kb_id=?',[id]);}
export function saveDocumentEmbedding(db,{docId,kbId,contentHash,rt,chunks,vectors}){
 dropDocumentEmbedding(db,docId);
 run(db,'INSERT INTO knowledge_embedding_indexes(doc_id,kb_id,content_hash,binding_version,chunk_count,created_at) VALUES(?,?,?,?,?,?)',[docId,kbId,contentHash,rt.binding,chunks.length,now()]);
 for(let i=0;i<chunks.length;i++){const c=chunks[i];run(db,'INSERT INTO knowledge_embeddings(doc_id,kb_id,start_pos,end_pos,excerpt_hash,vector) VALUES(?,?,?,?,?,?)',[docId,kbId,c.start,c.end,c.excerpt_hash,vectors[i]]);}
}
export function readDocumentEmbedding(db,{docId,kbId,contentHash,rt,chunks}){
 const header=row(db,'SELECT * FROM knowledge_embedding_indexes WHERE doc_id=? AND kb_id=?',[docId,kbId]);
 if(!header||header.content_hash!==contentHash||header.binding_version!==rt.binding||header.chunk_count!==chunks.length||!chunks.length||chunks.length>MAX_EMBED_CHUNKS)return null;
 const stored=rows(db,'SELECT start_pos,end_pos,excerpt_hash,vector FROM knowledge_embeddings WHERE doc_id=? AND kb_id=? ORDER BY start_pos,end_pos',[docId,kbId]);
 if(stored.length!==chunks.length)return null;
 const vectors=[];for(let i=0;i<chunks.length;i++){const s=stored[i],c=chunks[i];if(s.start_pos!==c.start||s.end_pos!==c.end||s.excerpt_hash!==c.excerpt_hash||cosine(s.vector,s.vector,rt.dim)===null)return null;vectors.push(s.vector);}
 return vectors;
}
