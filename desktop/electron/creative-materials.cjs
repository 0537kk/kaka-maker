// Fixed material entity endpoints and local media import. No URL/path/byte
// payload comes from the renderer; only metadata pins and explicit intent.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const transfer=require('./project-transfer.cjs'),course=require('./course-assets.cjs');
const ROOT='/api/org/creative-materials',MiB=1024*1024,FORMATS={...course.FORMATS,wav:{mime:'audio/wav',ext:['wav'],max:32*MiB}};
const REQUEST=/^[A-Za-z0-9_-]{16,128}$/,HASH=/^[a-f0-9]{64}$/,pos=v=>Number.isSafeInteger(v)&&v>0;
const invalid=()=>course.fail('material_invalid','素材操作参数无效，请刷新素材库后重选。');
const denied=()=>course.fail('material_import_forbidden','当前素材没有作品导入许可或许可已变化。',403);
const text=(v,max)=>typeof v==='string'&&v.trim()&&Array.from(v).length<=max&&!/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/u.test(v)?v:null;
function fields(v,keys){return v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));}
const importable=p=>['png','jpeg','mp4','wav'].includes(p.format)&&p.size_bytes<=transfer.MAX_FILE;
const previewable=p=>p.format!=='pptx'&&(p.format!=='mp4'||p.size_bytes<=64*MiB);
function proof(v,exact=false){
 if(!v||exact&&!fields(v,['filename','format','mime','size_bytes','sha256'])||!Object.hasOwn(FORMATS,v.format))throw invalid();const f=FORMATS[v.format],name=v.filename;
 if(!text(name,120)||name!==name.trim()||/[\\/:]/.test(name)||name.startsWith('.')||name.endsWith('.')||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)||!f.ext.includes(name.split('.').at(-1).toLowerCase())||v.mime!==f.mime||!pos(v.size_bytes)||v.size_bytes>f.max||typeof v.sha256!=='string'||!HASH.test(v.sha256))throw invalid();
 return {filename:name,format:v.format,mime:f.mime,size_bytes:v.size_bytes,sha256:v.sha256};
}
function item(v,orgId){
 if(!v||!pos(v.id)||v.org_id!==null&&v.org_id!==orgId||v.status!=='published'||!pos(v.revision)||!text(v.title,120)||!['image','video','audio','doc'].includes(v.type)||v.category_id!==null&&!pos(v.category_id)||!Array.isArray(v.tags)||v.tags.length>12||v.tags.some(t=>!text(t,30)))throw invalid();
 if(v.managed_unavailable===true)return {id:v.id,title:v.title,org_id:v.org_id,type:v.type,status:'published',revision:v.revision,category_id:v.category_id,tags:v.tags,managed_unavailable:true,attachment:null};
 const a=v.attachment,p=proof(a);
 if(typeof a.allow_project_use!=='boolean'||!text(a.license_note,240)||a.download_available!==true||typeof a.import_available!=='boolean'||typeof a.preview_available!=='boolean'||
    a.import_available!==(a.allow_project_use&&importable(p))||a.preview_available!==previewable(p))throw invalid();
 let preview=null;if(a.preview_available){const pp=proof(a.preview);if(a.preview.source!=='original'||JSON.stringify(pp)!==JSON.stringify(p))throw invalid();preview={...pp,source:'original'};}else if(a.preview!==null)throw invalid();
 return {id:v.id,title:v.title,org_id:v.org_id,type:v.type,status:'published',revision:v.revision,category_id:v.category_id,tags:[...v.tags],attachment:{...p,allow_project_use:a.allow_project_use,license_note:a.license_note,download_available:true,preview_available:a.preview_available,preview,import_available:a.import_available}};
}
function listInput(v){if(!fields(v,['expectedEpoch','q','type','categoryId','page'])||!Number.isSafeInteger(v.expectedEpoch)||v.expectedEpoch<0||typeof v.q!=='string'||Array.from(v.q).length>120||/[\u0000-\u001f\u007f]/.test(v.q)||!['','image','video','audio','doc'].includes(v.type)||v.categoryId!==null&&!pos(v.categoryId)||!pos(v.page)||v.page>100000)throw invalid();const q=new URLSearchParams({scope:'available',page:String(v.page),page_size:'30'});if(v.q.trim())q.set('q',v.q.trim());if(v.type)q.set('type',v.type);if(v.categoryId!==null)q.set('category_id',String(v.categoryId));return {epoch:v.expectedEpoch,endpoint:ROOT+'?'+q};}
function categoriesInput(v){if(!fields(v,['expectedEpoch'])||!Number.isSafeInteger(v.expectedEpoch)||v.expectedEpoch<0)throw invalid();return v.expectedEpoch;}
function listReply(reply,orgId){if(!reply||!Array.isArray(reply.data)||reply.data.length>30||!Number.isSafeInteger(reply.total)||reply.total<0||!pos(reply.page)||reply.page_size!==30)throw invalid();return {data:reply.data.map(v=>item(v,orgId)),total:reply.total,page:reply.page,page_size:30};}
function categoriesReply(reply){if(!Array.isArray(reply?.data)||reply.data.length>1000)throw invalid();return {data:reply.data.map(c=>{if(!pos(c?.id)||!text(c.name,120))throw invalid();return {id:c.id,name:c.name};})};}
function request(v,action){
 const keys=['materialId','expectedEpoch','expectedRevision','requestId','proof'];
 if(action==='import')keys.push('projectId','expectedGeneration','confirmed');
 if(!['preview','download','import'].includes(action)||!fields(v,keys)||!pos(v.materialId)||!pos(v.expectedRevision)||!Number.isSafeInteger(v.expectedEpoch)||v.expectedEpoch<0||typeof v.requestId!=='string'||!REQUEST.test(v.requestId))throw invalid();
 const p=proof(v.proof,true);if(action==='preview'&&!previewable(p))throw invalid();
 if(action==='import'&&(!importable(p)||typeof v.projectId!=='string'||!/^[a-z0-9][a-z0-9-]{0,63}$/.test(v.projectId)||!Number.isSafeInteger(v.expectedGeneration)||v.expectedGeneration<0||v.confirmed!==true))throw denied();
 return {...v,proof:p,endpoint:ROOT+'/'+v.materialId+'/'+action};
}
function cancel(v){if(!fields(v,['expectedEpoch','requestId'])||!Number.isSafeInteger(v.expectedEpoch)||v.expectedEpoch<0||typeof v.requestId!=='string'||!REQUEST.test(v.requestId))throw invalid();return v;}
function assertImportBinding(raw,req,orgId){const m=item(raw,orgId);if(m.id!==req.materialId||m.revision!==req.expectedRevision||!m.attachment?.import_available||JSON.stringify(proof(m.attachment))!==JSON.stringify(req.proof))throw denied();return m;}
function relative(req){return transfer.portablePath('assets/materials/material-'+req.materialId+'-'+req.proof.sha256.slice(0,16)+'.'+FORMATS[req.proof.format].ext[0]);}
const fold=x=>x.normalize('NFC').toUpperCase();
function inspectProject(root,req){
 let files;try{files=transfer.collectProject(root,{allowEmpty:true});}catch{throw course.fail('material_project_limit','当前作品包含不安全路径或超过 80 文件、单个 8 MiB、总 24 MiB 的可携带上限；请先核对作品。',409);}
 const rel=relative(req),existing=files.find(f=>fold(f.path)===fold(rel));
 if(existing){if(existing.path!==rel||existing.sha256!==req.proof.sha256||existing.size!==req.proof.size_bytes)throw course.fail('material_path_conflict','当前作品已有同名但不同内容的文件，不会覆盖。',409);return {rel,already:true};}
 if(files.length>=transfer.MAX_FILES||files.reduce((n,f)=>n+f.size,0)+req.proof.size_bytes>transfer.MAX_TOTAL)throw course.fail('material_project_limit','导入后会超过作品 80 文件或 24 MiB 上限；请先整理作品。',409);
 return {rel,already:false};
}
function saveImport(root,req,bytes,guard,checkPath){
 guard();const state=inspectProject(root,req);if(state.already)return {path:state.rel,already_present:true};
 const segments=state.rel.split('/'),created=[];let at=root,target;
 try{
  for(const part of segments.slice(0,-1)){
   checkPath(at,{mustExist:true});const names=fs.readdirSync(at),alias=names.find(n=>fold(n)===fold(part));if(alias&&alias!==part)throw course.fail('material_path_conflict','项目素材目录存在大小写或名称冲突，不会覆盖。',409);
   at=path.join(at,part);checkPath(at);
   if(!alias){fs.mkdirSync(at,{mode:0o700});created.push(at);}if(!fs.lstatSync(checkPath(at,{mustExist:true})).isDirectory())throw course.fail('material_path_conflict','素材目录已被其他文件占用。',409);
  }
  target=checkPath(path.join(at,segments.at(-1)));guard();const result=course.saveVerifiedBytes(target,req.proof,bytes,guard,FORMATS);if(!result.saved)throw invalid();
  return {path:state.rel,already_present:false};
 }catch(e){for(const d of created.reverse())try{fs.rmdirSync(d);}catch{};throw e;}
}
module.exports={ROOT,FORMATS,proof,request,cancel,listInput,categoriesInput,listReply,categoriesReply,assertImportBinding,inspectProject,saveImport};
