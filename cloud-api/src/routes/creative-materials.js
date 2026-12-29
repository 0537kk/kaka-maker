import {guard} from '../auth.js';import {rows} from '../db.js';import {MAX_MATERIAL_BYTES} from '../creative-material-validation.js';
import {listMaterials,materialDetail,changeMaterial,beginMaterialUpload,materialUploadStatus,finishMaterialUpload,materialBinary} from '../creative-materials.js';
import {enforceOrgRate} from '../org-rate-limits.js';
const secure=async(req,reply)=>{if(process.env.NODE_ENV==='production'&&req.protocol!=='https')return reply.code(403).send({error:{code:'secure_transport_required',message:'私有创意素材需使用HTTPS'}});};
export default async function registerCreativeMaterialRoutes(app,{db,cloudDir}){
 app.addContentTypeParser('application/octet-stream',(_req,payload,done)=>done(null,payload));
 for(const platform of [true,false]){
  const root='/api/'+(platform?'admin':'org')+'/creative-materials',readRole=platform?['platform_admin']:['org_admin','teacher','student'];
  const reader=guard(db,readRole,'creative_material.read'),writer=guard(db,platform?['platform_admin']:['org_admin'],'creative_material.manage');
  const opts=gate=>({onRequest:[secure,gate],logLevel:'silent'}),read=opts(reader),write={...opts(writer),bodyLimit:8192};
  app.get(root,read,async(req,reply)=>{reply.header('Cache-Control','no-store');return listMaterials(db,req,platform);});
  app.get(root+'/categories',read,async(_req,reply)=>{reply.header('Cache-Control','no-store');return {data:rows(db,'SELECT id,name,sort FROM material_categories ORDER BY sort,id')};});
  app.post(root+'/uploads',write,async(req,reply)=>{const r=beginMaterialUpload(db,req,platform);return reply.header('Cache-Control','no-store').code(r.fresh?201:200).send({data:r.data});});
  app.get(root+'/uploads/:id',opts(writer),async(req,reply)=>{reply.header('Cache-Control','no-store');return {data:materialUploadStatus(db,req,req.params.id,platform)};});
  app.put(root+'/uploads/:id/content',{...opts(writer),bodyLimit:MAX_MATERIAL_BYTES},async(req,reply)=>{reply.header('Cache-Control','no-store');return {data:await finishMaterialUpload(db,cloudDir,req,req.params.id,platform)};});
  app.get(root+'/:id',read,async(req,reply)=>{reply.header('Cache-Control','no-store');return {data:materialDetail(db,req,req.params.id,platform)};});
  app.put(root+'/:id',write,async(req,reply)=>{reply.header('Cache-Control','no-store');return {data:changeMaterial(db,req,req.params.id,platform)};});
  app.delete(root+'/:id',write,async(req,reply)=>{reply.header('Cache-Control','no-store');return {data:changeMaterial(db,req,req.params.id,platform,true)};});
  for(const operation of platform?['preview','download']:['preview','download','import']){
   const access=operation==='import'?opts(guard(db,readRole,['creative_material.read','creative_material.import','work.manage'])):read;
   app.get(root+'/:id/'+operation,access,async(req,reply)=>{if(!platform)enforceOrgRate(db,req,'course_access');return materialBinary(db,cloudDir,req,reply,req.params.id,platform,operation);});
  }
 }
}
