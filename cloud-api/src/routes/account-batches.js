import {guard} from '../auth.js';
import {HttpError} from '../crud.js';
import {rows} from '../db.js';
import {ACCOUNT_SHEET_HEADERS,EXPORT_HEADERS,writeAccountSheet} from '../account-sheet.js';
import {parseBatchRequest,checkOrg,previewBatch,commitBatch} from '../account-batch.js';
const bad=()=>new HttpError(400,'批量操作参数无效','invalid_batch_request');
const allowOperation=(platform,op)=>{if(platform&&op==='assign_class')throw new HttpError(403,'平台账号无机构班级管理权限','forbidden');};
const noStore=async(req,reply)=>{
 reply.header('Cache-Control','no-store, max-age=0');
 if(process.env.NODE_ENV==='production'&&req.protocol!=='https')return reply.code(403).send({error:{code:'auth_https_required',message:'账号批量操作需要 HTTPS'}});
};
function format(value){if(!['csv','xlsx'].includes(value))throw bad();return value;}
function queryKeys(q,allowed){if(!q||Object.keys(q).some(k=>!allowed.includes(k)))throw bad();}
function attachment(reply,name,fmt,b){
 if(b.length>16*1024*1024)throw new HttpError(409,'导出文件过大，请缩小数据范围','account_export_limit');
 return reply.header('Content-Disposition','attachment; filename="'+name+'.'+fmt+'"').header('X-Content-Type-Options','nosniff').type(fmt==='csv'?'text/csv; charset=utf-8':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(b);
}
export function registerAccountBatchRoutes(app,db){
 for(const [scope,platform] of [['org',false],['admin',true]]){
  const base='/api/'+scope+'/account-batches',opts={onRequest:noStore,preHandler:guard(db,[platform?'platform_admin':'org_admin'],'account.manage'),logLevel:'silent',bodyLimit:1500000};
  app.post(base+'/preview',opts,async req=>{allowOperation(platform,req.body?.operation);return {data:previewBatch(db,req,await parseBatchRequest(req.body),platform)};});
  app.post(base+'/commit',opts,async(req,reply)=>{
   allowOperation(platform,req.body?.operation);
   const result=commitBatch(db,req,await parseBatchRequest(req.body,{commit:true}),platform);
   return reply.code(result.replay?200:201).send({data:result.data});
  });
  app.get(base+'/template',opts,(req,reply)=>{
   queryKeys(req.query,['operation','format']);allowOperation(platform,req.query.operation);const fmt=format(req.query.format),head=Object.hasOwn(ACCOUNT_SHEET_HEADERS,req.query.operation)?ACCOUNT_SHEET_HEADERS[req.query.operation]:null;
   if(!head)throw bad();return attachment(reply,'account-template',fmt,writeAccountSheet(fmt,head));
  });
  app.get(base+'/export',opts,(req,reply)=>{
   queryKeys(req.query,['org_id','status','format']);const fmt=format(req.query.format),org=checkOrg(db,req,req.query.org_id,platform,{forQuery:true}),status=req.query.status??'all';
   if(!['all','active','disabled','deleted'].includes(status))throw bad();
   const list=rows(db,"SELECT id,phone,name,role,status,account_expires_at FROM users WHERE org_id=? AND role IN ('teacher','student')"+(status==='all'?'':' AND status=?')+' ORDER BY id LIMIT 10001',[org.id,...(status==='all'?[]:[status])]);
   if(list.length>10000)throw new HttpError(409,'导出账号超过10000条，请按状态缩小范围','account_export_limit');
   return attachment(reply,'accounts',fmt,writeAccountSheet(fmt,EXPORT_HEADERS,list.map(r=>[r.id,r.phone,r.name,r.role,r.status,r.account_expires_at])));
  });
 }
}
