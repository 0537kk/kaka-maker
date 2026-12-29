import {guard} from '../auth.js';
import {institutionReport,reportOptions,reportAttachment} from '../institution-reports.js';
const ROOT='/api/org/reports/institution';
const secure=async(req,reply)=>{
 reply.header('Cache-Control','no-store, max-age=0').header('X-Content-Type-Options','nosniff');
 if(process.env.NODE_ENV==='production'&&req.protocol!=='https')return reply.code(403).send({error:{code:'report_https_required',message:'机构报表须使用 HTTPS 安全连接'}});
};
export function registerInstitutionReports(app,db){
 const opts={onRequest:secure,preHandler:guard(db,['org_admin'],['report.read','billing.read']),logLevel:'silent'};
 app.get(ROOT,opts,req=>({data:institutionReport(db,req)}));
 app.get(ROOT+'/options',opts,req=>({data:reportOptions(db,req)}));
 app.get(ROOT+'/export',opts,(req,reply)=>{
  const {data,format}=institutionReport(db,req,{exporting:true}),bytes=reportAttachment(format,data);
  return reply.header('Content-Disposition','attachment; filename="institution-'+data.dataset+'.'+format+'"').type(format==='csv'?'text/csv; charset=utf-8':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(bytes);
 });
}
