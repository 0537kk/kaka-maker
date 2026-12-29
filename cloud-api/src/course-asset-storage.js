import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {row,rows,run,tx,insertRow,now} from './db.js';
import {HttpError} from './crud.js';
import {assertPermission,identityError,auditAction} from './permissions.js';
import {COURSE_ASSET_FORMATS,MAX_VIDEO_PREVIEW,plainAssetText,validateAssetFileName,validateAssetSize,validateCourseAsset} from './course-asset-validation.js';
const MiB=1024*1024,ORG_QUOTA=2048*MiB,PLATFORM_QUOTA=8192*MiB,LESSON_LIMIT=50,EXPIRE=20*60*1000;
const KEY=/^[a-f0-9]{32}$/,HASH=/^[a-f0-9]{64}$/,REQUEST=/^[A-Za-z0-9_-]{16,128}$/;
const sha=v=>crypto.createHash('sha256').update(v).digest('hex');
const integrity=()=>new HttpError(409,'课程附件完整性无法确认，请联系管理员核对','asset_integrity_failed');
const missing=()=>new HttpError(404,'课程附件或课时不存在','not_found');
const bad=()=>new HttpError(400,'课程附件上传参数无效','asset_upload_invalid');
const digestError=()=>new HttpError(409,'实际文件与此次预约或已完成上传的内容摘要不一致','asset_upload_digest_mismatch');
const quota=()=>new HttpError(409,'课程资源容量或待处理上传数量已达上限','asset_quota_exceeded');
const stateError=()=>new HttpError(409,'上传已失效、处理中或不可重复写入，请核对状态后重新选择文件','asset_upload_unavailable');
const validId=v=>Number.isSafeInteger(v)&&v>0;
const parseId=v=>{if(typeof v==='string'&&/^[1-9][0-9]{0,15}$/.test(v))v=Number(v);if(!validId(v))throw missing();return v;};
const scopeOrg=c=>c.org_id??null;

export function allowCourseUnpublished(actor,c,platform=false){return platform||c.source==='school'&&actor.org_id!=null&&Number(c.org_id)===Number(actor.org_id)&&['org_admin','teacher'].includes(actor.role);}
export function canSeeCourse(actor,c,platform=false){
 if(!c)return false;if(allowCourseUnpublished(actor,c,platform))return true;
 return c.status==='published'&&(c.source==='official'||c.source==='school'&&actor.org_id!=null&&Number(c.org_id)===Number(actor.org_id)||['school','plaza'].includes(c.source)&&c.plaza_status==='approved');
}
export function visibleResourceLesson(db,actor,id,platform=false){
 const lesson=row(db,'SELECT * FROM lessons WHERE id=?',[parseId(id)]);
 const course=lesson&&row(db,'SELECT * FROM course_series WHERE id=?',[lesson.series_id]);
 if(!lesson||!course||!canSeeCourse(actor,course,platform)||!allowCourseUnpublished(actor,course,platform)&&lesson.status!=='published')throw missing();
 return {lesson,course};
}
export function assertResourceManager(actor,course,platform=false){
 assertPermission(actor,'course.manage');
 if(platform){if(actor.role!=='platform_admin')throw missing();return;}
 if(actor.role!=='org_admin'||course.source!=='school'||Number(actor.org_id)!==Number(course.org_id))throw new HttpError(403,'仅能维护本机构课程资源','readonly_course');
}
export function visibleResourceAsset(db,actor,id,platform=false){
 const asset=row(db,'SELECT * FROM lesson_assets WHERE id=?',[parseId(id)]);
 if(!asset)throw missing();const {lesson,course}=visibleResourceLesson(db,actor,asset.lesson_id,platform);return {asset,lesson,course};
}
function blobProof(db,id){
 if(!validId(id))throw integrity();const b=row(db,'SELECT * FROM course_asset_blobs WHERE id=?',[id]);
 if(!b||b.state!=='ready'||b.purged_at!==null||!KEY.test(b.storage_key)||!HASH.test(b.sha256)||!Object.hasOwn(COURSE_ASSET_FORMATS,b.format)||b.mime!==COURSE_ASSET_FORMATS[b.format].mime)throw integrity();
 try{validateAssetSize(b.size_bytes,b.format);validateAssetFileName(b.filename,b.format);}catch{throw integrity();}
 return b;
}
function previewBlob(db,a,b){
 if(['pdf','png','jpeg'].includes(b.format)||b.format==='mp4'&&b.size_bytes<=MAX_VIDEO_PREVIEW)return {blob:b,source:'original'};
 if(b.format==='pptx'&&a.preview_blob_id!==null&&a.preview_blob_id!==undefined){
  const p=blobProof(db,a.preview_blob_id);if(!['pdf','png','jpeg'].includes(p.format))throw integrity();return {blob:p,source:'author_provided'};
 }
 return null;
}
function publicBlob(b){return {filename:b.filename,format:b.format,mime:b.mime,size_bytes:b.size_bytes,sha256:b.sha256};}
export function lessonAssetDto(db,a){
 const {blob_id,preview_blob_id,file_path,...rest}=a;
 if(blob_id==null)return {...rest,file_path:null,attachment:null,legacy_path_present:!!file_path};
 try{
  const b=blobProof(db,blob_id),p=previewBlob(db,a,b);
  return {...rest,file_path:null,url:null,content:null,kind:b.format,attachment:{...publicBlob(b),allow_cross_org_copy:b.allow_cross_org_copy===1,download_available:true,preview_available:!!p,preview:p?{...publicBlob(p.blob),source:p.source}:null}};
 }catch{return {...rest,file_path:null,url:null,content:null,attachment:null,managed_unavailable:true};}
}
function quotaBytes(org){return org===null?PLATFORM_QUOTA:ORG_QUOTA;}
function logicalBytes(db,org){
 return Number(row(db,`SELECT COALESCE(SUM(COALESCE(b.size_bytes,0)+COALESCE(p.size_bytes,0)),0) n
 FROM lesson_assets a JOIN lessons l ON l.id=a.lesson_id JOIN course_series c ON c.id=l.series_id
 LEFT JOIN course_asset_blobs b ON b.id=a.blob_id LEFT JOIN course_asset_blobs p ON p.id=a.preview_blob_id WHERE c.org_id IS ?`,[org]).n);
}
function pending(db,org,at,excluded=null){
 return row(db,`SELECT COALESCE(SUM(size_bytes),0) bytes,COUNT(*) n FROM course_asset_uploads WHERE owner_org_id IS ? AND status IN ('pending','writing') AND expires_ms>? AND (? IS NULL OR upload_id<>?)`,[org,at,excluded,excluded]);
}
function assertLogicalCapacity(db,org,bytes,at=Date.now(),excluded=null){
 if(logicalBytes(db,org)+Number(pending(db,org,at,excluded).bytes)+bytes>quotaBytes(org))throw quota();
}
function lessonCount(db,lessonId,at,excluded=null){
 const used=row(db,'SELECT COUNT(*) n FROM lesson_assets WHERE lesson_id=? AND blob_id IS NOT NULL',[lessonId]).n;
 const held=row(db,`SELECT COUNT(*) n FROM course_asset_uploads WHERE lesson_id=? AND status IN ('pending','writing') AND expires_ms>? AND (? IS NULL OR upload_id<>?)`,[lessonId,at,excluded,excluded]).n;
 return Number(used)+Number(held);
}
function expireReservations(db,at){run(db,"UPDATE course_asset_uploads SET status='expired' WHERE status IN ('pending','writing') AND expires_ms<=?",[at]);}
function ownerPhysical(db,org){return Number(row(db,`SELECT (SELECT COALESCE(SUM(size_bytes),0) FROM course_asset_blobs WHERE owner_org_id IS ? AND purged_at IS NULL)+(SELECT COALESCE(SUM(retained_bytes),0) FROM course_asset_uploads WHERE owner_org_id IS ? AND status IN ('failed','expired')) n`,[org,org]).n);}
function checkUploadQuota(db,org,lessonId,size,at,excluded=null){
 expireReservations(db,at);
 const hold=pending(db,org,at,excluded);
 if(ownerPhysical(db,org)+Number(hold.bytes)+size>quotaBytes(org)||lessonCount(db,lessonId,at,excluded)>=LESSON_LIMIT)throw quota();
 assertLogicalCapacity(db,org,size,at,excluded);
 if(!excluded&&(Number(hold.n)>=4||Number(row(db,"SELECT COUNT(*) n FROM course_asset_uploads WHERE status IN ('pending','writing') AND expires_ms>?",[at]).n)>=16))throw quota();
}
function editCourse(db,id){run(db,"UPDATE course_series SET updated_at=?,version=version+1,plaza_status=CASE WHEN plaza_status='approved' AND source='school' THEN 'pending' ELSE plaza_status END WHERE id=?",[now(),id]);}
function safeDir(p){const st=fs.lstatSync(p);if(!st.isDirectory()||st.isSymbolicLink())throw integrity();return fs.realpathSync(p);}
function rootDir(cloudDir,create=false){
 try{
  const root=safeDir(path.resolve(cloudDir)),folder=path.join(root,'course-assets');
  if(create){try{fs.mkdirSync(folder,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}}
  if(safeDir(folder)!==folder)throw integrity();return folder;
 }catch{throw integrity();}
}
function objectDirectory(cloudDir,key,create=false){
 if(typeof key!=='string'||!KEY.test(key))throw integrity();
 const root=rootDir(cloudDir,create),dir=path.join(root,key);
 if(create)fs.mkdirSync(dir,{mode:0o700});if(safeDir(dir)!==dir)throw integrity();return dir;
}
function regularFd(dir,base,flags){
 const p=path.join(dir,base),st=fs.lstatSync(p);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||fs.realpathSync(p)!==p)throw integrity();
 const fd=fs.openSync(p,flags|(fs.constants.O_NOFOLLOW??0));
 try{const f=fs.fstatSync(fd);if(!f.isFile()||f.nlink!==1||f.dev!==st.dev||f.ino!==st.ino||f.size!==st.size)throw integrity();return fd;}catch(e){fs.closeSync(fd);throw e;}
}
function forceDir(dir){let fd;try{fd=fs.openSync(dir,fs.constants.O_RDONLY);fs.fsyncSync(fd);}finally{if(fd!==undefined)fs.closeSync(fd);}}
function hashReadFd(fd,bytes){
 const initial=fs.fstatSync(fd),h=crypto.createHash('sha256'),buffer=Buffer.alloc(1024*1024);let at=0;
 if(initial.size!==bytes||initial.nlink!==1||!initial.isFile())throw integrity();
 while(at<bytes){const n=fs.readSync(fd,buffer,0,Math.min(buffer.length,bytes-at),at);if(!n)throw integrity();h.update(buffer.subarray(0,n));at+=n;}
 const end=fs.fstatSync(fd);if(end.size!==initial.size||end.mtimeMs!==initial.mtimeMs||end.ctimeMs!==initial.ctimeMs||end.nlink!==1)throw integrity();return h.digest('hex');
}
function cleanupUploadDir(dir){
 // A failed/crashed writer retains its reserved physical quota until exact
 // known bytes are proven removed. Never recursively delete unknown entries.
 try{if(safeDir(dir)!==dir)return false;
  for(const name of ['original.part','original']){const p=path.join(dir,name);try{const st=fs.lstatSync(p);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||fs.realpathSync(p)!==p)return false;fs.unlinkSync(p);}catch(e){if(e.code!=='ENOENT')return false;}}
  fs.rmdirSync(dir);forceDir(path.dirname(dir));return true;
 }catch{return false;}
}
export function retireAssetRefs(db,ids){
 const retired=[];for(const id of new Set(ids.filter(validId))){
  const b=row(db,'SELECT * FROM course_asset_blobs WHERE id=?',[id]);if(!b||b.state!=='ready')continue;
  if(!row(db,'SELECT id FROM lesson_assets WHERE blob_id=? OR preview_blob_id=? LIMIT 1',[id,id])){
   run(db,"UPDATE course_asset_blobs SET state='retired',retired_at=? WHERE id=? AND state='ready'",[now(),id]);retired.push(id);
  }
 }return retired;
}
export function purgeRetiredAssets(db,cloudDir,ids){
 for(const id of ids){const b=row(db,"SELECT * FROM course_asset_blobs WHERE id=? AND state='retired' AND purged_at IS NULL",[id]);if(!b)continue;
  // Retired references cannot be reattached. SQLite commit precedes deletion;
  // on failure keep the metadata and charge physical quota until repaired.
  try{
   const root=rootDir(cloudDir),dir=path.join(root,b.storage_key);if(!KEY.test(b.storage_key))throw integrity();
   if(fs.existsSync(dir)||fs.lstatSync(root).isSymbolicLink()){
     if(safeDir(dir)!==dir)throw integrity();
     const f=path.join(dir,'original');try{const fd=regularFd(dir,'original',fs.constants.O_RDONLY);fs.closeSync(fd);fs.unlinkSync(f);}catch(e){if(e.code!=='ENOENT')throw e;}
     fs.rmdirSync(dir);forceDir(root);
   }else{try{fs.lstatSync(dir);throw integrity();}catch(e){if(e.code!=='ENOENT')throw e;}}
   run(db,"UPDATE course_asset_blobs SET purged_at=? WHERE id=? AND state='retired' AND purged_at IS NULL",[now(),id]);
  }catch{/* No false claim of reclaimed storage or deletion of unknown bytes. */}
 }
}
export function safeCopyAssetRefs(db,a,source,target,targetLessonId){
 if(a.blob_id==null)return {blob_id:null,preview_blob_id:null,file_path:a.file_path??null};
 const b=blobProof(db,a.blob_id),p=a.preview_blob_id?blobProof(db,a.preview_blob_id):null;
 if(scopeOrg(source)!==scopeOrg(target)&&(b.allow_cross_org_copy!==1||p&&p.allow_cross_org_copy!==1))throw new HttpError(409,'课包含未授权跨机构复制的文件资源','asset_copy_restricted');
 if(lessonCount(db,targetLessonId,Date.now())>=LESSON_LIMIT)throw quota();
 assertLogicalCapacity(db,scopeOrg(target),b.size_bytes+(p?.size_bytes??0));
 return {blob_id:b.id,preview_blob_id:p?.id??null,file_path:null};
}
function uploadDto(db,u){
 const asset=u.asset_id?row(db,'SELECT * FROM lesson_assets WHERE id=? AND lesson_id=?',[u.asset_id,u.lesson_id]):null;
 const status=['pending','writing'].includes(u.status)&&u.expires_ms<=Date.now()?'expired':u.status;
 return {upload_id:u.upload_id,status,size_bytes:u.size_bytes,expires_at:new Date(u.expires_ms).toISOString(),asset_id:u.asset_id??null,sha256:u.content_sha256??null,cleanup_pending:['failed','expired'].includes(status)&&u.retained_bytes>0,...(asset?{asset:lessonAssetDto(db,asset)}:{})};
}
function metadata(body){
 const b=body;if(!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).some(k=>!['filename','title','group','sort','format','size_bytes','request_id','confirm_rights','allow_cross_org_copy','sha256'].includes(k)))throw bad();
 if(b.confirm_rights!==true||typeof b.request_id!=='string'||!REQUEST.test(b.request_id)||/[^A-Za-z0-9_-]/.test(b.request_id))throw bad();
 if(b.allow_cross_org_copy!==undefined&&typeof b.allow_cross_org_copy!=='boolean')throw bad();
 if(b.sha256!==undefined&&(typeof b.sha256!=='string'||b.sha256.length!==64||!HASH.test(b.sha256)))throw bad();
 const filename=validateAssetFileName(b.filename,b.format),size_bytes=validateAssetSize(b.size_bytes,b.format),title=plainAssetText(b.title,120),asset_group=plainAssetText(b.group??'课件',60),sort=b.sort??0;
 if(!Number.isSafeInteger(sort)||sort<0||sort>10000)throw bad();
 const intent={filename,title,asset_group,sort,format:b.format,size_bytes,allow_cross_org_copy:b.allow_cross_org_copy===true?1:0,expected_sha256:b.sha256??null};
 return {...intent,request_digest:sha('course-asset-upload-v1\0'+b.request_id),intent_hash:sha(JSON.stringify(intent))};
}
export function initCourseUpload(db,req,lessonId,platform){
 const intent=metadata(req.body);
 return tx(db,()=>{
  const {lesson,course}=visibleResourceLesson(db,req.user,lessonId,platform);assertResourceManager(req.user,course,platform);
  const at=Date.now();expireReservations(db,at);
  const existing=row(db,'SELECT * FROM course_asset_uploads WHERE actor_id=? AND request_digest=?',[req.user.id,intent.request_digest]);
  if(existing){
   if(existing.intent_hash!==intent.intent_hash||existing.lesson_id!==lesson.id||existing.actor_org_id!==(req.user.org_id??null)||existing.owner_org_id!==scopeOrg(course))throw new HttpError(409,'该上传请求标识已用于不同课程或文件','asset_upload_conflict');
   return {fresh:false,data:uploadDto(db,existing)};
  }
  checkUploadQuota(db,scopeOrg(course),lesson.id,intent.size_bytes,at);
  const upload_id=crypto.randomBytes(16).toString('hex');
  insertRow(db,'course_asset_uploads',{upload_id,actor_id:req.user.id,actor_org_id:req.user.org_id??null,owner_org_id:scopeOrg(course),lesson_id:lesson.id,...intent,status:'pending',created_ms:at,expires_ms:at+EXPIRE,asset_id:null});
  return {fresh:true,data:uploadDto(db,row(db,'SELECT * FROM course_asset_uploads WHERE upload_id=?',[upload_id]))};
 });
}
function existingUpload(db,req,id,platform){
 if(typeof id!=='string'||!KEY.test(id))throw missing();
 const u=row(db,'SELECT * FROM course_asset_uploads WHERE upload_id=? AND actor_id=? AND actor_org_id IS ?',[id,req.user.id,req.user.org_id??null]);
 if(!u)throw missing();const {lesson,course}=visibleResourceLesson(db,req.user,u.lesson_id,platform);assertResourceManager(req.user,course,platform);
 if(scopeOrg(course)!==u.owner_org_id)throw missing();return {u,lesson,course};
}
export function courseUploadStatus(db,req,id,platform){
 const {u}=existingUpload(db,req,id,platform);return uploadDto(db,u);
}
function refreshActor(db,req){
 const a=row(db,'SELECT * FROM users WHERE id=?',[req.user.id]);
 if(!a||a.role!==req.user.role||a.org_id!==req.user.org_id||Number(a.token_version||0)!==req.auth?.tv||req.auth.exp<=Math.floor(Date.now()/1000)||identityError(db,a))throw new HttpError(401,'登录状态已失效','session_revoked');
 return a;
}
function exactLength(req){
 const header=req.headers['content-length'];
 if(typeof header!=='string'||!/^[1-9][0-9]{0,10}$/.test(header)||!Number.isSafeInteger(Number(header))||req.headers['transfer-encoding']||req.headers['content-encoding']&&req.headers['content-encoding']!=='identity'||req.headers['content-type']!=='application/octet-stream')throw bad();
 return Number(header);
}
async function receive(stream,size,fd,expires){
 if(!stream||typeof stream[Symbol.asyncIterator]!=='function')throw bad();
 const h=crypto.createHash('sha256');let at=0;
 const timer=setTimeout(()=>stream.destroy?.(stateError()),Math.max(1,expires-Date.now()));timer.unref?.();
 try{for await(const part of stream){const b=Buffer.isBuffer(part)?part:Buffer.from(part);at+=b.length;if(at>size||Date.now()>=expires)throw stateError();
  if(fd!==null){let o=0;while(o<b.length){const n=fs.writeSync(fd,b,o,b.length-o);if(!n)throw integrity();o+=n;}}h.update(b);}
  if(at!==size)throw bad();return h.digest('hex');
 }finally{clearTimeout(timer);}
}
export async function storeCourseUpload(db,cloudDir,req,id,platform){
 const bytes=exactLength(req);
 const claimed=tx(db,()=>{
  expireReservations(db,Date.now());
  const {u}=existingUpload(db,req,id,platform);
  if(bytes!==u.size_bytes)throw bad();
  if(u.status==='completed')return {u,replay:true};
  if(u.status!=='pending'||u.expires_ms<=Date.now())throw stateError();
  checkUploadQuota(db,u.owner_org_id,u.lesson_id,u.size_bytes,Date.now(),u.upload_id);
  const r=run(db,"UPDATE course_asset_uploads SET status='writing',retained_bytes=size_bytes WHERE upload_id=? AND status='pending'",[id]);if(Number(r.changes)!==1)throw stateError();
  return {u:{...u,status:'writing'},replay:false};
 });
 const u=claimed.u;
 if(claimed.replay){const observed=await receive(req.body,bytes,null,Date.now()+EXPIRE);if(observed!==u.content_sha256)throw digestError();const actor=refreshActor(db,req);return courseUploadStatus(db,{...req,user:actor},id,platform);}
 let dir,fd,committed=false;
 try{
  dir=objectDirectory(cloudDir,id,true);
  const part=path.join(dir,'original.part'),final=path.join(dir,'original');
  fd=fs.openSync(part,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_RDWR|(fs.constants.O_NOFOLLOW??0),0o600);
  const digest=await receive(req.body,bytes,fd,u.expires_ms);
  if(u.expected_sha256!==null&&digest!==u.expected_sha256)throw digestError();
  fs.fsyncSync(fd);const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.size!==bytes||stat.nlink!==1)throw integrity();
  const mime=validateCourseAsset(fd,u.format,bytes);fs.closeSync(fd);fd=undefined;
  const result=tx(db,()=>{
   const actor=refreshActor(db,req);
   const {u:live,lesson,course}=existingUpload(db,{...req,user:actor},id,platform);
   if(live.status!=='writing'||live.expires_ms<=Date.now())throw stateError();
   checkUploadQuota(db,live.owner_org_id,lesson.id,bytes,Date.now(),id);
   // The exclusive directory belongs to this claim. Never replace an existing file.
   try{fs.lstatSync(final);throw integrity();}catch(e){if(e.code!=='ENOENT')throw e;}
   fs.renameSync(part,final);forceDir(dir);forceDir(path.dirname(dir));
   const blob=insertRow(db,'course_asset_blobs',{storage_key:id,owner_org_id:live.owner_org_id,filename:live.filename,format:live.format,mime,size_bytes:bytes,sha256:digest,allow_cross_org_copy:live.allow_cross_org_copy,state:'ready',created_by:actor.id,created_at:now()});
   const asset=insertRow(db,'lesson_assets',{lesson_id:lesson.id,group:live.asset_group,title:live.title,kind:live.format,file_path:null,url:null,content:null,sort:live.sort,blob_id:blob,preview_blob_id:null});
   run(db,"UPDATE course_asset_uploads SET status='completed',asset_id=?,content_sha256=?,retained_bytes=0 WHERE upload_id=? AND status='writing'",[asset,digest,id]);editCourse(db,course.id);
   auditAction(db,req,{action:'course.asset.upload',target_type:'lesson_asset',target_id:asset,org_id:scopeOrg(course),detail:{format:live.format,size_bytes:bytes,sha256:digest,allow_cross_org_copy:live.allow_cross_org_copy===1}});
   return uploadDto(db,row(db,'SELECT * FROM course_asset_uploads WHERE upload_id=?',[id]));
  });committed=true;return result;
 }catch(e){
  if(fd!==undefined)try{fs.closeSync(fd);}catch{}
  if(!committed){
   // If commit outcome cannot be proven, retain the original bytes rather
   // than unlinking an already committed resource. Quota remains charged.
   try{const saved=row(db,'SELECT id FROM course_asset_blobs WHERE storage_key=?',[id]);if(!saved){const clean=dir&&cleanupUploadDir(dir);run(db,"UPDATE course_asset_uploads SET status=CASE WHEN expires_ms<=? OR status='expired' THEN 'expired' ELSE 'failed' END,retained_bytes=CASE WHEN ? THEN 0 ELSE retained_bytes END WHERE upload_id=? AND status IN ('writing','expired')",[Date.now(),clean?1:0,id]);}}catch{/* Require operator verification if DB is unavailable. */}
  }
  if(e instanceof HttpError)throw e;throw integrity();
 }
}
export function bindCoursePreview(db,cloudDir,req,id,platform){
 const body=req.body;if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['preview_asset_id','confirmed_corresponding'].includes(k))||body.confirmed_corresponding!==true||!Object.hasOwn(body,'preview_asset_id'))throw new HttpError(400,'请明确确认配套预览文件','asset_preview_invalid');
 const out=tx(db,()=>{
  const {asset,course}=visibleResourceAsset(db,req.user,id,platform);assertResourceManager(req.user,course,platform);
  const b=blobProof(db,asset.blob_id);if(b.format!=='pptx')throw new HttpError(400,'仅PPTX支持关联配套预览','asset_preview_invalid');
  let next=null;
  if(body.preview_asset_id!==null){
   if(!validId(body.preview_asset_id))throw new HttpError(400,'配套预览文件无效','asset_preview_invalid');
   const candidate=row(db,'SELECT * FROM lesson_assets WHERE id=? AND lesson_id=?',[body.preview_asset_id,asset.lesson_id]);
   if(!candidate||!candidate.blob_id)throw new HttpError(400,'配套预览必须是同课时实际上传的PDF或图片','asset_preview_invalid');
   const preview=blobProof(db,candidate.blob_id);if(!['pdf','png','jpeg'].includes(preview.format))throw new HttpError(400,'配套预览必须是PDF或图片','asset_preview_invalid');
   next=preview.id;
   if(next!==asset.preview_blob_id){
    const previous=asset.preview_blob_id?blobProof(db,asset.preview_blob_id).size_bytes:0;
    assertLogicalCapacity(db,scopeOrg(course),Math.max(0,preview.size_bytes-previous));
   }
  }
  run(db,'UPDATE lesson_assets SET preview_blob_id=? WHERE id=?',[next,asset.id]);editCourse(db,course.id);
  const retired=retireAssetRefs(db,[asset.preview_blob_id]);auditAction(db,req,{action:'course.asset.preview_bind',target_type:'lesson_asset',target_id:asset.id,org_id:scopeOrg(course),detail:{preview_attached:next!==null}});
  return {data:lessonAssetDto(db,row(db,'SELECT * FROM lesson_assets WHERE id=?',[asset.id])),retired};
 });purgeRetiredAssets(db,cloudDir,out.retired);return out.data;
}
export function selectResourceBlob(db,a,preview){
 if(!a.blob_id)throw missing();const b=blobProof(db,a.blob_id);
 if(!preview)return b;
 const p=previewBlob(db,a,b);if(!p)throw new HttpError(409,'该课件没有可用的实际预览，请下载原件','asset_preview_unavailable');return p.blob;
}
export function sendResourceFile(reply,cloudDir,b,preview){
 let fd;
 try{const dir=objectDirectory(cloudDir,b.storage_key),f=regularFd(dir,'original',fs.constants.O_RDONLY);fd=f;
  if(hashReadFd(fd,b.size_bytes)!==b.sha256)throw integrity();
  const extension=COURSE_ASSET_FORMATS[b.format].extensions[0],name=encodeURIComponent(b.filename).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
  reply.header('Content-Type',b.mime).header('Content-Length',String(b.size_bytes)).header('X-Content-SHA256',b.sha256).header('Content-Disposition',`${preview?'inline':'attachment'}; filename="course-resource.${extension}"; filename*=UTF-8''${name}`)
   .header('Cache-Control','no-store, max-age=0').header('X-Content-Type-Options','nosniff').header('Referrer-Policy','no-referrer')
   .header('Content-Security-Policy',"sandbox; default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'");
  const stream=fs.createReadStream(null,{fd,autoClose:true,start:0,end:b.size_bytes-1});fd=undefined;return reply.send(stream);
 }catch(e){if(fd!==undefined)try{fs.closeSync(fd);}catch{};if(e instanceof HttpError)throw e;throw integrity();}
}
