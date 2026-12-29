import {guard} from '../auth.js';
import {tx} from '../db.js';
import {hasPermission} from '../permissions.js';
import {assertPrivacyActor,privacyCandidates,listPrivacy,getPrivacy,createPrivacy,withdrawPrivacy,processPrivacy,checkedExportRequest} from '../student-privacy.js';
import {ownPrivacyExport,privacyExportCsv} from '../privacy-export.js';
import {HttpError} from '../crud.js';
const ROOT='/api/org/privacy-requests';
const secure=async(req,reply)=>{
 reply.header('Cache-Control','no-store, max-age=0').header('X-Content-Type-Options','nosniff');
 if(process.env.NODE_ENV==='production'&&req.protocol!=='https')return reply.code(403).send({error:{code:'privacy_https_required',message:'隐私处理必须使用 HTTPS 安全连接'}});
};
export function registerPrivacyRoutes(app,db,cloudDir){
 const own=guard(db,['student'],'privacy.read_own'),ask=guard(db,['student'],'privacy.request'),review=guard(db,['org_admin'],'privacy.review'),read=guard(db,['org_admin','student']);
 const opts=preHandler=>({onRequest:secure,preHandler,bodyLimit:8192,logLevel:'silent'});
 const readActor=req=>{if(!hasPermission(req.user,req.user.role==='student'?'privacy.read_own':'privacy.review'))throw new HttpError(403,'无权访问隐私请求','forbidden');return assertPrivacyActor(db,req,req.user.role);};
 app.get('/api/org/privacy-candidates',opts(own),req=>{readActor(req);return privacyCandidates(db,req);});
 app.get(ROOT,opts(read),req=>{readActor(req);return listPrivacy(db,req);});
 app.get(ROOT+'/:id',opts(read),req=>{readActor(req);return {data:getPrivacy(db,req,req.params.id)};});
 app.post(ROOT,opts(ask),(req,reply)=>{const out=createPrivacy(db,req,req.body);return reply.code(out.replay?200:201).send({data:out.data});});
 app.post(ROOT+'/:id/withdraw',opts(ask),req=>({data:withdrawPrivacy(db,req,req.params.id,req.body)}));
 app.post(ROOT+'/:id/process',opts(review),req=>({data:processPrivacy(db,cloudDir,req,req.params.id,req.body)}));
 app.get(ROOT+'/:id/export',opts(own),(req,reply)=>{
  const q=req.query,format=q?.format;
  if(!q||Object.keys(q).length!==1||!['json','csv'].includes(format))throw new HttpError(400,'仅支持本人的 JSON/CSV 导出','invalid_privacy_request');
  const result=tx(db,()=>{const u=assertPrivacyActor(db,req,'student');checkedExportRequest(db,req,req.params.id);return ownPrivacyExport(db,u);});
  const bytes=format==='json'?Buffer.from(JSON.stringify(result,null,2)):privacyExportCsv(result);
  if(bytes.length>8*1024*1024)throw new HttpError(409,'导出记录超出安全范围，请联系机构管理员','privacy_export_limit');
  return reply.header('Content-Disposition','attachment; filename="student-privacy.'+format+'"').type(format==='json'?'application/json; charset=utf-8':'text/csv; charset=utf-8').send(bytes);
 });
}
