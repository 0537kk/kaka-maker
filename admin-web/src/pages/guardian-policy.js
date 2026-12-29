import {can} from '../permissions.js';

export const GUARDIAN_SCOPE='learning_summary';
export const GUARDIAN_LINK_LABELS=Object.freeze({pending:'待家长认领',active:'授权有效',expired:'关联码已失效',revoked:'已撤销',ineligible:'学员状态不可用'});
const pos=n=>Number.isSafeInteger(n)&&n>0;
const count=n=>Number.isSafeInteger(n)&&n>=0;
const opaque=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{43}$/.test(v);
const loginId=v=>typeof v==='string'&&/^[a-f0-9]{24}$/.test(v);
const relationship=v=>['parent','guardian'].includes(v);
const iso=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(v)&&Number.isFinite(Date.parse(v));
const nullableDate=v=>v==null?null:iso(v)?v:(()=>{throw Error('授权时间无法核对。');})();
const name=v=>typeof v==='string'&&v.trim().length&&v.length<=160&&!/[\p{Cc}\p{Cf}\p{Cs}]/u.test(v)?v:(()=>{throw Error('无法核对关联学员。');})();
const password=v=>typeof v==='string'&&v.length>=10&&v.length<=128&&v.trim().length>0&&v.isWellFormed()&&new TextEncoder().encode(v).length<=512&&!/[\x00-\x1f\x7f-\x9f]/.test(v);

export function guardianAdminAccess(user){return Boolean(user?.role==='platform_admin'&&user.org_id==null&&pos(user.id)&&can(user,'guardian.read'));}
export function parseGuardianAggregate(d){const keys=['total_count','pending_count','active_count','expired_count','revoked_count'];if(!d||!pos(d.org_id)||!keys.every(k=>count(d[k]))||keys.slice(1).reduce((s,k)=>s+d[k],0)>d.total_count)throw Error('机构汇总计数未能核对。');return {org_id:d.org_id,...Object.fromEntries(keys.map(k=>[k,d[k]]))};}
export function guardianAccess(user,action='read'){return Boolean(user?.role==='org_admin'&&pos(user.id)&&pos(user.org_id)&&can(user,'guardian.read')&&(action==='read'||action==='manage'&&can(user,'guardian.manage')));}
export function parseGuardianStudent(raw,user){
 if(!guardianAccess(user)||!raw||!pos(raw.id)||raw.org_id!==user.org_id||raw.role!=='student'||raw.status!=='active')throw Error('无权选择该学员。');
 return {id:raw.id,name:name(raw.name)};
}
export function parseGuardianStatus(reply,{org=false}={}){
 const d=reply?.data??reply;if(!d||!['enabled','disabled'].includes(d.mode)||typeof d.available!=='boolean'||d.mode==='disabled'&&d.available)throw Error('家长服务状态未确认。');
 const status={mode:d.mode,available:d.mode==='enabled'&&d.available};
 if(org){if(typeof d.configured!=='boolean'||d.scope!==GUARDIAN_SCOPE||d.invite_expires_in!==86400||d.max_links_per_student!==5||d.available&&!d.configured)throw Error('家长关联服务配置未确认。');Object.assign(status,{configured:d.configured,scope:d.scope,invite_expires_in:d.invite_expires_in,max_links_per_student:d.max_links_per_student,reason:typeof d.reason==='string'?d.reason.slice(0,100):null});}
 return status;
}
export function parseGuardianLink(d,studentId){
 if(!d||!pos(d.id)||!pos(d.student_id)||d.student_id!==studentId||!relationship(d.relationship)||d.scope!==GUARDIAN_SCOPE||!Object.hasOwn(GUARDIAN_LINK_LABELS,d.status)||!iso(d.created_at)||typeof d.can_revoke!=='boolean')throw Error('家长关联记录与所选学员不符。');
 const expires=nullableDate(d.expires_at),claimed=nullableDate(d.claimed_at),revoked=nullableDate(d.revoked_at);
 if(d.status==='pending'&&(!expires||claimed||revoked)||d.status==='active'&&(!claimed||expires||revoked)||d.status==='revoked'&&!revoked)throw Error('家长关联记录状态未能核对。');
 return {id:d.id,student_id:d.student_id,relationship:d.relationship,scope:d.scope,status:d.status,created_at:d.created_at,expires_at:expires,claimed_at:claimed,revoked_at:revoked,can_revoke:d.can_revoke===true&&['pending','active','ineligible'].includes(d.status)};
}
export function parseGuardianInvite(d,studentId,relation,now=Date.now()){
 const row=parseGuardianLink(d,studentId),end=Date.parse(row.expires_at),start=Date.parse(row.created_at);
 if(row.status!=='pending'||row.relationship!==relation||!opaque(d.invite_code)||!Number.isFinite(now)||end<=now||end-start!==86400000||end-now>86400000+5000)throw Error('一次性关联码未能与原授权核对。');
 return {...row,invite_code:d.invite_code};
}
export function guardianClaimBody(code,pwd,confirm){const value=typeof code==='string'?code.trim():'';if(!opaque(value)||!password(pwd)||confirm!==true)throw Error('请核对关联码、10–128字符密码，并明确确认学习摘要范围。');return {invite_code:value,password:pwd,confirm_scope:true};}
export function guardianLoginBody(id,pwd){const value=typeof id==='string'?id.trim():'';if(!loginId(value)||!password(pwd))throw Error('请填写有效家长登录ID和密码。');return {login_id:value,password:pwd};}

const ROUTES=Object.freeze({status:{method:'GET',auth:false},claim:{method:'POST',auth:false,body:true},login:{method:'POST',auth:false,body:true},me:{method:'GET',auth:true},summary:{method:'GET',auth:true},logout:{method:'POST',auth:true},
 noticePreferences:{method:'GET',auth:true,path:'notices/preferences'},
 noticePreferencesUpdate:{method:'PUT',auth:true,path:'notices/preferences',body:true,noticePreference:true},
 notices:{method:'GET',auth:true,path:'notices',pagination:true},
 noticeRead:{method:'POST',auth:true,path:'notices',body:true,noticeRead:true},
 wechatStatus:{method:'GET',auth:true,path:'wechat/status'}, studentProtection:{method:'GET',auth:true,path:'student-protection'},
 academicPermission:{method:'GET',auth:true,path:'academic-permission'}, academicPermissionUpdate:{method:'PUT',auth:true,path:'academic-permission',body:true,academicPermission:true}, academicSummary:{method:'GET',auth:true,path:'academic-summary'}});
export function guardianSecureTransport(location,isSecureContext){
 if(!location||isSecureContext!==true)return false;
 const protocol=location.protocol,host=String(location.hostname||'').toLowerCase();
 return protocol==='https:'||(protocol==='http:'&&['localhost','127.0.0.1','::1','[::1]'].includes(host));
}
export class GuardianError extends Error{constructor(message,status=0,code='',retryAfter=null){super(message);this.status=status;this.code=code;this.retryAfter=retryAfter;}}
export async function guardianApi(action,{token,body,signal,page,pageSize,noticeId}={},fetcher=globalThis.fetch){
 const route=Object.hasOwn(ROUTES,action)?ROUTES[action]:null;
 if(typeof window!=='undefined'&&action!=='status'&&!guardianSecureTransport(window.location,window.isSecureContext))throw new GuardianError('家长凭据和摘要访问需 HTTPS。',0,'guardian_https_required');
 if(!route||route.auth&&!opaque(token)||!route.auth&&token!==undefined||route.body&&(!body||typeof body!=='object'||Array.isArray(body))||!route.body&&body!==undefined)throw new GuardianError('家长请求权限或格式不合法。');
 if(!route.pagination&&(page!==undefined||pageSize!==undefined)||!route.noticeRead&&noticeId!==undefined)throw new GuardianError('家长请求参数不合法。');
 if(route.pagination&&((page!==undefined&&!pos(page))||(pageSize!==undefined&&(!pos(pageSize)||pageSize>100))))throw new GuardianError('家长提醒分页参数不合法。');
 if(route.academicPermission&&(Object.keys(body).sort().join(',')!=='confirm,enabled,revision'||typeof body.enabled!=='boolean'||!Number.isSafeInteger(body.revision)||body.revision<0||body.confirm!==true))throw new GuardianError('需明确确认独立教务授权。');
 if(route.noticePreference&&(Object.keys(body).length!==2||typeof body.internal_enabled!=='boolean'||body.confirm!==true)||route.noticeRead&&(!pos(noticeId)||Object.keys(body).length!==1||body.confirm!==true))throw new GuardianError('需要明确确认站内提醒操作。');
 let path=route.path||action;if(route.noticeRead)path+='/'+noticeId+'/read';
 if(route.pagination&&(page!==undefined||pageSize!==undefined)){const params=new URLSearchParams();if(page!==undefined)params.set('page',String(page));if(pageSize!==undefined)params.set('page_size',String(pageSize));path+='?'+params;}
 const headers={Accept:'application/json'};if(route.auth)headers.Authorization='Guardian '+token;if(route.body)headers['Content-Type']='application/json';
 let response;try{response=await fetcher('/api/guardian/'+path,{method:route.method,headers,credentials:'omit',cache:'no-store',redirect:'error',signal,...(route.body?{body:JSON.stringify(body)}:{})});}
 catch(e){if(e?.name==='AbortError')throw e;throw new GuardianError('未能连接家长摘要服务。');}
 let data=null;try{if((response.headers.get('content-type')||'').includes('application/json'))data=await response.json();}catch{}
 if(!response.ok){const retry=response.headers.get('retry-after'),n=typeof retry==='string'&&/^\d+$/.test(retry)?Number(retry):null;throw new GuardianError('家长请求未确认。',response.status,typeof data?.error?.code==='string'?data.error.code:'',Number.isSafeInteger(n)&&n>0&&n<=86400?n:null);}
 if(!data||typeof data!=='object')throw new GuardianError('家长服务返回结果未能核对。');return data;
}
export function parseGuardianSession(d,now=Date.now()){
 if(!d||!opaque(d.session_token)||!loginId(d.login_id)||!relationship(d.relationship)||d.scope!==GUARDIAN_SCOPE||!iso(d.expires_at)||Date.parse(d.expires_at)<=now)throw Error('家长会话未能核对。');
 return {login_id:d.login_id,session_token:d.session_token,expires_at:d.expires_at,relationship:d.relationship,scope:d.scope,student_name:name(d.student_name)};
}
export function parseGuardianMe(d,session,now=Date.now()){
 if(!d||d.scope!==GUARDIAN_SCOPE||d.relationship!==session.relationship||!iso(d.expires_at)||Date.parse(d.expires_at)!==Date.parse(session.expires_at)||Date.parse(d.expires_at)<=now||d.student_name!==session.student_name)throw Error('家长授权已改变或无法核对。');
 return {student_name:name(d.student_name),relationship:d.relationship,scope:d.scope,expires_at:d.expires_at};
}
export function parseGuardianSummary(d,me){
 const assignments=d?.assignments,attendance=d?.attendance;
 const keys=['received_count','submitted_count','reviewed_count','returned_count','not_submitted_count'];
 if(!d||d.student_name!==me.student_name||d.scope!==GUARDIAN_SCOPE||d.period_days!==90||!iso(d.period_start)||!iso(d.period_end)||Date.parse(d.period_end)-Date.parse(d.period_start)!==90*86400000||!attendance||!count(attendance.attended_count)||!assignments||!keys.every(k=>count(assignments[k]))||keys.slice(1).reduce((s,k)=>s+assignments[k],0)!==assignments.received_count)throw Error('学习摘要未能核对。');
 return {student_name:name(d.student_name),scope:d.scope,period_days:d.period_days,period_start:d.period_start,period_end:d.period_end,attendance:{attended_count:attendance.attended_count},assignments:Object.fromEntries(keys.map(k=>[k,assignments[k]]))};
}
export function guardianFailure(e){
 if(e?.code==='guardian_https_required')return '家长摘要需 HTTPS 安全连接（本机 localhost 可用于测试）。不会在不安全连接上传递凭据。';
 if(e?.status===401)return '登录或关联码无效、授权已撤销或已过期。请核对后重试；如需新授权，请联系机构当面核验。';
 if(e?.status===403)return '当前授权不可读取学习摘要，请联系机构核对授权。';
 if(e?.status===429)return e.retryAfter?'请求过于频繁，请等待 '+e.retryAfter+' 秒后重试。':'请求过于频繁，请稍后重试。';
 if(e?.status===503)return '家长摘要服务暂未开放或不可用。';
 if(e?.status===400)return '输入内容未通过核对，请检查格式及授权范围。';
 if(e?.status===409)return '授权状态已变化或已达关联上限，请重新读取。';
 return '暂时无法核对服务结果，请刷新后重试。';
}
