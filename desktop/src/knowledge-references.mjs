import {isCustomProvider} from './model-provider.mjs';
const ROLES=new Set(['student','teacher','org_admin']);
const PROVIDERS={deepseek:'DeepSeek',doubao:'豆包'};
const PREFIX='/api/org/knowledge/answer';
const KEYS=['kb_id','doc_id','start','end','content_hash','excerpt_hash'];
const positive=v=>Number.isSafeInteger(v)&&v>0;
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const str=(v,n)=>typeof v==='string'?v.slice(0,n):'';
const visible=v=>v===true||v===1;
const upstream=v=>typeof v==='string'&&v.length<=128&&/^[A-Za-z0-9][A-Za-z0-9._:-]*(?:\/[A-Za-z0-9][A-Za-z0-9._:-]*)*$/.test(v);
export function knowledgeAccess(session){
 const u=session?.user,o=session?.org,a=Array.isArray(session?.capabilities)?session.capabilities:null,b=Array.isArray(u?.capabilities)?u.capabilities:null;
 const caps=new Set(a&&b?a.filter(x=>b.includes(x)):a||b||[]);
 return Boolean(ROLES.has(u?.role)&&u.status==='active'&&o?.status==='active'&&positive(Number(u.id))&&positive(Number(o.id))&&Number(o.id)===Number(u.org_id)&&caps.has('knowledge.search'));
}
export function knowledgeModelFor(engine,activeModelId,activeModel){
 if(engine?.modelUnavailable||engine?.demo===true||activeModel?.demo===true||activeModelId!=='kaka-chat')return null;
 const provider=engine?.provider||activeModel?.provider,um=engine?.upstreamModel||activeModel?.upstream_model;
 const r=Array.isArray(engine?.knowledgeModels)?engine.knowledgeModels.find(m=>m.id===activeModelId):null;
 if(!r||r.provider!==provider||r.upstream_model!==um||!(Object.hasOwn(PROVIDERS,r.provider)||isCustomProvider(r.provider))||!upstream(r.upstream_model)||!hash(r.binding_version)||r.answer_path!==PREFIX||r.meeting_answer_path!==PREFIX+'/meetings/:meetingId')return null;
 return {id:r.id,provider:r.provider,upstream_model:r.upstream_model,binding_version:r.binding_version,providerLabel:PROVIDERS[r.provider]||r.provider};
}
export function normalizeLibraries(reply,session){
 if(!Array.isArray(reply?.data))throw Error('知识库列表格式不正确。');
 const org=Number(session.org.id),seen=new Set();
 return reply.data.flatMap(r=>{
   if(!positive(r?.id)||seen.has(r.id)||r.org_id!==null&&Number(r.org_id)!==org||!visible(r.agent_enabled)||session.user.role==='student'&&!visible(r.student_visible))return [];
   seen.add(r.id);return [{id:r.id,name:str(r.name,250)||'知识库',description:str(r.description,1000),docCount:Number.isSafeInteger(r.doc_count)&&r.doc_count>=0?r.doc_count:null}];
 });
}
export function refKey(r){return JSON.stringify(KEYS.map(k=>r[k]));}
function readRef(r){
 if(!r||typeof r!=='object'||Array.isArray(r)||Object.keys(r).length!==KEYS.length||!positive(r.kb_id)||!positive(r.doc_id)||!Number.isSafeInteger(r.start)||r.start<0||!positive(r.end)||r.end<=r.start||r.end-r.start>800||!hash(r.content_hash)||!hash(r.excerpt_hash)||KEYS.some(k=>!Object.hasOwn(r,k)))throw Error('引用身份或片段范围不正确，请重新检索。');
 return Object.fromEntries(KEYS.map(k=>[k,r[k]]));
}
async function digest(text){
 if(!globalThis.crypto?.subtle)throw Error('当前本机无法核验引用哈希，请重新打开应用。');
 const bytes=await globalThis.crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
 return [...new Uint8Array(bytes)].map(x=>x.toString(16).padStart(2,'0')).join('');
}
export async function verifyResultRow(row){
 const r=readRef(row?.ref);
 if(KEYS.some(k=>row[k]!==r[k])||typeof row.excerpt!=='string'||row.excerpt.length!==r.end-r.start||await digest(row.excerpt)!==r.excerpt_hash)throw Error('引用片段与服务器版本不一致，请重新检索。');
 const source=row.source&&positive(row.source.index)&&({pdf:'page',docx:'paragraph',txt:'line'})[row.source.format]===row.source.unit?{format:row.source.format,unit:row.source.unit,index:row.source.index}:null;
 return {ref:r,key:refKey(r),...(source?{source}:{}),kbName:str(row.kb_name,300)||'知识库',docTitle:str(row.doc_title,300)||'文档',excerpt:row.excerpt};
}
export async function normalizeSearch(reply,selectedLibrary=null){
 const d=reply?.data;
 if(d?.method!=='keyword-bigram'||!Array.isArray(d.results)||d.results.length>5||typeof d.query!=='string')throw Error('知识检索响应无法确认。');
 const results=await Promise.all(d.results.map(verifyResultRow));
 if(new Set(results.map(x=>x.key)).size!==results.length||results.some(x=>selectedLibrary!==null&&x.ref.kb_id!==selectedLibrary))throw Error('知识检索范围不一致，请刷新。');
 return {results,query:d.query,truncated:d.truncated===true};
}
export const sourceLabel=s=>s?({page:'PDF第'+s.index+'页',paragraph:'DOCX第'+s.index+'段',line:'TXT第'+s.index+'行'})[s.unit]||'':'';
export function selectionText(selected){return selected.map((r,i)=>`[${i+1}] ${r.kbName} / ${r.docTitle} · 文档 #${r.ref.doc_id} · ${sourceLabel(r.source)?sourceLabel(r.source)+' · ':''}字符 ${r.ref.start}–${r.ref.end} · ${r.ref.excerpt_hash.slice(0,12)}\n${r.excerpt}`).join('\n\n');}
export async function normalizeAnswer(data,selected,model){
 if(!data||data.model!==model.id||data.provider!==model.provider||data.upstream_model!==model.upstream_model||typeof data.text!=='string'||!data.text.trim()||
 !Array.isArray(data.references)||data.references.length!==selected.length||!data.usage||typeof data.usage.points!=='number'||!Number.isFinite(data.usage.points)||data.usage.points<0)throw Error('服务器没有返回可核对的引用回答。');
 const rows=await Promise.all(data.references.map(verifyResultRow)),keys=new Set(selected.map(x=>x.key));
 if(new Set(rows.map(x=>x.key)).size!==rows.length||rows.some(x=>!keys.has(x.key)))throw Error('回答引用的版本与选择不一致。');
 const tokens=v=>Number.isSafeInteger(v)&&v>=0?v:null;
 return {text:data.text.slice(0,40000),truncated:data.truncated===true||data.text.length>40000,refs:rows,providerLabel:model.providerLabel,upstreamModel:model.upstream_model,points:data.usage.points,inputTokens:tokens(data.usage.input_tokens),outputTokens:tokens(data.usage.output_tokens)};
}
