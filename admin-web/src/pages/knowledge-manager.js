// Web knowledge access is capability- and tenant-scoped. The server remains
// authoritative for ownership, indexing, student visibility and retrieval.
import {can} from '../permissions.js';
const id=value=>{const n=Number(value);return ['number','string'].includes(typeof value)&&Number.isSafeInteger(n)&&n>0?n:null;};
const count=value=>{const n=Number(value);return ['number','string'].includes(typeof value)&&value!==''&&Number.isSafeInteger(n)&&n>=0?n:null;};
const bool=value=>value===true||value===1||value==='1';
const str=(value,max)=>typeof value==='string'?(max?value.slice(0,max):value):'';
const list=value=>Array.isArray(value)?value:[];
export const LIBRARY_STATUS=['draft','published','archived'];
export const LIBRARY_LABEL={draft:'草稿',published:'已发布',archived:'已下线'};
export function knowledgeAccess(user,scope){
 if(!can(user,'knowledge.manage')||user?.status!=='active'||!id(user.id))return false;
 if(scope==='admin')return user.role==='platform_admin'&&user.org_id==null;
 return scope==='org'&&user.role==='org_admin'&&id(user.org_id)!==null&&id(user.org?.id)===id(user.org_id)&&user.org?.status==='active';
}
export function knowledgeSessionKey(user,scope){return [scope,user?.id??'',user?.org_id??'',user?.role??'',knowledgeAccess(user,scope)].join('|');}
export function normalizeLibrary(user,scope,row){
 if(!knowledgeAccess(user,scope)||!id(row?.id)||!LIBRARY_STATUS.includes(row.status))return null;
 const orgId=row.org_id===null?null:id(row.org_id);
 if(row.org_id!==null&&orgId===null)return null;
 const owned=scope==='admin'||orgId===id(user.org_id);
 if(scope==='org'&&!owned&&(orgId!==null||row.status!=='published'))return null;
 const agentEnabled=bool(row.agent_enabled),studentVisible=row.status==='published'&&agentEnabled&&bool(row.student_visible);
 return {id:id(row.id),orgId,name:str(row.name,120)||'未命名知识库',description:str(row.description,2000),status:row.status,
  agentEnabled,studentVisible,docCount:count(row.doc_count),createdAt:str(row.created_at,80),
  canEdit:owned&&row.can_edit===true,canReadDocs:owned||row.status==='published'&&agentEnabled,isPublic:orgId===null};
}
export function normalizeDocument(library,row){
 if(!library?.canReadDocs||!id(row?.id)||id(row.kb_id)!==library.id||typeof row.title!=='string'||typeof row.content!=='string')return null;
 return {id:id(row.id),kbId:library.id,title:str(row.title,120),content:str(row.content,50000),createdAt:str(row.created_at,80),canEdit:library.canEdit&&row.can_edit===true,source:row.source&&['pdf','docx','txt'].includes(row.source.format)?{format:row.source.format}:null};
}
export function initialLibraryForm(library,scope){
 const published=library?.status==='published',agentEnabled=published&&library?.agentEnabled===true;
 return {name:library?.name||'',description:library?.description||'',orgId:scope==='admin'&&library?.orgId!=null?String(library.orgId):'',
  status:library?.status||'draft',agentEnabled:Boolean(agentEnabled),studentVisible:Boolean(agentEnabled&&library?.studentVisible),confirmSafe:false};
}
function required(value,max,label){
 if(typeof value!=='string'||!value.trim()||value.trim().length>max)throw new Error(label+'应填写 1–'+max+' 字。');
 return value.trim();
}
export function buildLibraryPayload({user,scope,library=null,form,orgs=[]}){
 if(!knowledgeAccess(user,scope)||library&&!library.canEdit)throw new Error('当前知识库为只读，或账号没有管理权限。');
 const name=required(form.name,120,'知识库名称');
 const description=String(form.description??'');if(description.length>2000)throw new Error('知识库简介不能超过 2000 字。');
 if(!LIBRARY_STATUS.includes(form.status))throw new Error('发布状态无效。');
 const agent_enabled=Boolean(form.agentEnabled),student_visible=Boolean(form.studentVisible);
 if(agent_enabled&&form.status!=='published')throw new Error('请先发布知识库，再允许 AI 检索。');
 if(student_visible&&(form.status!=='published'||!agent_enabled))throw new Error('学生可见必须同时满足已发布和允许 AI 检索。');
 if(student_visible&&!form.confirmSafe)throw new Error('请明确确认内容适合教学且不含学生个人隐私。');
 const payload={name,description,status:form.status,agent_enabled,student_visible};
 if(student_visible)payload.confirm_student_safe=true;
 if(scope==='admin'&&!library){
   const owner=form.orgId===''||form.orgId==null?null:id(form.orgId);
   if(owner===null&&form.orgId!==''&&form.orgId!=null||owner!==null&&!list(orgs).some(o=>id(o?.id)===owner))throw new Error('请选择有效的机构归属。');
   payload.org_id=owner;
 }
 return payload;
}
export function buildDocumentPayload({library,doc=null,form}){
 if(!library?.canEdit||doc&&(!doc.canEdit||doc.kbId!==library.id))throw new Error('该知识库或文档只读，没有修改权限。');
 const title=required(form.title,120,'文档标题');
 const content=typeof form.content==='string'?form.content:'';
 if(!content.trim()||content.length>50000)throw new Error('请输入 1–50000 字的纯文本文档正文。');
 const payload={...(!doc?{kb_id:library.id}:{}),title,content};
 if(library.studentVisible&&form.confirmSafe)payload.confirm_student_safe=true;
 return payload;
}
export function buildPreviewPayload(library,query,audience){
 if(!library||library.status!=='published'||!library.agentEnabled)throw new Error('知识库须已发布且允许 AI 检索，才能预览实际检索。');
 if(audience==='student'&&!library.studentVisible)throw new Error('此知识库尚未显式批准学生可见。');
 if(!['teacher','student'].includes(audience))throw new Error('检索身份无效。');
 return {query:required(query,200,'检索问题'),kb_ids:[library.id],audience,limit:5};
}
export function normalizePreview(library,response,query){
 const data=response?.data;
 if(data?.method!=='keyword-bigram'||data.query!==query||!Array.isArray(data.results))throw new Error('检索预览响应不匹配，请重新查询。');
 const rows=[];
 for(const r of data.results){
   if(!library||id(r?.kb_id)!==library.id||!id(r.doc_id)||typeof r.excerpt!=='string'||typeof r.doc_title!=='string')continue;
   const start=count(r.start),end=count(r.end);if(start===null||end===null||end<=start)continue;
   const ref=r.ref;if(ref&&(id(ref.kb_id)!==library.id||id(ref.doc_id)!==id(r.doc_id)||count(ref.start)!==start||count(ref.end)!==end))continue;
   rows.push({kbId:library.id,kbName:str(r.kb_name,120)||library.name,docId:id(r.doc_id),docTitle:str(r.doc_title,120),excerpt:r.excerpt,start,end,
    score:Number.isFinite(r.score)?r.score:null,source:r.source&&Number.isSafeInteger(r.source.index)&&r.source.index>0&&({pdf:'page',docx:'paragraph',txt:'line'})[r.source.format]===r.source.unit?r.source:null,contentHash:str(r.content_hash,100),excerptHash:str(r.excerpt_hash,100)});
 }
 return {query:data.query,method:data.method,results:rows,limit:count(data.limit),truncated:data.truncated===true};
}
const endpoint=scope=>{if(!['admin','org'].includes(scope))throw new Error('未知知识库管理范围');return '/'+scope;};
export function libraryListPath(scope,{page=1,status='',orgId='',q=''}={}){
 const params=new URLSearchParams({page:String(Math.max(1,Math.trunc(Number(page)||1))),page_size:'50'});
 if(LIBRARY_STATUS.includes(status))params.set('status',status);
 if(orgId==='global'||id(orgId))params.set('org_id',String(orgId));
 if(typeof q==='string'&&q.trim())params.set('q',q.trim().slice(0,200));
 return endpoint(scope)+'/knowledge-bases?'+params;
}
export const librariesPath=scope=>endpoint(scope)+'/knowledge-bases';
export function libraryPath(scope,kbId){if(!id(kbId))throw new Error('无效知识库编号');return librariesPath(scope)+'/'+id(kbId);}
export const documentsPath=scope=>endpoint(scope)+'/knowledge-docs';
export function documentPath(scope,docId){if(!id(docId))throw new Error('无效文档编号');return documentsPath(scope)+'/'+id(docId);}
export function documentsListPath(scope,kbId,page=1){if(!id(kbId))throw new Error('无效知识库编号');return documentsPath(scope)+'?kb_id='+id(kbId)+'&page='+Math.max(1,Math.trunc(Number(page)||1))+'&page_size=50';}
export const searchPath=scope=>endpoint(scope)+'/knowledge/search';
export function knowledgeError(error){
 if(error?.status===403||error?.status===404)return '记录不存在或当前没有访问权限。';
 if(error?.status===401)return '登录状况已失效，请重新登录。';
 if(error?.code==='knowledge_base_not_empty')return '知识库仍有文档，请先逐篇清理文档再删除知识库。';
 return error?.message||'暂时无法完成操作，请刷新后重试。';
}
