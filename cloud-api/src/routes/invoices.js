import {guard} from '../auth.js';
import {createInvoiceManager,listInvoices} from '../invoice-orders.js';
import {MAX_EVIDENCE_BASE64} from '../invoice-evidence.js';
const EVIDENCE_LIMIT=MAX_EVIDENCE_BASE64+8192;
export async function registerInvoiceRoutes(app,{db}){
 const manager=createInvoiceManager(db);
 const secure=reply=>reply.header('Cache-Control','private, no-store, max-age=0');
 for(const [scope,role] of [['org','org_admin'],['admin','platform_admin']]){
  const admin=scope==='admin',base='/api/'+scope+'/invoices',read=guard(db,[role],'invoice.read'),write=guard(db,[role],admin?'invoice.manage':'invoice.request');
  app.get(base,{preHandler:read,logLevel:'silent'},async(req,reply)=>{secure(reply);return listInvoices(db,req,admin);});
  app.get(base+'/:id',{preHandler:read,logLevel:'silent'},async(req,reply)=>{secure(reply);return {data:manager.get(req,req.params.id,admin)};});
  app.get(base+'/:id/evidence/:kind',{preHandler:read,logLevel:'silent'},async(req,reply)=>{secure(reply);return manager.evidence(req,req.params.id,req.params.kind,admin,reply);});
  if(!admin){
   app.post('/api/org/recharge-orders/:id/invoice-request',{preHandler:write,bodyLimit:8192,logLevel:'silent'},async(req,reply)=>{
    secure(reply);const r=manager.request(req,req.params.id,req.body);return reply.code(r.fresh?201:200).send({data:r.data});
   });
   app.post(base+'/:id/withdraw',{preHandler:write,bodyLimit:4096,logLevel:'silent'},async(req,reply)=>{secure(reply);return {data:manager.withdraw(req,req.params.id,req.body)};});
  }else{
   app.post(base+'/:id/review',{preHandler:write,bodyLimit:4096,logLevel:'silent'},async(req,reply)=>{secure(reply);return {data:manager.review(req,req.params.id,req.body)};});
   app.post(base+'/:id/cancel',{preHandler:write,bodyLimit:4096,logLevel:'silent'},async(req,reply)=>{secure(reply);return {data:manager.cancel(req,req.params.id,req.body)};});
   app.post(base+'/:id/issue-record',{preHandler:write,bodyLimit:EVIDENCE_LIMIT,logLevel:'silent'},async(req,reply)=>{secure(reply);return {data:manager.issue(req,req.params.id,req.body)};});
   app.post(base+'/:id/correction-record',{preHandler:write,bodyLimit:EVIDENCE_LIMIT,logLevel:'silent'},async(req,reply)=>{secure(reply);return {data:manager.correct(req,req.params.id,req.body)};});
  }
 }
}
