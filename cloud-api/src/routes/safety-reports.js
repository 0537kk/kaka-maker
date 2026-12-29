import {guard} from '../auth.js';
import {createSafetyReportManager} from '../safety-reports.js';

// Private student reports require HTTPS in production. Only the framework's
// trusted protocol (direct TLS or correctly isolated trusted ingress) counts.
export async function safetyReportSecureRequest(req,reply){
 reply.header('Cache-Control','private, no-store, max-age=0').header('Pragma','no-cache').header('Referrer-Policy','no-referrer');
 if(process.env.NODE_ENV==='production'&&req.protocol!=='https')return reply.code(403).send({error:{code:'safety_report_https_required',message:'安全报告仅支持安全 HTTPS 连接'}});
}
export async function registerSafetyReportRoutes(app,{db}){
 const m=createSafetyReportManager(db),base='/api/org/safety-reports';
 const opts={onRequest:safetyReportSecureRequest,logLevel:'silent'},writes={...opts,bodyLimit:8192};
 const read=guard(db,['student','teacher','org_admin']);
 app.post(base,{...writes,preHandler:guard(db,['student'],'safety_report.create')},async(req,reply)=>{const r=m.submit(req,req.body);return reply.code(r.fresh?201:200).send({data:r.data});});
 app.get(base,{...opts,preHandler:read},async req=>m.list(req));
 app.get(base+'/:id',{...opts,preHandler:read},async(req)=>({data:m.get(req,req.params.id)}));
 app.post(base+'/:id/actions',{...writes,preHandler:guard(db,['teacher','org_admin'])},async(req)=>({data:m.act(req,req.params.id,req.body)}));
 app.get('/api/admin/safety-reports/summary',{...opts,preHandler:guard(db,['platform_admin'],'safety_report.aggregate')},async(req)=>({data:m.summary(req)}));
}
