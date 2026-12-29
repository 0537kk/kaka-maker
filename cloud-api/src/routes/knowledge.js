// Local keyword/CJK bigram retrieval. Document content remains plain data; no embeddings or externally fetched sources.
import crypto from 'node:crypto';
import {row,rows,run,tx,insertRow,updateRow,now} from '../db.js';
import {guard} from '../auth.js';
import {HttpError} from '../crud.js';
import {auditAction,identityError} from '../permissions.js';
import {embeddingRuntime,embeddingPublic,requireEmbeddingBinding,checkEmbeddingRequest,performEmbedding,dropDocumentEmbedding,dropLibraryEmbeddings,saveDocumentEmbedding,readDocumentEmbedding,cosine,MAX_EMBED_CHUNKS,MAX_EMBED_DOCS,MAX_EMBED_TOTAL} from '../knowledge-embedding.js';
import {decodeKnowledgeFile,extractKnowledgeFile,sourceHash,importDigest,importPreviewId} from '../knowledge-file-import.js';

const MAX_DOC=50000,MAX_CHUNK=800,MAX_REFS=5,MAX_CANDIDATES=400;
const METHOD='keyword-bigram',STATUS=['draft','published','archived'];
const hex=/^[a-f0-9]{64}$/;
const own=(req,k)=>req.user.role==='platform_admin'||req.user.role==='org_admin'&&req.user.org_id===k.org_id;
const studentApproved=k=>k.status==='published'&&Number(k.agent_enabled)===1&&Number(k.student_visible)===1&&Boolean(k.student_approved_at)&&Number.isSafeInteger(k.student_approved_by)&&k.student_approved_by>0;
const digest=s=>crypto.createHash('sha256').update(s,'utf8').digest('hex');
const fail=(status,message,code)=>{throw new HttpError(status,message,code);};
const bad=(message='参数不合法',code='invalid_input')=>fail(400,message,code);
const inaccessible=()=>fail(404,'知识库或引用当前不可用','knowledge_reference_unavailable');
const noAccess=()=>fail(403,'只能管理本人机构知识库','forbidden');
const stale=()=>fail(409,'知识库引用已更新或过期，请重新检索','knowledge_reference_stale');
const positive=(v,label='编号')=>{if(!Number.isSafeInteger(v)||v<1)bad(label+'不合法');return v;};
const queryId=(v,label='编号')=>{if(typeof v!=='string'||!(/^[1-9][0-9]*$/).test(v))bad(label+'不合法');return positive(Number(v),label);};
const text=(v,label,max,required=true)=>{
  if(v===undefined&&!required)return '';
  if(typeof v!=='string'||v.length>max||required&&!v.trim())bad(label+'不能为空或超过'+max+'字符');
  return v; // Preserve exact document bytes and offsets.
};
const flag=(v,label)=>{if(![true,false,0,1].includes(v))bad(label+'不合法');return v===true||v===1?1:0;};
const paging=q=>{
  const page=q?.page===undefined?1:queryId(q.page,'页码'),page_size=q?.page_size===undefined?50:Math.min(200,queryId(q.page_size,'每页数量'));
  const offset=(page-1)*page_size;if(!Number.isSafeInteger(offset))bad('分页不合法');return {page,page_size,offset};
};
const baseSelect=`SELECT k.*, (SELECT COUNT(*) FROM knowledge_docs d WHERE d.kb_id=k.id) actual_count FROM knowledge_bases k`;
const knowledgeSelect=`SELECT d.id doc_id,d.kb_id,d.title doc_title,d.content,d.revision doc_revision,
  k.org_id,k.name kb_name,k.revision kb_revision,k.status,k.agent_enabled,k.student_visible,k.student_approved_at,k.student_approved_by
  ,s.format source_format,s.sha256 source_sha,s.digest source_digest,s.segments_json source_segments
  FROM knowledge_docs d JOIN knowledge_bases k ON k.id=d.kb_id LEFT JOIN knowledge_doc_sources s ON s.doc_id=d.id`;
const contentHash=d=>digest(JSON.stringify([d.doc_id,d.kb_id,d.org_id,d.doc_revision,d.kb_revision,d.doc_title,d.kb_name,d.content,...(d.source_digest?[d.source_digest]:[])]));
const audit=(db,req,action,id,orgId,detail={})=>auditAction(db,req,{action,target_type:'knowledge',target_id:id,org_id:orgId,detail});
function libraryDto(req,k){
  return {id:k.id,org_id:k.org_id,name:k.name,description:k.description,doc_count:Number(k.actual_count??k.doc_count??0),
    status:k.status,agent_enabled:Number(k.agent_enabled)||0,student_visible:studentApproved(k)?1:0,
    created_at:k.created_at,revision:k.revision,can_edit:own(req,k)};
}
function roleAudience(req,b){
  const role=req.user.role;
  if(b?.audience!==undefined){
    if(!['platform_admin','org_admin'].includes(role))fail(403,'不能切换知识库检索身份','forbidden');
    if(!['teacher','student'].includes(b.audience))bad('预览身份不合法');
    return b.audience;
  }
  return role==='student'?'student':'teacher';
}
function canRetrieve(req,k,audience){
  if(!k||k.status!=='published'||Number(k.agent_enabled)!==1)return false;
  if(req.user.role!=='platform_admin'&&k.org_id!==null&&k.org_id!==req.user.org_id)return false;
  return audience!=='student'||studentApproved(k);
}
function scopeFor(req,audience){
  const where=["k.status='published'","k.agent_enabled=1"],params=[];
  if(req.user.role!=='platform_admin'){where.push('(k.org_id IS NULL OR k.org_id=?)');params.push(req.user.org_id);}
  if(audience==='student')where.push("k.student_visible=1 AND k.student_approved_at IS NOT NULL AND k.student_approved_at<>'' AND typeof(k.student_approved_by)='integer' AND k.student_approved_by>0");
  return {where,params};
}
function tokens(query){
  const out=new Set();
  for(const part of query.toLowerCase().match(/[\p{Script=Han}]+|[a-z0-9]+/gu)||[]){
    if(/^\p{Script=Han}+$/u.test(part)){
      const chars=Array.from(part);
      if(chars.length===1)out.add(chars[0]);else for(let i=0;i<chars.length-1;i++)out.add(chars[i]+chars[i+1]);
    }else out.add(part);
    if(out.size>=32)break;
  }
  return [...out].slice(0,32);
}
function chunks(content){
  const result=[];
  if(typeof content!=='string'||content.length>MAX_DOC)return result;
  for(let cursor=0;cursor<content.length;){
    let end=Math.min(content.length,cursor+MAX_CHUNK);
    if(end<content.length&&content.charCodeAt(end)>=0xdc00&&content.charCodeAt(end)<=0xdfff&&content.charCodeAt(end-1)>=0xd800&&content.charCodeAt(end-1)<=0xdbff)end--;
    if(end<content.length){
      const split=content.lastIndexOf('\n',end-1);
      if(split>=cursor+Math.floor(MAX_CHUNK/2))end=split+1;
    }
    let start=cursor,stop=end;
    while(start<stop&&/\s/.test(content[start]))start++;
    while(stop>start&&/\s/.test(content[stop-1]))stop--;
    if(start<stop)result.push({start,end:stop,excerpt:content.slice(start,stop)});
    cursor=end;
  }
  return result;
}
function documentChunks(d){
  if(!d.source_format)return chunks(d.content);
  try{
    const format=d.source_format,unit=({pdf:'page',docx:'paragraph',txt:'line'})[format],segments=JSON.parse(d.source_segments);
    if(!unit||!Array.isArray(segments)||!segments.length||segments.length>5000||importDigest(format,d.source_sha,d.content,segments)!==d.source_digest)return [];
    let end=0,prior=0;const out=[];
    for(const c of segments){
      if(!c||c.unit!==unit||!Number.isSafeInteger(c.index)||c.index<=prior||!Number.isSafeInteger(c.start)||!Number.isSafeInteger(c.end)||c.start!==(end===0?0:end+2)||c.end<=c.start||c.end>d.content.length||end>0&&d.content.slice(end,c.start)!=='\n\n')return [];
      for(const x of chunks(d.content.slice(c.start,c.end)))out.push({start:c.start+x.start,end:c.start+x.end,excerpt:x.excerpt,source:{format,unit,index:c.index}});
      end=c.end;prior=c.index;
    }
    if(end!==d.content.length)return [];return out;
  }catch{return [];}
}
function resultFor(d,c,score,hash=contentHash(d)){
  const ref={kb_id:d.kb_id,doc_id:d.doc_id,start:c.start,end:c.end,content_hash:hash,excerpt_hash:digest(c.excerpt)};
  return {kb_name:d.kb_name,doc_title:d.doc_title,excerpt:c.excerpt,score,...ref,ref,...(c.source?{source:c.source}:{})};
}
function idsFor(db,req,body,audience){
  if(body.kb_ids===undefined){
    if(req.user.role==='platform_admin')bad('请选择要预览的知识库');
    return null;
  }
  if(!Array.isArray(body.kb_ids)||body.kb_ids.length>50)bad('知识库编号列表不合法');
  const ids=[...new Set(body.kb_ids.map(x=>positive(x,'知识库编号')))];
  for(const id of ids)if(!canRetrieve(req,row(db,'SELECT * FROM knowledge_bases WHERE id=?',[id]),audience))inaccessible();
  return ids;
}
function search(db,req,body){
  if(!body||typeof body!=='object'||Array.isArray(body))bad();
  const allowed=new Set(['query','kb_ids','limit','audience']);if(Object.keys(body).some(k=>!allowed.has(k)))bad('检索参数不合法');
  const query=text(body.query,'搜索词',200).trim(),terms=tokens(query);
  if(!terms.length)bad('请输入中文或英文关键词');
  const limit=body.limit===undefined?MAX_REFS:positive(body.limit,'片段数量');
  if(limit>MAX_REFS)bad('最多选择5个片段');
  const audience=roleAudience(req,body),ids=idsFor(db,req,body,audience),scope=scopeFor(req,audience);
  if(ids?.length===0)return {query,method:METHOD,limit,truncated:false,results:[]};
  if(ids){scope.where.push('k.id IN ('+ids.map(()=>'?').join(',')+')');scope.params.push(...ids);}
  const baseWhere=scope.where.join(' AND ');
  const oversize=row(db,'SELECT 1 ok FROM knowledge_docs d JOIN knowledge_bases k ON k.id=d.kb_id WHERE '+baseWhere+' AND length(d.content)>? LIMIT 1',[...scope.params,MAX_DOC]);
  // Pre-filter by parameterized lexical terms before applying the strict chunk
  // candidate cap, so older relevant documents aren't buried by unrelated ones.
  const searchable="lower(COALESCE(d.title,'')||' '||COALESCE(k.name,'')||' '||COALESCE(d.content,''))";
  const matches=terms.map(()=>`instr(${searchable},?)>0`).join(' OR ');
  const candidates=rows(db,knowledgeSelect+' WHERE '+baseWhere+' AND d.content IS NOT NULL AND length(d.content)<=? AND ('+matches+') ORDER BY d.id DESC LIMIT ?',[...scope.params,MAX_DOC,...terms,MAX_CANDIDATES+1]);
  let truncated=Boolean(oversize)||candidates.length>MAX_CANDIDATES;
  const scored=[],phrase=query.toLowerCase();let matchCount=0;
  for(const d of candidates.slice(0,MAX_CANDIDATES)){
    if(!canRetrieve(req,d,audience))continue;
    if(typeof d.content!=='string'||d.content.length>MAX_DOC){truncated=true;continue;}
    const title=(String(d.doc_title||'')+' '+String(d.kb_name||'')).toLowerCase();
    const titleHits=terms.filter(x=>title.includes(x)).length;
    let hash;
    documentChunks(d).forEach((c,index)=>{
      const lower=c.excerpt.toLowerCase(),hits=terms.filter(x=>lower.includes(x)).length;
      if(!hits&&!(index===0&&titleHits))return;
      const score=hits*4+titleHits*2+(lower.includes(phrase)?12:0)+(title.includes(phrase)?5:0);
      hash??=contentHash(d);matchCount++;scored.push(resultFor(d,c,score,hash));scored.sort((a,b)=>b.score-a.score||b.doc_id-a.doc_id||a.start-b.start);if(scored.length>limit)scored.pop();
    });
  }
  scored.sort((a,b)=>b.score-a.score||b.doc_id-a.doc_id||a.start-b.start);
  return {query,method:METHOD,limit,truncated:truncated||matchCount>limit,results:scored.slice(0,limit)};
}
/** Recheck only exact references, scoped to the requesting role/tenant and current text versions. */
export function resolveKnowledgeReferences(db,req,references){
  if(!Array.isArray(references)||!references.length||references.length>MAX_REFS)bad('请选择1至5个知识引用','invalid_reference');
  const allowed=new Set(['kb_id','doc_id','start','end','content_hash','excerpt_hash']),seen=new Set(),audience=req.user.role==='student'?'student':'teacher';
  return references.map(ref=>{
    if(!ref||typeof ref!=='object'||Array.isArray(ref)||Object.keys(ref).some(k=>!allowed.has(k))||
      !Number.isSafeInteger(ref.start)||ref.start<0||!Number.isSafeInteger(ref.end)||ref.end<=ref.start||ref.end-ref.start>MAX_CHUNK||
      typeof ref.content_hash!=='string'||typeof ref.excerpt_hash!=='string'||!hex.test(ref.content_hash)||!hex.test(ref.excerpt_hash))bad('引用参数不合法','invalid_reference');
    const kb=positive(ref.kb_id,'知识库编号'),id=positive(ref.doc_id,'文档编号');
    const sig=id+':'+ref.start+':'+ref.end;if(seen.has(sig))bad('重复知识引用','invalid_reference');seen.add(sig);
    const d=row(db,knowledgeSelect+' WHERE d.id=? AND d.kb_id=?',[id,kb]);
    if(!canRetrieve(req,d,audience))inaccessible();
    if(typeof d.content!=='string'||d.content.length>MAX_DOC||contentHash(d)!==ref.content_hash)stale();
    const c=documentChunks(d).find(x=>x.start===ref.start&&x.end===ref.end);
    if(!c||digest(c.excerpt)!==ref.excerpt_hash)stale();
    return resultFor(d,c,0,ref.content_hash);
  });
}
export default async function knowledgeRoutes(app,{db}){
  const manager=guard(db,['org_admin'],'knowledge.manage'),platform=guard(db,['platform_admin'],'knowledge.manage');
  const legacyRead=guard(db,['org_admin','teacher'],'material.read');
  const reader=guard(db,['org_admin','teacher','student'],'knowledge.search');
  const orgUser=req=>req.user.role!=='platform_admin';
  function baseLoad(req,id,{write=false,docs=false}={}){
    const k=row(db,baseSelect+' WHERE k.id=?',[id]);if(!k)inaccessible();
    if(orgUser(req)&&k.org_id!==req.user.org_id&&k.org_id!==null)inaccessible();
    if(write&&!own(req,k))noAccess();
    if(orgUser(req)&&k.org_id===null){
      if(k.status!=='published')inaccessible();
      if(docs&&Number(k.agent_enabled)!==1)inaccessible();
    }
    if(req.user.role==='teacher'&&k.status!=='published')inaccessible();
    return k;
  }
  const afterCount=id=>run(db,'UPDATE knowledge_bases SET doc_count=(SELECT COUNT(*) FROM knowledge_docs WHERE kb_id=?) WHERE id=?',[id,id]);
  function basePatch(req,b,previous){
    const old=previous||{org_id:null,name:'',description:'',status:'published',agent_enabled:0,student_visible:0,student_approved_at:null,student_approved_by:null,revision:0};
    let orgId=old.org_id;
    if(orgUser(req)){
      if(b.org_id!==undefined&&b.org_id!==req.user.org_id)noAccess();orgId=req.user.org_id;
    }else if(b.org_id!==undefined){
      orgId=b.org_id===null?null:positive(b.org_id,'机构编号');
      if(orgId!==null&&!row(db,'SELECT id FROM orgs WHERE id=?',[orgId]))bad('机构不存在');
    }
    const name=b.name===undefined?old.name:text(b.name,'知识库名称',120).trim();
    if(!name)bad('请填写知识库名称');
    const description=b.description===undefined?old.description:text(b.description,'知识库说明',2000,false);
    const status=b.status===undefined?old.status:b.status;if(!STATUS.includes(status))bad('知识库状态不合法');
    const moved=previous&&orgId!==old.org_id;
    const agent=b.agent_enabled===undefined?(moved?0:Number(old.agent_enabled)||0):flag(b.agent_enabled,'Agent检索开关');
    const metadataChanged=Boolean(previous&&(moved||name!==old.name||description!==old.description||status!==old.status||agent!==old.agent_enabled));
    let visible=b.student_visible===undefined?(metadataChanged||!agent||status!=='published'?0:Number(old.student_visible)||0):flag(b.student_visible,'学生可见状态');
    let approvedAt=old.student_approved_at,approvedBy=old.student_approved_by;
    if(visible){
      if(status!=='published'||agent!==1)bad('学生可见须先发布并开启Agent检索','student_visibility_requires_publication');
      if(!studentApproved(old)||metadataChanged){
        if(b.confirm_student_safe!==true)bad('请明确审核库内全部内容适合学生且不含不应共享的资料','student_safety_confirmation_required');
        approvedAt=now();approvedBy=req.user.id;
      }
    }else{approvedAt=null;approvedBy=null;}
    const changed=!previous||orgId!==old.org_id||name!==old.name||description!==old.description||status!==old.status||agent!==old.agent_enabled||visible!==old.student_visible||approvedAt!==old.student_approved_at;
    return {org_id:orgId,name,description,status,agent_enabled:agent,student_visible:visible,student_approved_at:approvedAt,student_approved_by:approvedBy,revision:old.revision+(changed?1:0)};
  }
  const docDto=(req,d)=>{
    const source=row(db,'SELECT format,sha256,size_bytes,digest,total_units,empty_units FROM knowledge_doc_sources WHERE doc_id=?',[d.id]);
    return {id:d.id,kb_id:d.kb_id,title:d.title,content:d.content,created_at:d.created_at,revision:d.revision,can_edit:!orgUser(req)||d.org_id===req.user.org_id,...(source?{source}: {})};
  };
  const importPreviews=new Map(),PREVIEW_TTL=10*60*1000;
  const clearPreviews=()=>{for(const [id,v] of importPreviews)if(v.expires<=Date.now())importPreviews.delete(id);};
  function secureImport(req){if(process.env.NODE_ENV==='production'&&req.protocol!=='https')fail(403,'知识文件导入必须使用 HTTPS 安全通道','knowledge_https_required');}
  function currentManager(req){
    const u=row(db,'SELECT * FROM users WHERE id=?',[req.user.id]);
    if(!u||identityError(db,u)||u.role!==req.user.role||u.org_id!==req.user.org_id||Number(u.token_version||0)!==req.auth.tv||req.auth.exp<=Math.floor(Date.now()/1000))
      fail(401,'登录状态已失效','session_revoked');
  }
  function importInput(b,keys){
    if(!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).some(k=>!keys.includes(k)))bad('知识文件导入参数不合法','knowledge_import_invalid');
  }
  function docLoad(req,id,write=false){
    const d=row(db,`SELECT d.*,k.org_id,k.status,k.agent_enabled FROM knowledge_docs d LEFT JOIN knowledge_bases k ON k.id=d.kb_id WHERE d.id=?`,[id]);
    if(!d)inaccessible();
    if(orgUser(req))baseLoad(req,d.kb_id,{write,docs:true});
    return d;
  }
  function changedDocument(req,k,confirm){
    if(!k)return;
    const preserve=studentApproved(k)&&confirm===true;
    const patch={revision:k.revision+1,student_visible:preserve?1:0,student_approved_at:preserve?now():null,student_approved_by:preserve?req.user.id:null};
    updateRow(db,'knowledge_bases',k.id,patch);afterCount(k.id);
    return {student_visibility_revoked:Boolean(studentApproved(k)&&!preserve),student_visibility_confirmed:Boolean(preserve)};
  }
  function register(basePrefix,readHandler,writeHandler){
    const base=basePrefix+'/knowledge-bases',docs=basePrefix+'/knowledge-docs';
    app.get(base,{preHandler:readHandler},async req=>{
      const q=req.query||{},{page,page_size,offset}=paging(q),where=[],params=[];
      if(orgUser(req)){
        if(req.user.role==='teacher'){where.push("k.status='published' AND (k.org_id IS NULL OR k.org_id=?)");params.push(req.user.org_id);}
        else{where.push("(k.org_id=? OR (k.org_id IS NULL AND k.status='published'))");params.push(req.user.org_id);}
      }
      if(q.org_id!==undefined&&q.org_id!==''&&q.org_id!=='all'){
        if(q.org_id==='global')where.push('k.org_id IS NULL');else{where.push('k.org_id=?');params.push(queryId(q.org_id,'机构编号'));}
      }
      if(q.status&&q.status!=='all'){if(!STATUS.includes(q.status))bad('知识库状态不合法');where.push('k.status=?');params.push(q.status);}
      if(q.q){const s=text(q.q,'搜索词',200);where.push("(k.name LIKE ? OR k.description LIKE ?)");params.push('%'+s+'%','%'+s+'%');}
      const condition=where.length?' WHERE '+where.join(' AND '):'';
      const total=Number(row(db,'SELECT COUNT(*) n FROM knowledge_bases k'+condition,params).n);
      return {data:rows(db,baseSelect+condition+' ORDER BY k.id DESC LIMIT ? OFFSET ?',[...params,page_size,offset]).map(k=>libraryDto(req,k)),total,page,page_size};
    });
    app.get(base+'/:id',{preHandler:readHandler},async req=>({data:libraryDto(req,baseLoad(req,queryId(req.params.id)))}));
    app.post(base,{preHandler:writeHandler},async(req,reply)=>{
      const k=tx(db,()=>{
        const data=basePatch(req,req.body||{},null),id=insertRow(db,'knowledge_bases',{...data,doc_count:0,created_at:now()});
        const result=baseLoad(req,id,{write:true});audit(db,req,'knowledge.base.create',id,result.org_id,{status:result.status,agent_enabled:result.agent_enabled,student_visible:result.student_visible});return libraryDto(req,result);
      });
      return reply.code(201).send({data:k});
    });
    const updateBase=async req=>tx(db,()=>{
      const id=queryId(req.params.id),k=baseLoad(req,id,{write:true}),patch=basePatch(req,req.body||{},k);
      if(patch.revision!==k.revision)dropLibraryEmbeddings(db,id);
      updateRow(db,'knowledge_bases',id,patch);afterCount(id);
      const next=baseLoad(req,id,{write:true});
      audit(db,req,'knowledge.base.update',id,next.org_id,{status:next.status,agent_enabled:next.agent_enabled,student_visible:next.student_visible,previous_student_visible:k.student_visible,revision:next.revision});
      return {data:libraryDto(req,next)};
    });
    app.put(base+'/:id',{preHandler:writeHandler},updateBase);app.patch(base+'/:id',{preHandler:writeHandler},updateBase);
    app.delete(base+'/:id',{preHandler:writeHandler},async req=>tx(db,()=>{
      const k=baseLoad(req,queryId(req.params.id),{write:true});
      if(row(db,'SELECT id FROM knowledge_docs WHERE kb_id=? LIMIT 1',[k.id]))fail(409,'请先清理库内文档，避免孤立文档','knowledge_base_not_empty');
      dropLibraryEmbeddings(db,k.id);run(db,'DELETE FROM knowledge_bases WHERE id=?',[k.id]);audit(db,req,'knowledge.base.delete',k.id,k.org_id);return {ok:true};
    }));
    app.get(docs,{preHandler:writeHandler},async req=>{
      const q=req.query||{},{page,page_size,offset}=paging(q),where=[],params=[];
      if(q.kb_id!==undefined&&q.kb_id!==''&&q.kb_id!=='all'){
        const id=queryId(q.kb_id,'知识库编号');baseLoad(req,id,{docs:true});where.push('d.kb_id=?');params.push(id);
      }else if(orgUser(req)){where.push("(k.org_id=? OR (k.org_id IS NULL AND k.status='published' AND k.agent_enabled=1 AND k.id IS NOT NULL))");params.push(req.user.org_id);}
      if(q.q){where.push('d.title LIKE ?');params.push('%'+text(q.q,'搜索词',200)+'%');}
      const from=' FROM knowledge_docs d LEFT JOIN knowledge_bases k ON k.id=d.kb_id'+(where.length?' WHERE '+where.join(' AND '):'');
      const total=Number(row(db,'SELECT COUNT(*) n'+from,params).n);
      return {data:rows(db,'SELECT d.*,k.org_id'+from+' ORDER BY d.id DESC LIMIT ? OFFSET ?',[...params,page_size,offset]).map(d=>docDto(req,d)),total,page,page_size};
    });
    app.get(docs+'/:id',{preHandler:writeHandler},async req=>({data:docDto(req,docLoad(req,queryId(req.params.id)))}));
    // Optional external index and search are separate manager-only routes.
    // The usual learner/teacher search cannot pick a provider or vector mode.
    const liveLibrary=(req,id,revision)=>{
      currentManager(req);const k=baseLoad(req,id,{write:true});
      if(k.revision!==revision)fail(409,'知识库或可见权限已更新，请重新核对','knowledge_embedding_stale');
      if(!canRetrieve(req,k,'teacher'))fail(409,'仅已发布且开启检索的知识库可明确使用向量服务','knowledge_embedding_stale');
      return k;
    };
    const docProof=d=>{
      const refHash=contentHash(d),parts=documentChunks(d).map(c=>({...c,excerpt_hash:digest(c.excerpt)}));return {d,refHash,parts};
    };
    const currentProof=(kbId,docId)=>{
      const d=row(db,knowledgeSelect+' WHERE d.id=? AND d.kb_id=?',[docId,kbId]);if(!d)inaccessible();return docProof(d);
    };
    function eligibleDocs(k,rt){
      const candidates=rows(db,knowledgeSelect+' WHERE d.kb_id=? ORDER BY d.id LIMIT ?',[k.id,MAX_EMBED_DOCS+1]);
      return candidates.map(d=>{
        const p=docProof(d),s=rt&&p.parts.length<=MAX_EMBED_CHUNKS?readDocumentEmbedding(db,{docId:d.doc_id,kbId:k.id,contentHash:p.refHash,rt,chunks:p.parts}):null;
        return {...p,vectors:s};
      });
    }
    app.get(base+'/:id/embeddings/status',{preHandler:writeHandler},async req=>{
      const k=baseLoad(req,queryId(req.params.id),{write:true}),rt=embeddingRuntime(),docs=eligibleDocs(k,rt),ready=canRetrieve(req,k,'teacher');
      return {data:{...embeddingPublic(rt),library_revision:k.revision,library_available:ready,documents:docs.slice(0,MAX_EMBED_DOCS).map(p=>({id:p.d.doc_id,title:p.d.doc_title,content_hash:p.refHash,chunk_count:p.parts.length,status:p.parts.length<1||p.parts.length>MAX_EMBED_CHUNKS?'too_large':p.vectors&&ready?'ready':row(db,'SELECT 1 ok FROM knowledge_embedding_indexes WHERE doc_id=?',[p.d.doc_id])?'stale':'not_indexed'})),truncated:docs.length>MAX_EMBED_DOCS}};
    });
    app.get(docs+'/:id/embeddings/preview',{onRequest:async req=>secureImport(req),preHandler:writeHandler,logLevel:'silent'},async req=>{
      const d=docLoad(req,queryId(req.params.id),true),k=baseLoad(req,d.kb_id,{write:true}),p=currentProof(k.id,d.id);
      if(!canRetrieve(req,k,'teacher'))fail(409,'真实知识文档未开放检索','knowledge_embedding_stale');
      return {data:{id:d.id,kb_id:k.id,title:d.title,content:d.content,can_edit:true,content_hash:p.refHash,chunk_count:p.parts.length,library_revision:k.revision}};
    });
    app.post(docs+'/:id/embeddings/index',{onRequest:async req=>secureImport(req),preHandler:writeHandler,logLevel:'silent'},async req=>{
      const b=req.body;checkEmbeddingRequest(b,['confirmed','request_id','expected_binding_version','expected_library_revision','expected_digest']);
      if(typeof b.expected_digest!=='string'||!hex.test(b.expected_digest))bad('请核对待外发的实际正文版本','knowledge_embedding_confirmation_required');
      const d=docLoad(req,queryId(req.params.id),true),k=liveLibrary(req,d.kb_id,b.expected_library_revision),rt=requireEmbeddingBinding(b),p=currentProof(k.id,d.id);
      if(p.refHash!==b.expected_digest)fail(409,'文档正文已变化，请重新查看确认','knowledge_embedding_stale');
      if(!p.parts.length||p.parts.length>MAX_EMBED_CHUNKS)fail(400,'真实文档分段数量超限，请拆分文件','knowledge_embedding_limit');
      if(readDocumentEmbedding(db,{docId:d.id,kbId:k.id,contentHash:p.refHash,rt,chunks:p.parts}))fail(409,'当前文档版本已经建立真实向量索引，无需重复外发','knowledge_embedding_request_exists');
      const stats=row(db,'SELECT COUNT(*) n,COALESCE(SUM(chunk_count),0) chunks FROM knowledge_embedding_indexes WHERE kb_id=? AND doc_id<>?',[k.id,d.id]);
      if(stats.n>=MAX_EMBED_DOCS||stats.chunks+p.parts.length>MAX_EMBED_TOTAL)fail(409,'知识库真实向量容量达到上限','knowledge_embedding_limit');
      const revalidate=()=>{liveLibrary(req,k.id,b.expected_library_revision);if(currentProof(k.id,d.id).refHash!==p.refHash)fail(409,'待外发正文版本已变化','knowledge_embedding_stale');};
      return {data:await performEmbedding(db,{rt,kind:'index',scope:k.org_id??0,userId:req.user.id,requestId:b.request_id,input:p.parts.map(c=>c.excerpt),revalidate,finish:(vectors,tokens)=>{
        const actual=row(db,'SELECT COUNT(*) n,COALESCE(SUM(chunk_count),0) chunks FROM knowledge_embedding_indexes WHERE kb_id=? AND doc_id<>?',[k.id,d.id]);
        if(actual.n>=MAX_EMBED_DOCS||actual.chunks+p.parts.length>MAX_EMBED_TOTAL)fail(409,'知识库真实向量容量达到上限','knowledge_embedding_limit');
        saveDocumentEmbedding(db,{docId:d.id,kbId:k.id,contentHash:p.refHash,rt,chunks:p.parts,vectors});
        audit(db,req,'knowledge.embedding.index',d.id,k.org_id,{kb_id:k.id,chunks:p.parts.length,provider:'openai',input_tokens:tokens});return {doc_id:d.id,indexed_chunks:p.parts.length,model:rt.model,input_tokens:tokens};
      }})};
    });
    app.post(base+'/:id/embeddings/search',{onRequest:async req=>secureImport(req),preHandler:writeHandler,logLevel:'silent'},async req=>{
      const b=req.body;checkEmbeddingRequest(b,['confirmed','request_id','expected_binding_version','expected_library_revision','query']);
      const query=text(b.query,'搜索词',200).trim(),k=liveLibrary(req,queryId(req.params.id),b.expected_library_revision),rt=requireEmbeddingBinding(b);
      const docs=eligibleDocs(k,rt).slice(0,MAX_EMBED_DOCS),indexed=docs.filter(x=>x.vectors);
      const chunkCount=indexed.reduce((n,p)=>n+p.parts.length,0);
      if(!chunkCount||chunkCount>MAX_EMBED_TOTAL)fail(409,'当前版本没有可用真实向量索引，请先明确建立索引；不会回退词匹配','knowledge_embedding_not_indexed');
      const revalidate=()=>{liveLibrary(req,k.id,b.expected_library_revision);for(const p of indexed){const current=currentProof(k.id,p.d.doc_id);if(current.refHash!==p.refHash||!readDocumentEmbedding(db,{docId:p.d.doc_id,kbId:k.id,contentHash:p.refHash,rt,chunks:p.parts}))fail(409,'真实向量索引已变化，请重新查询','knowledge_embedding_stale');}};
      return {data:await performEmbedding(db,{rt,kind:'query',scope:k.org_id??0,userId:req.user.id,requestId:b.request_id,input:[query],revalidate,finish:(vectors,tokens)=>{
        const matches=[];
        for(const p of indexed)for(let i=0;i<p.parts.length;i++){const score=cosine(vectors[0],p.vectors[i],rt.dim);if(score===null)fail(409,'向量索引已不可用','knowledge_embedding_stale');matches.push(resultFor(p.d,p.parts[i],score,p.refHash));}
        matches.sort((a,b)=>b.score-a.score||b.doc_id-a.doc_id||a.start-b.start);
        audit(db,req,'knowledge.embedding.search',k.id,k.org_id,{query_length:query.length,input_tokens:tokens,matched_count:matches.length});
        return {query,method:'embedding-cosine',results:matches.slice(0,MAX_REFS),limit:MAX_REFS,truncated:matches.length>MAX_REFS||docs.length>indexed.length,model:rt.model,input_tokens:tokens,indexed_documents:indexed.length};
      }})};
    });
    // Strict manager-owned import preview from one selected file. Original
    // bytes remain transient, never reach model providers or durable storage.
    app.post(docs+'/import-preview',{onRequest:async req=>secureImport(req),preHandler:writeHandler,bodyLimit:12*1024*1024,logLevel:'silent'},async req=>{
      const b=req.body;
      importInput(b,['kb_id','title','format','content_base64','confirmed']);
      if(b.confirmed!==true)bad('请明确确认将所选文件交给本机构服务器解析','knowledge_import_confirmation_required');
      const k=baseLoad(req,positive(b.kb_id,'知识库编号'),{write:true}),title=text(b.title,'文档标题',120).trim();
      if(!title)bad('请填写文档标题');
      clearPreviews();if(importPreviews.size>=32||[...importPreviews.values()].filter(x=>x.userId===req.user.id).length>=4)fail(429,'暂存解析预览过多，请稍后重试','knowledge_import_busy');
      const bytes=decodeKnowledgeFile(b.content_base64,b.format),sha=sourceHash(bytes);
      const parsed=await extractKnowledgeFile(bytes,b.format);
      currentManager(req);const current=baseLoad(req,k.id,{write:true});
      if(current.revision!==k.revision)fail(409,'知识库内容或权限已变化，请重新解析预览','knowledge_import_stale');
      clearPreviews();if(importPreviews.size>=32||[...importPreviews.values()].filter(x=>x.userId===req.user.id).length>=4)fail(429,'暂存解析预览过多，请稍后重试','knowledge_import_busy');
      const digest=importDigest(b.format,sha,parsed.content,parsed.segments),id=importPreviewId(),v={...parsed,format:b.format,sha256:sha,size_bytes:bytes.length,digest,title,kbId:k.id,kbRevision:k.revision,orgId:k.org_id,userId:req.user.id,actorOrg:req.user.org_id,role:req.user.role,tv:req.auth.tv,expires:Date.now()+PREVIEW_TTL};
      importPreviews.set(id,v);
      return {data:{preview_id:id,digest,title,content:v.content,segments:v.segments,format:v.format,sha256:sha,size_bytes:v.size_bytes,total_units:v.total_units,empty_units:v.empty_units,expires_in:600}};
    });
    app.post(docs+'/import',{onRequest:async req=>secureImport(req),preHandler:writeHandler,logLevel:'silent'},async(req,reply)=>{
      const b=req.body;
      importInput(b,['kb_id','preview_id','expected_digest','confirm_import']);
      if(b.confirm_import!==true||typeof b.preview_id!=='string'||!(/^[a-f0-9]{48}$/).test(b.preview_id)||typeof b.expected_digest!=='string'||!hex.test(b.expected_digest))bad('请明确核对并确认解析预览','knowledge_import_confirmation_required');
      const k=baseLoad(req,positive(b.kb_id,'知识库编号'),{write:true});
      clearPreviews();const v=importPreviews.get(b.preview_id);
      if(!v||v.kbId!==k.id||v.userId!==req.user.id||v.actorOrg!==req.user.org_id||v.role!==req.user.role||v.tv!==req.auth.tv)inaccessible();
      if(v.kbRevision!==k.revision||v.orgId!==k.org_id||v.digest!==b.expected_digest||v.digest!==importDigest(v.format,v.sha256,v.content,v.segments))
        fail(409,'预览、知识库内容或权限已变化，请重新核对','knowledge_import_stale');
      const data=tx(db,()=>{
        currentManager(req);const current=baseLoad(req,k.id,{write:true});
        if(current.revision!==v.kbRevision)fail(409,'知识库内容或权限已变化，请重新核对','knowledge_import_stale');
        if(row(db,'SELECT d.id FROM knowledge_docs d JOIN knowledge_doc_sources s ON s.doc_id=d.id WHERE d.kb_id=? AND s.sha256=? LIMIT 1',[k.id,v.sha256]))fail(409,'该文件的真实正文已导入本知识库，请检查已有文档','knowledge_import_duplicate');
        const id=insertRow(db,'knowledge_docs',{kb_id:k.id,title:v.title,content:v.content,created_at:now()});
        insertRow(db,'knowledge_doc_sources',{doc_id:id,format:v.format,sha256:v.sha256,size_bytes:v.size_bytes,digest:v.digest,segments_json:JSON.stringify(v.segments),total_units:v.total_units,empty_units:v.empty_units,imported_at:now()});
        const approval=changedDocument(req,k,false);
        audit(db,req,'knowledge.doc.import',id,k.org_id,{kb_id:k.id,format:v.format,size_bytes:v.size_bytes,units:v.segments.length,...approval});
        return {...docDto(req,docLoad(req,id)),...approval};
      });
      importPreviews.delete(b.preview_id);return reply.code(201).send({data});
    });
    app.post(docs,{preHandler:writeHandler},async(req,reply)=>{
      const data=tx(db,()=>{
        const b=req.body||{},k=baseLoad(req,positive(b.kb_id,'知识库编号'),{write:true});
        const id=insertRow(db,'knowledge_docs',{kb_id:k.id,title:text(b.title,'文档标题',120).trim(),content:text(b.content,'文档内容',MAX_DOC,false),created_at:now()});
        const approval=changedDocument(req,k,b.confirm_student_safe);
        audit(db,req,'knowledge.doc.create',id,k.org_id,{kb_id:k.id,...approval});
        return {...docDto(req,docLoad(req,id)),...approval};
      });
      return reply.code(201).send({data});
    });
    const updateDoc=async req=>tx(db,()=>{
      const id=queryId(req.params.id),old=docLoad(req,id,true),b=req.body||{};
      const oldKb=row(db,baseSelect+' WHERE k.id=?',[old.kb_id]);
      const kb=b.kb_id===undefined?old.kb_id:positive(b.kb_id,'知识库编号');
      const target=kb===old.kb_id?oldKb:baseLoad(req,kb,{write:true});
      const title=b.title===undefined?old.title:text(b.title,'文档标题',120).trim();
      const content=b.content===undefined?old.content:text(b.content,'文档内容',MAX_DOC,false);
      const changed=kb!==old.kb_id||title!==old.title||content!==old.content;
      let approval={};
      if(changed){
        updateRow(db,'knowledge_docs',id,{kb_id:kb,title,content,revision:old.revision+1});
        dropDocumentEmbedding(db,id);if(content!==old.content)run(db,'DELETE FROM knowledge_doc_sources WHERE doc_id=?',[id]);
        if(kb!==old.kb_id){const previous=changedDocument(req,oldKb,false);approval={...previous,...changedDocument(req,target,b.confirm_student_safe)};}
        else approval=changedDocument(req,target,b.confirm_student_safe)||{};
      }
      audit(db,req,'knowledge.doc.update',id,target?.org_id??null,{kb_id:kb,changed,...approval});
      return {data:{...docDto(req,docLoad(req,id)),...approval}};
    });
    app.put(docs+'/:id',{preHandler:writeHandler},updateDoc);app.patch(docs+'/:id',{preHandler:writeHandler},updateDoc);
    app.delete(docs+'/:id',{preHandler:writeHandler},async req=>tx(db,()=>{
      const d=docLoad(req,queryId(req.params.id),true),k=row(db,baseSelect+' WHERE k.id=?',[d.kb_id]);
      dropDocumentEmbedding(db,d.id);run(db,'DELETE FROM knowledge_doc_sources WHERE doc_id=?',[d.id]);
      run(db,'DELETE FROM knowledge_docs WHERE id=?',[d.id]);const approval=changedDocument(req,k,false)||{};
      audit(db,req,'knowledge.doc.delete',d.id,k?.org_id??null,{kb_id:d.kb_id,...approval});return {ok:true,...approval};
    }));
  }
  register('/api/admin',platform,platform);register('/api/org',legacyRead,manager);
  app.get('/api/org/knowledge/libraries',{preHandler:reader},async req=>{
    const scope=scopeFor(req,roleAudience(req,{})),data=rows(db,baseSelect+' WHERE '+scope.where.join(' AND ')+' ORDER BY k.id DESC',scope.params).map(k=>libraryDto(req,k));
    return {data,total:data.length};
  });
  const searchHandler=async req=>{
    const result=search(db,req,req.body);
    audit(db,req,'knowledge.search',null,req.user.org_id,{query_length:result.query.length,result_count:result.results.length,doc_ids:[...new Set(result.results.map(x=>x.doc_id))]});
    return {data:result};
  };
  app.post('/api/org/knowledge/search',{preHandler:reader},searchHandler);
  app.post('/api/admin/knowledge/search',{preHandler:platform},searchHandler);
  app.post('/api/org/knowledge/resolve',{preHandler:reader},async req=>{
    if(!req.body||Object.keys(req.body).some(k=>k!=='references'))bad('引用请求不合法');
    const result=resolveKnowledgeReferences(db,req,req.body.references);
    audit(db,req,'knowledge.resolve',null,req.user.org_id,{reference_count:result.length,doc_ids:[...new Set(result.map(x=>x.doc_id))]});
    return {data:{method:METHOD,results:result}};
  });
}
