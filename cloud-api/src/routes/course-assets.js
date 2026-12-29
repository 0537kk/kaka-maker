import {guard} from '../auth.js';
import {HttpError} from '../crud.js';
import {row} from '../db.js';
import {enforceOrgRate} from '../org-rate-limits.js';
import {MAX_COURSE_ASSET_BYTES} from '../course-asset-validation.js';
import {initCourseUpload,courseUploadStatus,storeCourseUpload,visibleResourceAsset,bindCoursePreview,selectResourceBlob,sendResourceFile} from '../course-asset-storage.js';
const secure=async(req,reply)=>{if(process.env.NODE_ENV==='production'&&req.protocol!=='https')return reply.code(403).send({error:{code:'secure_transport_required',message:'私有课程文件需使用HTTPS'}});};
const noResource=()=>new HttpError(404,'该课堂的附件不存在','not_found');
const int=x=>typeof x==='string'&&/^[1-9][0-9]{0,15}$/.test(x)&&Number.isSafeInteger(Number(x))?Number(x):null;
export default async function registerCourseAssetRoutes(app,{db,cloudDir}){
 // Encapsulated raw stream parser, never general-purpose multipart/JSON.
 app.addContentTypeParser('application/octet-stream',(_req,payload,done)=>done(null,payload));
 for(const platform of [true,false]){
  const base=platform?'/api/admin':'/api/org';
  const writer=guard(db,platform?['platform_admin']:['org_admin'],'course.manage');
  const reader=guard(db,platform?['platform_admin']:['org_admin','teacher','student'],'course.read');
  const write={onRequest:[secure,writer],bodyLimit:8192,logLevel:'silent'},read={onRequest:[secure,reader],logLevel:'silent'};
  app.post(base+'/lessons/:id/assets/uploads',write,async(req,reply)=>{const out=initCourseUpload(db,req,req.params.id,platform);return reply.header('Cache-Control','no-store').code(out.fresh?201:200).send({data:out.data});});
  app.get(base+'/asset-uploads/:id',readWith(writer),async(req,reply)=>{reply.header('Cache-Control','no-store');return {data:courseUploadStatus(db,req,req.params.id,platform)};});
  app.put(base+'/asset-uploads/:id/content',{onRequest:[secure,writer],bodyLimit:MAX_COURSE_ASSET_BYTES,logLevel:'silent'},async(req,reply)=>{reply.header('Cache-Control','no-store');return {data:await storeCourseUpload(db,cloudDir,req,req.params.id,platform)};});
  app.put(base+'/assets/:id/preview',write,async(req,reply)=>{reply.header('Cache-Control','no-store');return {data:bindCoursePreview(db,cloudDir,req,req.params.id,platform)};});
  for(const suffix of ['download','preview'])app.get(base+'/assets/:id/'+suffix,read,async(req,reply)=>{
    const {asset}=visibleResourceAsset(db,req.user,req.params.id,platform);
    if(!platform)enforceOrgRate(db,req,'course_access');
    return sendResourceFile(reply,cloudDir,selectResourceBlob(db,asset,suffix==='preview'),suffix==='preview');
  });
 }
 // Per-meeting resource path, never general course authorization for handoff
 // sessions. The identity guard has independently rechecked live scope.
 const meetingRead=guard(db,['org_admin','teacher','student'],'meeting.read');
 for(const suffix of ['download','preview'])app.get('/api/org/meetings/:meetingId/assets/:id/'+suffix,{onRequest:[secure,meetingRead],logLevel:'silent'},async(req,reply)=>{
  const mid=int(req.params.meetingId),assetId=int(req.params.id);if(!mid||!assetId)throw noResource();
  const m=row(db,`SELECT m.*,c.teacher_id,c.status class_status FROM meetings m JOIN classes c ON c.id=m.class_id AND c.org_id=m.org_id WHERE m.id=? AND m.org_id=? AND m.state='live' AND c.status='active'`,[mid,req.user.org_id]);
  if(!m||req.auth.scope==='meeting'&&req.auth.meeting_id!==m.id||req.user.role==='teacher'&&m.teacher_id!==req.user.id)throw noResource();
  if(req.user.role==='student'&&(!row(db,'SELECT 1 ok FROM meeting_members WHERE meeting_id=? AND user_id=?',[m.id,req.user.id])||!row(db,'SELECT 1 ok FROM class_members WHERE class_id=? AND user_id=?',[m.class_id,req.user.id])))throw noResource();
  const {asset,lesson}=visibleResourceAsset(db,req.user,assetId,false);
  if(lesson.id!==m.lesson_id)throw noResource();
  enforceOrgRate(db,req,'course_access');
  return sendResourceFile(reply,cloudDir,selectResourceBlob(db,asset,suffix==='preview'),suffix==='preview');
 });
}
function readWith(writer){return {onRequest:[secure,writer],logLevel:'silent'};}
