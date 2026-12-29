import {guard} from '../auth.js';
import {createGuardianNoticeManager,guardianWechatStatus} from '../guardian-notices.js';
import {guardianSecureRequest} from './guardians.js';
export async function registerGuardianNoticeRoutes(app,{db}){
 const m=createGuardianNoticeManager(db),org='/api/org/guardian-notices',family='/api/guardian/notices';
 const opts={onRequest:guardianSecureRequest,logLevel:'silent'},write={...opts,bodyLimit:4096};
 const orgRead=guard(db,['org_admin'],['notify.manage','guardian.read']),orgWrite=guard(db,['org_admin'],['notify.manage','guardian.manage']);
 const wrap=method=>(req,reply)=>{try{return m[method](req,reply);}catch(e){if(e.statusCode===429&&Number.isSafeInteger(e.retryAfter))reply.header('Retry-After',String(e.retryAfter));throw e;}};
 app.get(org+'/settings',{...opts,preHandler:orgRead},wrap('orgSettings'));
 app.put(org+'/settings',{...write,preHandler:orgWrite},wrap('setOrgSettings'));
 app.get(org+'/recipients',{...opts,preHandler:orgRead},wrap('recipients'));
 app.get(org,{...opts,preHandler:orgRead},wrap('orgHistory'));
 app.post(org,{...write,preHandler:orgWrite},wrap('send'));
 app.get(family+'/preferences',opts,wrap('preferences'));
 app.put(family+'/preferences',write,wrap('setPreferences'));
 app.get(family,opts,wrap('notices'));
 app.post(family+'/:id/read',write,wrap('read'));
 app.get('/api/guardian/wechat/status',opts,wrap('wechatStatus'));
 app.get('/api/admin/wechat-notify/status',{...opts,preHandler:guard(db,['platform_admin'],'guardian.read')},async()=>({data:guardianWechatStatus()}));
}
