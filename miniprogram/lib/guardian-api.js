// The native mini-program talks ONLY to its configured first-party Guardian API.
// No platform identity exchange or WeChat subscription transport is implemented.
const SCOPE='learning_summary';
const NOTICE_TEXT='学习摘要可查看，请登录家长摘要核对。';
const WECHAT_STATUS=Object.freeze({mode:'not_connected',available:false,reason:'provider_contract_not_verified'});
const own=(x,k)=>Object.prototype.hasOwnProperty.call(x,k);
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const exact=(x,keys)=>object(x)&&Object.keys(x).length===keys.length&&keys.every(k=>own(x,k));
const pos=x=>Number.isSafeInteger(x)&&x>0;
const count=x=>Number.isSafeInteger(x)&&x>=0;
const relationship=x=>x==='parent'||x==='guardian';
const token=x=>typeof x==='string'&&x.length===43&&/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(x);
const loginId=x=>typeof x==='string'&&x.length===24&&/^[a-f0-9]{24}$/.test(x);
function wellFormed(x){
 for(let i=0;i<x.length;i++){
  const c=x.charCodeAt(i);
  if(c>=0xd800&&c<=0xdbff){if(++i>=x.length)return false;const d=x.charCodeAt(i);if(d<0xdc00||d>0xdfff)return false;}
  else if(c>=0xdc00&&c<=0xdfff)return false;
 }
 return true;
}
function password(x){return typeof x==='string'&&x.length>=10&&x.length<=128&&x.trim().length>0&&wellFormed(x)&&!/[\x00-\x1f\x7f-\x9f]/.test(x);}
function name(x){return typeof x==='string'&&x.length>=1&&x.length<=120&&x.trim().length>0&&wellFormed(x)&&!/[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/.test(x);}
const iso=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString()===x;
const invalid=()=>new GuardianError('家长服务返回结果无法核对。',0,'guardian_protocol');
class GuardianError extends Error {
 constructor(message,status=0,code='guardian_request',retryAfter=null){super(message);this.status=status;this.code=code;this.retryAfter=retryAfter;}
}
function validApiOrigin(value){
 // A single canonical HTTPS DNS origin compiled into the authorized build.
 // No protocol-relative URLs, IP literals, userinfo, ports, paths, wildcards,
 // fragments, Unicode ambiguity, dynamic QR inputs, or local development hosts.
 if(typeof value!=='string'||value.length>261||value.trim()!==value||!value.startsWith('https://'))return null;
 const host=value.slice(8),labels=host.split('.');
 if(host.length>253||labels.length<2||labels.some(s=>!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s)))return null;
 const tld=labels[labels.length-1];
 if(!/^[a-z][a-z0-9-]*[a-z0-9]$/.test(tld)||['local','localhost','internal','test','invalid','example','onion','lan','home','arpa'].includes(tld))return null;
 return value;
}
function supportsSafeTransport(wxApi){
 // Official WeChat SDK declares manual redirect interception from base 3.2.2
 // on Android/iOS/DevTools; desktop support was not confirmed. Fail closed
 // without the exact capability, rather than send credentials with auto-follow.
 try{
  if(!wxApi||typeof wxApi.request!=='function'||typeof wxApi.canIUse!=='function'||typeof wxApi.getDeviceInfo!=='function'||typeof wxApi.getAppBaseInfo!=='function')return false;
  const platform=wxApi.getDeviceInfo().platform,version=wxApi.getAppBaseInfo().SDKVersion;
  if(!['ios','android','devtools'].includes(platform)||typeof version!=='string'||!/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version))return false;
  const v=version.split('.').map(Number);
  return (v[0]>3||v[0]===3&&(v[1]>2||v[1]===2&&v[2]>=2))&&wxApi.canIUse('request.object.redirect.manual')===true;
 }catch{return false;}
}
function claimBody(code,pw,repeat,confirmed){
 const value=typeof code==='string'?code.trim():null;
 if(!token(value)||!password(pw)||pw!==repeat||confirmed!==true)throw new GuardianError('请核对关联码、两次密码及学习摘要授权范围。',400,'invalid_request');
 return {invite_code:value,password:pw,confirm_scope:true};
}
function loginBody(id,pw){
 const value=typeof id==='string'?id.trim():null;
 if(!loginId(value)||!password(pw))throw new GuardianError('请核对独立家长登录ID与密码。',400,'invalid_request');
 return {login_id:value,password:pw};
}
const ROUTES=Object.freeze({
 status:{method:'GET',auth:false,path:'status'},claim:{method:'POST',auth:false,path:'claim',body:['invite_code','password','confirm_scope']},login:{method:'POST',auth:false,path:'login',body:['login_id','password']},
 me:{method:'GET',auth:true,path:'me'},summary:{method:'GET',auth:true,path:'summary'},logout:{method:'POST',auth:true,path:'logout'},
 preferences:{method:'GET',auth:true,path:'notices/preferences'},setPreferences:{method:'PUT',auth:true,path:'notices/preferences',body:['internal_enabled','confirm']},
 notices:{method:'GET',auth:true,path:'notices',page:true},readNotice:{method:'POST',auth:true,path:'notices',id:true,body:['confirm']},wechatStatus:{method:'GET',auth:true,path:'wechat/status'}
});
function requestSpec(action,args){
 const route=typeof action==='string'&&own(ROUTES,action)?ROUTES[action]:null;
 if(!route||!object(args))throw invalid();
 const keys=[...(route.auth?['token']:[]),...(route.body?['body']:[]),...(route.id?['id']:[]),...(route.page?['page']:[])];
 if(!exact(args,keys)||(route.auth&&!token(args.token)))throw invalid();
 let body,subpath=route.path;
 if(route.body){
  if(!exact(args.body,route.body))throw invalid();
  const b=args.body;
  if(action==='login'){if(!loginId(b.login_id)||!password(b.password))throw invalid();body={login_id:b.login_id,password:b.password};}
  else if(action==='claim'){if(!token(b.invite_code)||!password(b.password)||b.confirm_scope!==true)throw invalid();body={invite_code:b.invite_code,password:b.password,confirm_scope:true};}
  else if(action==='setPreferences'){if(typeof b.internal_enabled!=='boolean'||b.confirm!==true)throw invalid();body={internal_enabled:b.internal_enabled,confirm:true};}
  else if(action==='readNotice'){if(b.confirm!==true)throw invalid();body={confirm:true};}
 }
 if(route.id){if(!pos(args.id))throw invalid();subpath+='/'+args.id+'/read';}
 if(route.page){if(!pos(args.page)||args.page>1000000)throw invalid();subpath+='?page='+args.page+'&page_size=20';}
 const header={Accept:'application/json','Cache-Control':'no-store','Pragma':'no-cache'};
 if(route.auth)header.Authorization='Guardian '+args.token;
 if(body!==undefined)header['Content-Type']='application/json';
 return {method:route.method,subpath,header,body};
}
function headerValue(headers,key){
 if(!object(headers))return null;
 const names=Object.keys(headers).filter(x=>x.toLowerCase()===key);
 return names.length===1&&typeof headers[names[0]]==='string'?headers[names[0]]:null;
}
function createGuardianApi(wxApi,configuredOrigin){
 const origin=validApiOrigin(configuredOrigin),ready=!!origin&&supportsSafeTransport(wxApi),pending=new Set();
 const reason=!origin?'api_origin_not_configured':!ready?'secure_transport_unavailable':'ready';
 async function request(action,args={}){
  if(!ready)throw new GuardianError('未配置可信服务或当前客户端无法安全连接。',0,reason);
  const spec=requestSpec(action,args);
  return new Promise((resolve,reject)=>{
   let task=null,done=false,deadline=null;
   const complete=(fn,value)=>{if(done)return;done=true;if(deadline!==null)clearTimeout(deadline);pending.delete(entry);fn(value);};
   const abort=(code)=>{
    if(done)return;complete(reject,new GuardianError('请求未完成。',0,code));
    try{if(task&&typeof task.abort==='function')task.abort();}catch{}
   };
   const entry={abort:()=>abort('guardian_cancelled')};pending.add(entry);deadline=setTimeout(()=>abort('guardian_timeout'),10000);
   try{
    task=wxApi.request({
     url:origin+'/api/guardian/'+spec.subpath,method:spec.method,header:spec.header,
     ...(spec.body===undefined?{}:{data:spec.body}),dataType:'json',responseType:'text',redirect:'manual',enableCache:false,
     enableHttpDNS:false,enableProfile:false,enableHttp2:false,enableQuic:false,useHighPerformanceMode:false,timeout:10000,
     success:r=>{
      if(!r||!Number.isInteger(r.statusCode)){complete(reject,invalid());return;}
      const status=r.statusCode;
      if(status>=300&&status<400||headerValue(r.header,'location')!==null){abort('guardian_redirect');return;}
      if(status<200||status>=300){const retry=headerValue(r.header,'retry-after'),seconds=retry&&/^\d{1,5}$/.test(retry)?Number(retry):null;complete(reject,new GuardianError('家长请求未确认。',status,'guardian_response',pos(seconds)&&seconds<=86400?seconds:null));return;}
      const content=headerValue(r.header,'content-type');
      if(!content||!/^application\/json(?:\s*;|$)/i.test(content)||!object(r.data)){complete(reject,invalid());return;}
      complete(resolve,r.data);
     },fail:()=>complete(reject,new GuardianError('未能连接家长摘要服务。'))
    });
    if(!task||typeof task.onHeadersReceived!=='function'){abort('secure_transport_unavailable');return;}
    task.onHeadersReceived(r=>{if(r&&(r.statusCode>=300&&r.statusCode<400||headerValue(r.header,'location')!==null))abort('guardian_redirect');});
   }catch{abort('guardian_request');}
  });
 }
 return Object.freeze({ready,reason,request,cancelAll(){for(const entry of Array.from(pending))entry.abort();}});
}
function parseStatus(d){if(!object(d)||!['enabled','disabled'].includes(d.mode)||typeof d.available!=='boolean'||d.available!==(d.mode==='enabled'))throw invalid();return {mode:d.mode,available:d.available};}
function parseSession(d,now){
 if(!object(d)||!token(d.session_token)||!loginId(d.login_id)||!relationship(d.relationship)||d.scope!==SCOPE||!name(d.student_name)||!iso(d.expires_at)||Date.parse(d.expires_at)<=now||Date.parse(d.expires_at)-now>8*3600000+60000)throw invalid();
 return {login_id:d.login_id,session_token:d.session_token,expires_at:d.expires_at,relationship:d.relationship,scope:SCOPE,student_name:d.student_name};
}
function parseMe(d,s,now){
 if(!object(d)||d.scope!==SCOPE||d.relationship!==s.relationship||d.student_name!==s.student_name||!iso(d.expires_at)||d.expires_at!==s.expires_at||Date.parse(d.expires_at)<=now)throw invalid();
 return {student_name:d.student_name,relationship:d.relationship,scope:SCOPE,expires_at:d.expires_at};
}
function parseSummary(d,m){
 const a=d&&d.assignments,att=d&&d.attendance,keys=['received_count','submitted_count','reviewed_count','returned_count','not_submitted_count'];
 if(!object(d)||d.scope!==SCOPE||d.student_name!==m.student_name||d.period_days!==90||!iso(d.period_start)||!iso(d.period_end)||Date.parse(d.period_end)-Date.parse(d.period_start)!==90*86400000||!object(a)||!object(att)||!count(att.attended_count)||!keys.every(k=>count(a[k]))||keys.slice(1).reduce((n,k)=>n+a[k],0)!==a.received_count)throw invalid();
 const assignments={};for(const key of keys)assignments[key]=a[key];
 return {student_name:d.student_name,scope:SCOPE,period_days:90,period_start:d.period_start,period_end:d.period_end,attendance:{attended_count:att.attended_count},assignments};
}
function parsePreferences(d){
 if(!object(d)||typeof d.internal_enabled!=='boolean'||typeof d.org_enabled!=='boolean'||d.wechat_available!==false)throw invalid();
 return {internal_enabled:d.internal_enabled,org_enabled:d.org_enabled,wechat_available:false};
}
function parseNotice(d){
 if(!object(d)||!pos(d.id)||!['read','unread'].includes(d.status)||d.message!==NOTICE_TEXT||!iso(d.created_at)||d.status==='read'&&(!iso(d.read_at)||Date.parse(d.read_at)<Date.parse(d.created_at))||d.status==='unread'&&d.read_at!==null)throw invalid();
 return {id:d.id,status:d.status,message:NOTICE_TEXT,created_at:d.created_at,read_at:d.read_at};
}
function parseNotices(d,page,prefs){
 if(!object(d)||!Array.isArray(d.data)||d.data.length>20||!count(d.total)||d.total<d.data.length||d.page!==page||d.page_size!==20||!prefs.internal_enabled&&(d.data.length!==0||d.total!==0))throw invalid();
 const data=d.data.map(parseNotice),ids=new Set(data.map(n=>n.id));if(ids.size!==data.length)throw invalid();
 return {data,total:d.total,page:d.page};
}
function parseWechatStatus(d){
 if(!object(d)||d.mode!==WECHAT_STATUS.mode||d.available!==false||d.reason!==WECHAT_STATUS.reason)throw invalid();
 return {...WECHAT_STATUS};
}
function failure(e){
 if(e&&e.code==='guardian_protocol')return '家长授权或数据未能核对，请重新登录。';
 if(e&&e.status===401)return '登录、关联码无效或授权已撤销、过期。请核对后重试。';
 if(e&&e.status===403)return '当前授权不可用，请联系机构核对。';
 if(e&&e.status===503)return '家长摘要服务暂未开启或不可用。';
 if(e&&e.status===429)return e.retryAfter?'操作过于频繁，请等待 '+e.retryAfter+' 秒再试。':'操作过于频繁，请稍后重试。';
 if(e&&e.status===400)return '请核对输入内容及授权范围。';
 if(e&&e.status===409)return '授权状态已变更，请重新核对。';
 if(e&&e.code==='guardian_redirect')return '连接出现非预期跳转，已拒绝请求。';
 return '暂时无法核对服务结果，请稍后手动刷新。';
}
module.exports={SCOPE,NOTICE_TEXT,validApiOrigin,createGuardianApi,claimBody,loginBody,parseStatus,parseSession,parseMe,parseSummary,parsePreferences,parseNotice,parseNotices,parseWechatStatus,failure};
