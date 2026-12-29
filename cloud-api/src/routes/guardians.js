import {guard} from '../auth.js';
import {createGuardianManager,guardianPublicStatus,guardianOrgStatus} from '../guardian-accounts.js';
// Credentials and children's reports must not traverse cleartext transport in
// production. Trust only Fastify's protocol decision (proxy headers count
// solely under explicitly configured trustProxy on a private proxy ingress).
// onRequest executes before body parsing and authentication.
export async function guardianSecureRequest(req,reply,{publicStatus=false}={}){
 reply.header('Cache-Control','private, no-store, max-age=0').header('Pragma','no-cache').header('Referrer-Policy','no-referrer');
 if(process.env.NODE_ENV==='production'&&req.protocol!=='https'){
  if(publicStatus)return reply.code(200).send({data:{mode:'disabled',available:false}});
  return reply.code(403).send({error:{code:'guardian_https_required',message:'家长授权及学习报告仅支持安全 HTTPS 连接'}});
 }
}
export async function registerGuardianRoutes(app,{db}){
 const m=createGuardianManager(db),g='/api/guardian',l='/api/org/guardian-links';
 const opts={onRequest:guardianSecureRequest,logLevel:'silent'};
 const writes={...opts,bodyLimit:4096};
 const call=(method)=>(req,reply)=>{
  try{return m[method](req,reply);}catch(e){if(e.statusCode===429&&Number.isSafeInteger(e.retryAfter))reply.header('Retry-After',String(e.retryAfter));throw e;}
 };
 const read=guard(db,['org_admin'],'guardian.read'),manage=guard(db,['org_admin'],'guardian.manage');
 app.get(g+'/status',{...opts,onRequest:(req,reply)=>guardianSecureRequest(req,reply,{publicStatus:true})},async()=>({data:guardianPublicStatus()}));
 app.get('/api/org/guardian/status',{...opts,preHandler:read},async()=>({data:guardianOrgStatus()}));
 app.get(l,{...opts,preHandler:read},call('list'));
 app.post(l,{...writes,preHandler:manage},call('invite'));
 app.post(l+'/:id/revoke',{...writes,preHandler:manage},call('revoke'));
 app.get('/api/admin/guardian-links/summary',{...opts,preHandler:guard(db,['platform_admin'],'guardian.read')},call('platformSummary'));
 app.post(g+'/claim',writes,call('claim'));
 app.post(g+'/login',writes,call('login'));
 app.get(g+'/me',opts,call('me'));
 app.get(g+'/summary',opts,call('summary'));
 app.post(g+'/logout',writes,call('logout'));
}
