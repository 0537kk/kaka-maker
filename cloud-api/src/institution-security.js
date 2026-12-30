// Shared safeguards for institution-authorized student protection workflows.
// TLS is decided by Fastify's explicitly configured trusted-proxy policy, not
// by a header supplied directly by a client. Run before parsing request bodies.
import {row} from './db.js';
import {HttpError} from './crud.js';
import {identityError} from './permissions.js';

export async function secureInstitutionRequest(req,reply){
 reply.header('Cache-Control','private, no-store, max-age=0').header('Pragma','no-cache').header('Referrer-Policy','no-referrer');
 if(process.env.NODE_ENV==='production'&&req.protocol!=='https'){
  return reply.code(403).send({error:{code:'institution_https_required',message:'机构学生保护与授权管理仅支持安全 HTTPS 连接'}});
 }
}

// Recheck the current administrator within the transaction. Never authorize
// from a parent credential, caller-supplied tenant, stale session or role.
export function verifyInstitutionAdmin(db,req){
 const u=req.user,a=u&&row(db,'SELECT id,role,org_id,status,token_version,must_change_password FROM users WHERE id=?',[u.id]);
 if(!a||a.role!=='org_admin'||u.role!=='org_admin'||a.org_id!==u.org_id||
    Number(a.token_version||0)!==Number(u.token_version||0)||a.must_change_password!==0||req.auth?.scope||
    (req.auth&&(Number(a.token_version||0)!==req.auth.tv||!Number.isSafeInteger(req.auth.exp)||req.auth.exp<=Math.floor(Date.now()/1000)))||identityError(db,a)){
  throw new HttpError(403,'无权访问机构学生授权','forbidden');
 }
 return a;
}

export function studentDisplayLabel(student){
 return String(student?.name||'学生').replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu,'').trim().slice(0,120)||'学生';
}
