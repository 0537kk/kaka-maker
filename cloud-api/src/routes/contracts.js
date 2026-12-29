import {guard} from '../auth.js';
import {createContractManager} from '../contracts.js';
import {MAX_EVIDENCE_BASE64} from '../invoice-evidence.js';
const VERSION_LIMIT=256*1024;
export async function registerContractRoutes(app,{db}){
 const m=createContractManager(db);
 const secure=reply=>reply.header('Cache-Control','private, no-store, max-age=0');
 for(const [scope,role] of [['org','org_admin'],['admin','platform_admin']]){
  const admin=scope==='admin',base='/api/'+scope+'/contracts',read=guard(db,[role],'contract.read'),write=guard(db,[role],admin?'contract.manage':'contract.review');
  app.get(base,{preHandler:read,logLevel:'silent'},async(req,reply)=>{secure(reply);return m.list(req,admin);});
  app.get(base+'/:id',{preHandler:read,logLevel:'silent'},async(req,reply)=>{secure(reply);return {data:m.get(req,req.params.id,admin)};});
  app.get(base+'/:id/versions/:versionId',{preHandler:read,logLevel:'silent'},async(req,reply)=>{secure(reply);return {data:m.getVersion(req,req.params.id,req.params.versionId,admin)};});
  app.get(base+'/:id/evidence',{preHandler:read,logLevel:'silent'},async(req,reply)=>{secure(reply);return m.evidence(req,req.params.id,admin,reply);});
  if(admin){
   app.post(base,{preHandler:write,bodyLimit:VERSION_LIMIT,logLevel:'silent'},async(req,reply)=>{secure(reply);const r=m.create(req,req.body);return reply.code(r.fresh?201:200).send({data:r.data});});
   for(const [suffix,method,bodyLimit] of [['versions','version',VERSION_LIMIT],['share-review','share',4096],['offline-record','offline',MAX_EVIDENCE_BASE64+8192],['archive','archive',4096]]){
    app.post(base+'/:id/'+suffix,{preHandler:write,bodyLimit,logLevel:'silent'},async(req,reply)=>{secure(reply);return {data:m[method](req,req.params.id,req.body)};});
   }
  }else app.post(base+'/:id/review',{preHandler:write,bodyLimit:4096,logLevel:'silent'},async(req,reply)=>{secure(reply);return {data:m.review(req,req.params.id,req.body)};});
 }
}
