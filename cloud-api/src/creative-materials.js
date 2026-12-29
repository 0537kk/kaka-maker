import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
import {row,rows,run,tx,insertRow,now} from './db.js';import {HttpError} from './crud.js';import {identityError,auditAction} from './permissions.js';
import {plainAssetText} from './course-asset-validation.js';
import {CREATIVE_FORMATS,materialType,canPreview,canImport,materialFileMetadata,validateMaterialFile} from './creative-material-validation.js';
const MiB=1024*1024,EXPIRE=20*60*1000,KEY=/^[a-f0-9]{32}$/,HASH=/^[a-f0-9]{64}$/,REQUEST=/^[A-Za-z0-9_-]{16,128}$/;
const sha=v=>crypto.createHash('sha256').update(v).digest('hex');
const goodId=v=>Number.isSafeInteger(v)&&v>0;
const missing=()=>new HttpError(404,'该素材不存在或不可访问','not_found');
const bad=()=>new HttpError(400,'创意素材参数无效','material_invalid');
const conflict=()=>new HttpError(409,'素材状态或版本已变化，请刷新核对','material_conflict');
const integrity=()=>new HttpError(409,'素材文件完整性无法确认，请联系管理员核对','material_integrity_failed');
const quota=()=>new HttpError(409,'创意素材仓库容量或待上传数量已达上限','material_quota_exceeded');
const obj=(b,fields)=>b&&typeof b==='object'&&!Array.isArray(b)&&Object.keys(b).every(k=>fields.includes(k));
function id(v){if(typeof v==='string'&&/^[1-9]\d{0,15}$/.test(v))v=Number(v);if(!goodId(v))throw missing();return v;}
function category(db,v){if(v===null||v===undefined)return null;if(!goodId(v)||!row(db,'SELECT id FROM material_categories WHERE id=?',[v]))throw bad();return v;}
function tags(v){if(!Array.isArray(v)||v.length>12)throw bad();return [...new Set(v.map(x=>plainAssetText(x,30)))];}
function oldTags(v){try{return tags(JSON.parse(v||'[]'));}catch{return [];}}
function orgScope(db,req,platform,value){if(platform){if(value===null||value===undefined)return null;if(!goodId(value)||!row(db,'SELECT id FROM orgs WHERE id=?',[value]))throw bad();return value;}if(value!==undefined)throw bad();return req.user.org_id;}
const manager=(actor,platform,m)=>platform?actor.role==='platform_admin':actor.role==='org_admin'&&m.org_id===actor.org_id;
function visible(db,actor,v,platform){const m=row(db,'SELECT * FROM creative_materials WHERE id=?',[id(v)]);if(!m||!manager(actor,platform,m)&&!(m.status==='published'&&m.blob_id!=null&&(m.org_id===null||m.org_id===actor.org_id)))throw missing();return m;}
function blob(db,m){const b=m.blob_id&&row(db,'SELECT * FROM creative_material_blobs WHERE id=?',[m.blob_id]);if(!b||b.owner_org_id!==m.org_id||!KEY.test(b.storage_key)||!HASH.test(b.sha256)||!Object.hasOwn(CREATIVE_FORMATS,b.format)||b.mime!==CREATIVE_FORMATS[b.format].mime||![0,1].includes(b.allow_project_use)||!materialType(b.format))throw integrity();try{materialFileMetadata(b.filename,b.format,b.size_bytes);plainAssetText(b.license_note,240);}catch{throw integrity();}return b;}
function display(db,m){
 const data={id:m.id,org_id:m.org_id,category_id:m.category_id,title:m.title,type:m.type,tags:oldTags(m.tags),status:m.status,revision:m.revision,created_at:m.created_at,updated_at:m.updated_at,delivery_requests:m.delivery_requests,legacy_unmanaged:m.blob_id==null,attachment:null};
 if(m.blob_id==null)return data;
 try{const b=blob(db,m),preview=canPreview(b.format,b.size_bytes),spec={filename:b.filename,format:b.format,mime:b.mime,size_bytes:b.size_bytes,sha256:b.sha256};
  data.attachment={...spec,allow_project_use:Boolean(b.allow_project_use),license_note:b.license_note,download_available:m.status!=='archived',preview_available:m.status!=='archived'&&preview,preview:m.status!=='archived'&&preview?{...spec,source:'original'}:null,import_available:m.status==='published'&&b.allow_project_use===1&&canImport(b.format,b.size_bytes)};
 }catch{data.managed_unavailable=true;}return data;
}
function queryInt(v,def,min,max){if(v===undefined)return def;if(typeof v!=='string'||!/^\d{1,16}$/.test(v)||!Number.isSafeInteger(Number(v))||Number(v)<min||Number(v)>max)throw bad();return Number(v);}
export function listMaterials(db,req,platform){
 const q=req.query||{};if(!obj(q,['scope','q','type','category_id','org_id','status','page','page_size']))throw bad();
 const managed=platform||q.scope==='managed';if(q.scope!==undefined&&!['available','managed'].includes(q.scope)||!platform&&managed&&req.user.role!=='org_admin'||!platform&&q.org_id!==undefined)throw new HttpError(403,'仅管理员可读取自有管理目录','forbidden');
 const where=[],args=[];
 if(!platform){if(managed){where.push('org_id=?');args.push(req.user.org_id);}else{where.push("status='published' AND blob_id IS NOT NULL AND (org_id IS NULL OR org_id=?)");args.push(req.user.org_id);}}
 if(platform&&q.org_id!==undefined){if(q.org_id==='global')where.push('org_id IS NULL');else{where.push('org_id=?');args.push(queryInt(q.org_id,null,1,Number.MAX_SAFE_INTEGER));}}
 if(q.status!==undefined){if(!managed||!['draft','published','archived'].includes(q.status))throw bad();where.push('status=?');args.push(q.status);}
 if(q.type!==undefined){if(!['image','video','audio','doc','template','other'].includes(q.type))throw bad();where.push('type=?');args.push(q.type);}
 if(q.category_id!==undefined){where.push('category_id=?');args.push(queryInt(q.category_id,null,1,Number.MAX_SAFE_INTEGER));}
 if(q.q!==undefined){const term=plainAssetText(q.q,120,false);if(term){where.push("(instr(lower(COALESCE(title,'')),lower(?))>0 OR instr(lower(COALESCE(tags,'')),lower(?))>0)");args.push(term,term);}}
 const page=queryInt(q.page,1,1,100000),page_size=queryInt(q.page_size,30,1,100),w=where.length?' WHERE '+where.join(' AND '):'';
 const total=Number(row(db,'SELECT COUNT(*) n FROM creative_materials'+w,args).n);
 return {data:rows(db,'SELECT * FROM creative_materials'+w+' ORDER BY id DESC LIMIT ? OFFSET ?',[...args,page_size,(page-1)*page_size]).map(m=>display(db,m)),total,page,page_size};
}
export function materialDetail(db,req,v,platform){return display(db,visible(db,req.user,v,platform));}
export function changeMaterial(db,req,v,platform,archive=false){
 const b=req.body;if(!obj(b,archive?['revision']:['revision','title','category_id','tags','status'])||!goodId(b.revision)||!archive&&Object.keys(b).length<2)throw bad();
 return tx(db,()=>{const m=visible(db,req.user,v,platform);if(!manager(req.user,platform,m))throw missing();if(m.revision!==b.revision)throw conflict();
 const status=archive?'archived':b.status??m.status;if(!['draft','published','archived'].includes(status)||status==='published'&&m.blob_id==null)throw new HttpError(409,'历史链接素材未托管，不能作为真实文件发布','material_unmanaged');
 if(status==='published')blob(db,m);
 const title=Object.hasOwn(b,'title')?plainAssetText(b.title,120):m.title,cat=Object.hasOwn(b,'category_id')?category(db,b.category_id):m.category_id,t=Object.hasOwn(b,'tags')?JSON.stringify(tags(b.tags)):m.tags;
 const n=run(db,'UPDATE creative_materials SET title=?,category_id=?,tags=?,status=?,revision=revision+1,updated_at=? WHERE id=? AND revision=?',[title,cat,t,status,now(),m.id,m.revision]);if(Number(n.changes)!==1)throw conflict();
 auditAction(db,req,{action:archive?'creative_material.archive':'creative_material.update',target_type:'creative_material',target_id:m.id,org_id:m.org_id,detail:{status,revision:m.revision+1}});return display(db,row(db,'SELECT * FROM creative_materials WHERE id=?',[m.id]));});
}
function intent(db,req,platform){
 const b=req.body;if(!obj(b,['org_id','title','category_id','tags','filename','format','size_bytes','sha256','request_id','confirm_distribution_rights','allow_project_use','license_note'])||b.confirm_distribution_rights!==true||typeof b.request_id!=='string'||!REQUEST.test(b.request_id)||typeof b.sha256!=='string'||!HASH.test(b.sha256)||typeof b.allow_project_use!=='boolean')throw bad();
 const org_id=orgScope(db,req,platform,b.org_id);materialFileMetadata(b.filename,b.format,b.size_bytes);
 if(b.allow_project_use&&!canImport(b.format,b.size_bytes))throw new HttpError(400,'只有符合项目单文件上限的安全媒体可赋予项目导入许可','material_import_invalid');
 const value={org_id,title:plainAssetText(b.title,120),category_id:category(db,b.category_id),tags:tags(b.tags??[]),filename:b.filename,format:b.format,size_bytes:b.size_bytes,sha256:b.sha256,allow_project_use:b.allow_project_use,license_note:plainAssetText(b.license_note,240)};
 return {value,digest:sha(b.request_id),hash:sha(JSON.stringify(value))};
}
function expire(db){run(db,"UPDATE creative_material_uploads SET status='expired' WHERE status IN ('pending','writing') AND expires_ms<=?",[Date.now()]);}
function capacity(db,org,size,excluded=null){
 const physical=Number(row(db,'SELECT COALESCE(SUM(size_bytes),0) n FROM creative_material_blobs WHERE owner_org_id IS ?',[org]).n);
 const held=row(db,"SELECT COALESCE(SUM(CASE WHEN status IN ('pending','writing') THEN size_bytes ELSE retained_bytes END),0) bytes,COALESCE(SUM(CASE WHEN status IN ('pending','writing') THEN 1 ELSE 0 END),0) n FROM creative_material_uploads WHERE owner_org_id IS ? AND status<>'completed' AND (? IS NULL OR upload_id<>?)",[org,excluded,excluded]);
 const cap=org===null?2048*MiB:512*MiB;
 if(physical+Number(held.bytes)+size>cap||!excluded&&(Number(held.n)>=4||Number(row(db,"SELECT COUNT(*) n FROM creative_material_uploads WHERE status IN ('pending','writing')").n)>=16))throw quota();
}
function uploadDto(db,u){return {upload_id:u.upload_id,status:['pending','writing'].includes(u.status)&&u.expires_ms<=Date.now()?'expired':u.status,size_bytes:u.size_bytes,expires_at:new Date(u.expires_ms).toISOString(),material_id:u.material_id,cleanup_pending:['failed','expired'].includes(u.status)&&u.retained_bytes>0,...(u.material_id?{material:display(db,row(db,'SELECT * FROM creative_materials WHERE id=?',[u.material_id]))}:{})};}
export function beginMaterialUpload(db,req,platform){
 const {value,digest,hash}=intent(db,req,platform),at=Date.now();
 return tx(db,()=>{expire(db);const old=row(db,'SELECT * FROM creative_material_uploads WHERE actor_id=? AND request_digest=?',[req.user.id,digest]);
 if(old){if(old.actor_org_id!==req.user.org_id||old.intent_hash!==hash)throw conflict();return {fresh:false,data:uploadDto(db,old)};}
 capacity(db,value.org_id,value.size_bytes);const upload_id=crypto.randomBytes(16).toString('hex');
 insertRow(db,'creative_material_uploads',{upload_id,actor_id:req.user.id,actor_org_id:req.user.org_id??null,owner_org_id:value.org_id,request_digest:digest,intent_hash:hash,intent_json:JSON.stringify(value),size_bytes:value.size_bytes,status:'pending',created_ms:at,expires_ms:at+EXPIRE,retained_bytes:0});
 return {fresh:true,data:uploadDto(db,row(db,'SELECT * FROM creative_material_uploads WHERE upload_id=?',[upload_id]))};});
}
function ownUpload(db,req,v,platform){
 if(typeof v!=='string'||!KEY.test(v))throw missing();const u=row(db,'SELECT * FROM creative_material_uploads WHERE upload_id=? AND actor_id=? AND actor_org_id IS ?',[v,req.user.id,req.user.org_id??null]);
 if(!u||!platform&&u.owner_org_id!==req.user.org_id||platform&&req.user.role!=='platform_admin')throw missing();return u;
}
export function materialUploadStatus(db,req,v,platform){return uploadDto(db,ownUpload(db,req,v,platform));}
function secureDir(p){const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink())throw integrity();return fs.realpathSync(p);}
function libraryRoot(cloudDir,create=false){try{const root=secureDir(path.resolve(cloudDir)),d=path.join(root,'creative-materials');if(create)try{fs.mkdirSync(d,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}if(secureDir(d)!==d)throw integrity();return d;}catch{throw integrity();}}
function location(cloudDir,key,create=false){if(!KEY.test(key))throw integrity();const dir=path.join(libraryRoot(cloudDir,create),key);if(create)fs.mkdirSync(dir,{mode:0o700});if(secureDir(dir)!==dir)throw integrity();return dir;}
function forceDir(dir){let fd;try{fd=fs.openSync(dir,fs.constants.O_RDONLY);fs.fsyncSync(fd);}finally{if(fd!==undefined)fs.closeSync(fd);}}
function regularFd(dir){const p=path.join(dir,'original'),a=fs.lstatSync(p);if(!a.isFile()||a.isSymbolicLink()||a.nlink!==1||fs.realpathSync(p)!==p)throw integrity();const fd=fs.openSync(p,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));try{const b=fs.fstatSync(fd);if(!b.isFile()||b.nlink!==1||a.ino!==b.ino||a.dev!==b.dev||a.size!==b.size)throw integrity();return fd;}catch(e){fs.closeSync(fd);throw e;}}
function hashFile(fd,size){const a=fs.fstatSync(fd);if(!a.isFile()||a.size!==size||a.nlink!==1)throw integrity();const h=crypto.createHash('sha256'),buf=Buffer.alloc(1024*1024);let at=0;while(at<size){const n=fs.readSync(fd,buf,0,Math.min(size-at,buf.length),at);if(!n)throw integrity();h.update(buf.subarray(0,n));at+=n;}const b=fs.fstatSync(fd);if(b.size!==a.size||b.ctimeMs!==a.ctimeMs||b.mtimeMs!==a.mtimeMs||b.nlink!==1)throw integrity();return h.digest('hex');}
function cleanup(dir){try{if(secureDir(dir)!==dir)return false;for(const name of ['original.part','original']){const p=path.join(dir,name);try{const s=fs.lstatSync(p);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||fs.realpathSync(p)!==p)return false;fs.unlinkSync(p);}catch(e){if(e.code!=='ENOENT')return false;}}fs.rmdirSync(dir);forceDir(path.dirname(dir));return true;}catch{return false;}}
function exactLength(req){const v=req.headers['content-length'];if(typeof v!=='string'||!/^\d{1,10}$/.test(v)||!goodId(Number(v))||req.headers['transfer-encoding']||req.headers['content-type']!=='application/octet-stream'||req.headers['content-encoding']&&req.headers['content-encoding']!=='identity')throw bad();return Number(v);}
async function receive(stream,size,fd,deadline){if(!stream||typeof stream[Symbol.asyncIterator]!=='function')throw bad();const h=crypto.createHash('sha256');let num=0;const timer=setTimeout(()=>stream.destroy?.(conflict()),Math.max(1,deadline-Date.now()));timer.unref?.();try{for await(const part of stream){const b=Buffer.isBuffer(part)?part:Buffer.from(part);num+=b.length;if(num>size||Date.now()>=deadline)throw conflict();if(fd!==null){let at=0;while(at<b.length){const n=fs.writeSync(fd,b,at,b.length-at);if(!n)throw integrity();at+=n;}}h.update(b);}if(num!==size)throw bad();return h.digest('hex');}finally{clearTimeout(timer);}}
function freshActor(db,req){const a=row(db,'SELECT * FROM users WHERE id=?',[req.user.id]);if(!a||a.role!==req.user.role||a.org_id!==req.user.org_id||Number(a.token_version||0)!==req.auth?.tv||req.auth.exp<=Math.floor(Date.now()/1000)||a.must_change_password===1||identityError(db,a))throw new HttpError(401,'登录或权限已失效','session_revoked');return a;}
export async function finishMaterialUpload(db,cloudDir,req,v,platform){
 const size=exactLength(req);
 const u=tx(db,()=>{expire(db);const u=ownUpload(db,req,v,platform);if(size!==u.size_bytes)throw bad();if(u.status==='completed')return u;if(u.status!=='pending')throw conflict();capacity(db,u.owner_org_id,size,v);const r=run(db,"UPDATE creative_material_uploads SET status='writing',retained_bytes=size_bytes WHERE upload_id=? AND status='pending'",[v]);if(Number(r.changes)!==1)throw conflict();return {...u,status:'writing'};});
 let value;try{value=JSON.parse(u.intent_json);if(sha(JSON.stringify(value))!==u.intent_hash)throw integrity();}catch{throw integrity();}
 if(u.status==='completed'){const dig=await receive(req.body,size,null,Date.now()+EXPIRE);if(dig!==value.sha256)throw conflict();return materialUploadStatus(db,{...req,user:freshActor(db,req)},v,platform);}
 let dir,fd,committed=false;
 try{
  dir=location(cloudDir,v,true);fd=fs.openSync(path.join(dir,'original.part'),fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_RDWR|(fs.constants.O_NOFOLLOW??0),0o600);
  const digest=await receive(req.body,size,fd,u.expires_ms);if(digest!==value.sha256)throw conflict();fs.fsyncSync(fd);if(hashFile(fd,size)!==digest)throw integrity();const mime=validateMaterialFile(fd,value.format,size);fs.closeSync(fd);fd=undefined;
  const result=tx(db,()=>{const actor=freshActor(db,req),live=ownUpload(db,{...req,user:actor},v,platform);if(live.status!=='writing'||live.expires_ms<=Date.now())throw conflict();capacity(db,u.owner_org_id,size,v);category(db,value.category_id);orgScope(db,{user:actor},platform,platform?value.org_id:undefined);
    try{fs.lstatSync(path.join(dir,'original'));throw integrity();}catch(e){if(e.code!=='ENOENT')throw e;}fs.renameSync(path.join(dir,'original.part'),path.join(dir,'original'));forceDir(dir);forceDir(path.dirname(dir));
    const bid=insertRow(db,'creative_material_blobs',{storage_key:v,owner_org_id:value.org_id,filename:value.filename,format:value.format,mime,size_bytes:size,sha256:digest,allow_project_use:value.allow_project_use?1:0,license_note:value.license_note,created_by:actor.id,created_at:now()});
    const mid=insertRow(db,'creative_materials',{org_id:value.org_id,category_id:value.category_id,title:value.title,type:materialType(value.format),tags:JSON.stringify(value.tags),status:'draft',url:null,cover:null,downloads:0,blob_id:bid,created_at:now(),updated_at:now(),revision:1,delivery_requests:0});
    run(db,"UPDATE creative_material_uploads SET status='completed',material_id=?,retained_bytes=0 WHERE upload_id=? AND status='writing'",[mid,v]);auditAction(db,req,{action:'creative_material.upload',target_type:'creative_material',target_id:mid,org_id:value.org_id,detail:{format:value.format,size_bytes:size,allow_project_use:value.allow_project_use}});return materialUploadStatus(db,req,v,platform);
  });committed=true;return result;
 }catch(e){if(fd!==undefined)try{fs.closeSync(fd);}catch{};if(!committed){const removed=dir?cleanup(dir):false;run(db,"UPDATE creative_material_uploads SET status=CASE WHEN expires_ms<=? THEN 'expired' ELSE 'failed' END,retained_bytes=CASE WHEN ? THEN 0 ELSE retained_bytes END WHERE upload_id=? AND status='writing'",[Date.now(),removed?1:0,v]);}if(e instanceof HttpError)throw e;throw integrity();}
}
export function materialBinary(db,cloudDir,req,reply,v,platform,operation){
 const m=visible(db,req.user,v,platform);if(m.status==='archived'||m.blob_id==null)throw missing();const b=blob(db,m);
 if(operation==='preview'&&!canPreview(b.format,b.size_bytes))throw new HttpError(409,'此素材仅支持下载原件','material_preview_unavailable');
 if(operation==='import'&&(platform||m.status!=='published'||b.allow_project_use!==1||!canImport(b.format,b.size_bytes)))throw new HttpError(403,'此素材没有作品导入许可','material_import_forbidden');
 let fd;try{fd=regularFd(location(cloudDir,b.storage_key));if(hashFile(fd,b.size_bytes)!==b.sha256)throw integrity();
 if(operation!=='preview')run(db,'UPDATE creative_materials SET delivery_requests=delivery_requests+1 WHERE id=?',[m.id]);
 const ext=CREATIVE_FORMATS[b.format].extensions[0];
 reply.header('Content-Type',b.mime).header('Content-Length',String(b.size_bytes)).header('X-Content-SHA256',b.sha256).header('Content-Disposition',`${operation==='preview'?'inline':'attachment'}; filename="creative-material.${ext}"; filename*=UTF-8''${encodeURIComponent(b.filename).replace(/[!'()*]/g,x=>'%'+x.charCodeAt(0).toString(16).toUpperCase())}`).header('Cache-Control','no-store, max-age=0').header('X-Content-Type-Options','nosniff').header('Referrer-Policy','no-referrer').header('Content-Security-Policy',"sandbox; default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'");
 const stream=fs.createReadStream(null,{fd,autoClose:true,start:0,end:b.size_bytes-1});fd=undefined;return reply.send(stream);
 }catch(e){if(fd!==undefined)try{fs.closeSync(fd);}catch{};if(e instanceof HttpError)throw e;throw integrity();}
}
