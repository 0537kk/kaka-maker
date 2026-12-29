import {can} from '../permissions.js';
import {guardianSecureTransport} from './guardian-policy.js';

const checks=Object.freeze({
 database:['ok','unavailable'],schema:['ok','mismatch','unavailable'],
 cloud_storage:['ok','unavailable'],admin_web:['ok','unavailable'],
});
const requestKeys=['total','success','redirect','client_error','server_error','other'];
const count=n=>Number.isSafeInteger(n)&&n>=0;
const utcIso=value=>{
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value))return false;
 const stamp=Date.parse(value);return Number.isFinite(stamp)&&new Date(stamp).toISOString()===value;
};
export function operationsAccess(user){
 return Boolean(user?.role==='platform_admin'&&user.org_id==null&&Number.isSafeInteger(user.id)&&user.id>0&&can(user,'operations.read'));
}
export function isOperationsPath(pathname){
 try{return decodeURIComponent(pathname).replace(/\/+$/,'').toLowerCase()==='/admin/operations';}catch{return false;}
}

// Only retain the documented, de-identified snapshot. Uncertain or
// inconsistent counters and checks must not be presented as healthy.
export function parseOperationsStatus(reply){
 const d=reply?.data;
 if(!d||typeof d.ready!=='boolean'||d.service!=='kaka-cloud'||typeof d.version!=='string'||d.version.length>40||!/^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[a-zA-Z0-9.-]{1,20})?$/.test(d.version)||
   !(d.schema_version===null||Number.isSafeInteger(d.schema_version))||!count(d.uptime_seconds)||!utcIso(d.checked_at)||
   !d.checks||!Object.entries(checks).every(([key,values])=>values.includes(d.checks[key]))||
   !d.requests||!requestKeys.every(key=>count(d.requests[key])))throw Error('运行状态未能核对。');
 const cleanChecks=Object.fromEntries(Object.keys(checks).map(key=>[key,d.checks[key]]));
 const cleanRequests=Object.fromEntries(requestKeys.map(key=>[key,d.requests[key]]));
 const sum=requestKeys.slice(1).reduce((n,key)=>n+BigInt(cleanRequests[key]),0n);
 if(BigInt(cleanRequests.total)!==sum||d.ready!==Object.values(cleanChecks).every(value=>value==='ok')||
   (d.schema_version===null)!==(cleanChecks.schema==='unavailable')||
   cleanChecks.database==='unavailable'&&cleanChecks.schema!=='unavailable')throw Error('运行状态未能核对。');
 return {ready:d.ready,service:d.service,version:d.version,schema_version:d.schema_version,uptime_seconds:d.uptime_seconds,checked_at:d.checked_at,checks:cleanChecks,requests:cleanRequests};
}

const revokedCodes=new Set(['org_disabled','account_disabled','invalid_identity','no_org','session_revoked']);
class OperationsError extends Error{
 constructor(status,invalidSession=false){super('运行状态未能核对。');this.status=status;this.invalidSession=invalidSession;}
}
// Keep this read-only API fixed to the current origin, and never follow a
// redirect or let a late response invalidate a different login session.
export async function readOperationsStatus({user,token,signal,location=globalThis.location,secureContext=globalThis.isSecureContext},fetcher=globalThis.fetch){
 if(!operationsAccess(user)||typeof token!=='string'||!token||!guardianSecureTransport(location,secureContext))throw new OperationsError(403);
 if(signal?.aborted)throw new OperationsError(0);
 let response;
 try{response=await fetcher('/api/admin/operations/status',{method:'GET',headers:{Accept:'application/json',Authorization:'Bearer '+token},cache:'no-store',redirect:'error',credentials:'omit',signal});}
 catch{throw new OperationsError(0);}
 if(signal?.aborted)throw new OperationsError(0);
 let body=null;
 if(response.headers.get('content-type')?.includes('application/json'))try{body=await response.json();}catch{/* 不展示原始错误 */}
 if(signal?.aborted)throw new OperationsError(0);
 if(!response.ok)throw new OperationsError(response.status,response.status===401||response.status===403&&revokedCodes.has(body?.error?.code));
 return parseOperationsStatus(body);
}

const cleanupFields=['login_buckets','mfa_enrollments','mfa_challenges','sms_verify_events','guardian_rate_events','org_rate_events','expired_sms_challenges','expired_media_reviews'];
const abnormalFields=['wechat_pending','refund_held','video_pending'];
const safeCounts=(d,keys,max)=>d===null?null:d&&keys.every(k=>k==='expired_media_reviews'&&d[k]===null||count(d[k])&&d[k]<=max)?Object.fromEntries(keys.map(k=>[k,d[k]])):undefined;
export function parseMaintenanceStatus(reply){
 const d=reply?.data;const times=['started_at','finished_at','last_success_at','next_run_at'];
 if(!d||!['never_run','running','succeeded','failed'].includes(d.state)||!count(d.attempts)||typeof d.needs_attention!=='boolean'||d.count_cap!==10000||times.some(k=>d[k]!==null&&!utcIso(d[k])))throw Error('维护状态未能核对。');
 const cleanup=safeCounts(d.cleanup,cleanupFields,1000),abnormal=safeCounts(d.abnormal,abnormalFields,d.count_cap);
 if(cleanup===undefined||abnormal===undefined||(cleanup===null)!==(abnormal===null)||(d.last_success_at===null)!==(cleanup===null)||
  (d.state==='never_run'?(d.attempts!==0||times.some(k=>d[k]!==null)||cleanup!==null||d.needs_attention):d.attempts===0||!d.started_at||!d.next_run_at)||
  (d.state==='running'?d.finished_at!==null:d.state!=='never_run'&&d.finished_at===null)||
  d.state==='succeeded'&&!d.last_success_at||d.state==='failed'&&!d.needs_attention||abnormal&&Object.values(abnormal).some(n=>n>0)&&!d.needs_attention)throw Error('维护状态未能核对。');
 return {state:d.state,attempts:d.attempts,...Object.fromEntries(times.map(k=>[k,d[k]])),needs_attention:d.needs_attention,cleanup,abnormal,count_cap:d.count_cap};
}
export async function readMaintenanceStatus({user,token,signal,location=globalThis.location,secureContext=globalThis.isSecureContext},fetcher=globalThis.fetch){
 if(!operationsAccess(user)||typeof token!=='string'||!token||!guardianSecureTransport(location,secureContext)||signal?.aborted)throw new OperationsError(403);
 let r;try{r=await fetcher('/api/admin/operations/maintenance',{method:'GET',headers:{Accept:'application/json',Authorization:'Bearer '+token},cache:'no-store',redirect:'error',credentials:'omit',signal});}catch{throw new OperationsError(0);}
 if(signal?.aborted||!r.ok||!r.headers.get('content-type')?.includes('application/json'))throw new OperationsError(r.status);
 let b;try{b=await r.json();}catch{throw new OperationsError(0);}
 if(signal?.aborted)throw new OperationsError(0);return parseMaintenanceStatus(b);
}
