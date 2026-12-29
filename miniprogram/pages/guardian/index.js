const config=require('../../config');
const {createGuardianApi,claimBody,loginBody,parseStatus,parseSession,parseMe,parseSummary,parsePreferences,parseNotice,parseNotices,parseWechatStatus,failure}=require('../../lib/guardian-api');
const defaults={setTimeout:(fn,ms)=>setTimeout(fn,ms),clearTimeout:id=>clearTimeout(id),setInterval:(fn,ms)=>setInterval(fn,ms),clearInterval:id=>clearInterval(id)};
const form=()=>({mode:'login',loginId:'',inviteCode:'',password:'',repeatPassword:'',consent:false});
const records=()=>({identity:null,summary:null,preferences:null,notices:[],noticeTotal:0,noticePage:1,hasPrev:false,hasNext:false,prefConfirm:''});
const view=()=>({configured:false,secureTransport:false,available:false,statusLoading:false,loggedIn:false,reading:false,busy:false,error:'',newLoginId:'',wechatAvailable:false,wechatStatusText:'正式微信订阅消息未连接',...form(),...records()});
const valueOf=e=>e&&e.detail&&e.detail.value;
const dataOf=e=>e&&e.currentTarget&&e.currentTarget.dataset||{};
const sessionDead=e=>!!e&&([401,403,503].includes(e.status)||e.code==='guardian_protocol');

function createGuardianPage({wxApi,apiOrigin='',now=Date.now,timers=defaults}={}){
 // Private per-page lifetime. A session token never enters setData, globalData,
 // a URL or persistent storage. Background/unload deliberately discard it.
 const states=new WeakMap();
 const live=(p,s,epoch)=>states.get(p)===s&&s.alive&&s.visible&&s.epoch===epoch;
 const current=(p,s,epoch,session)=>live(p,s,epoch)&&s.session===session&&Date.parse(session.expires_at)>now();
 function clearTimers(s){if(s.expireTimer!==null)timers.clearTimeout(s.expireTimer);if(s.pollTimer!==null)timers.clearInterval(s.pollTimer);s.expireTimer=s.pollTimer=null;}
 function clear(p,s,message='',clearStatus=false){
  s.epoch++;s.session=null;s.authBusy=s.readBusy=s.actionBusy=s.statusBusy=false;
  clearTimers(s);s.api.cancelAll();
  p.setData({...form(),...records(),loggedIn:false,reading:false,busy:false,newLoginId:'',error:message,wechatAvailable:false,wechatStatusText:'正式微信订阅消息未连接',...(clearStatus?{available:false,statusLoading:false}:{})});
 }
 function arm(p,s,session){
  clearTimers(s);const n=s.epoch;
  s.expireTimer=timers.setTimeout(()=>{if(live(p,s,n)&&s.session===session)clear(p,s,'家长会话已过期，请重新登录。');},Math.max(0,Date.parse(session.expires_at)-now()));
  s.pollTimer=timers.setInterval(()=>{if(live(p,s,n)&&s.session===session)void refreshPage(p,s,p.data.noticePage);},30000);
 }
 function active(p,s){
  if(!s||!s.alive||!s.visible||!s.session)return null;
  if(Date.parse(s.session.expires_at)<=now()){clear(p,s,'家长会话已过期，请重新登录。');return null;}
  return s.session;
 }
 function handleSessionFailure(p,s,e){
  if(sessionDead(e)){clear(p,s,failure(e),e.status===503);return;}
  p.setData({error:failure(e)});
 }
 async function loadStatus(p,s){
  if(!s||!s.alive||!s.visible||s.statusBusy||s.authBusy||s.readBusy||s.actionBusy)return;
  if(!s.api.ready){p.setData({available:false,statusLoading:false});return;}
  const n=s.epoch,session=s.session,page=p.data.noticePage;let recheck=false;s.statusBusy=true;
  p.setData({...(session?records():{}),noticePage:page,statusLoading:true,error:''});
  try{
   const d=parseStatus((await s.api.request('status')).data);if(!live(p,s,n))return;
   if(!d.available){clear(p,s,'家长摘要服务暂未开放。',true);return;}
   p.setData({available:true,statusLoading:false});recheck=!!session;
  }catch(e){if(live(p,s,n))clear(p,s,failure(e),true);}
  finally{if(live(p,s,n)){s.statusBusy=false;p.setData({statusLoading:false});}}
  if(recheck&&live(p,s,n)&&s.session===session)return refreshPage(p,s,page);
 }
 async function requestCurrent(p,s,n,session,action,args={}){
  if(!current(p,s,n,session))throw Error('stale');
  const r=await s.api.request(action,{...args,token:session.session_token});
  if(!current(p,s,n,session))throw Error('stale');return r;
 }
 async function refreshPage(p,s,page=1){
  const session=active(p,s);if(!session||s.readBusy||s.actionBusy||s.statusBusy)return;
  const n=s.epoch;s.readBusy=true;
  p.setData({...records(),noticePage:page,reading:true,error:'',wechatAvailable:false});
  try{
   const identity=parseMe((await requestCurrent(p,s,n,session,'me')).data,session,now());
   const summary=parseSummary((await requestCurrent(p,s,n,session,'summary')).data,identity);
   const preferences=parsePreferences((await requestCurrent(p,s,n,session,'preferences')).data);
   const notices=parseNotices(await requestCurrent(p,s,n,session,'notices',{page}),page,preferences);
   let wechatStatusText='正式微信订阅消息未连接';
   try{parseWechatStatus((await requestCurrent(p,s,n,session,'wechatStatus')).data);}
   catch(e){if(e&&[401,403,503].includes(e.status))throw e;wechatStatusText='正式微信订阅消息未连接（渠道状态未核对）';}
   if(!current(p,s,n,session))return;
   p.setData({identity,summary,preferences,notices:notices.data,noticeTotal:notices.total,noticePage:page,hasPrev:page>1,hasNext:page*20<notices.total,wechatAvailable:false,wechatStatusText});
  }catch(e){if(live(p,s,n)&&s.session===session){if(Date.parse(session.expires_at)<=now())clear(p,s,'家长会话已过期，请重新登录。');else handleSessionFailure(p,s,e);}}
  finally{if(live(p,s,n)&&s.session===session){s.readBusy=false;p.setData({reading:false});}}
 }
 function setField(p,key,e,max){
  const s=states.get(p);if(!s||!s.visible||!p.data.available||p.data.loggedIn||s.authBusy||s.statusBusy)return;
  const raw=valueOf(e),v=typeof raw==='string'&&raw.length<=max?raw:'';
  p.setData({[key]:v,...(key==='loginId'?{}:{consent:false})});
 }
 function mode(p,next){const s=states.get(p);if(!s||s.authBusy||s.statusBusy||p.data.statusLoading||!s.visible||!p.data.available||p.data.loggedIn)return;s.epoch++;s.api.cancelAll();p.setData({...form(),mode:next,error:''});}
 function noticeId(raw){if((typeof raw!=='number'&&typeof raw!=='string')||!/^\d+$/.test(String(raw)))return null;const n=Number(raw);return Number.isSafeInteger(n)&&n>0&&String(n)===String(raw)?n:null;}
 return {
  data:view(),
  onLoad(){
   // Ignore all route/scene/QR inputs, including attempted origin overrides or
   // invite codes. Only the static reviewed config supplies a server origin.
   const api=createGuardianApi(wxApi,apiOrigin);
   const s={api,alive:true,visible:true,epoch:0,session:null,expireTimer:null,pollTimer:null,statusBusy:false,authBusy:false,readBusy:false,actionBusy:false};states.set(this,s);
   this.setData({...view(),configured:api.reason!=='api_origin_not_configured',secureTransport:api.ready});return loadStatus(this,s);
  },
  onShow(){const s=states.get(this);if(!s||!s.alive)return;const wasVisible=s.visible;s.visible=true;if(!wasVisible||!this.data.available)return loadStatus(this,s);if(s.session)return refreshPage(this,s,this.data.noticePage);},
  onHide(){const s=states.get(this);if(!s||!s.alive)return;s.visible=false;clear(this,s,'页面已离开，已清除本机家长会话。',true);},
  onUnload(){const s=states.get(this);if(!s)return;s.visible=false;clear(this,s,'',true);s.alive=false;states.delete(this);},
  refreshStatus(){const s=states.get(this);return loadStatus(this,s);},
  switchToLogin(){mode(this,'login');},switchToClaim(){mode(this,'claim');},
  setLoginId(e){setField(this,'loginId',e,24);},setInviteCode(e){setField(this,'inviteCode',e,43);},
  setPassword(e){setField(this,'password',e,128);},setRepeatPassword(e){setField(this,'repeatPassword',e,128);},
  setConsent(e){const s=states.get(this);if(!s||!s.visible||!this.data.available||this.data.loggedIn||s.authBusy||s.statusBusy||this.data.mode!=='claim')return;const v=valueOf(e);this.setData({consent:Array.isArray(v)&&v.length===1&&v[0]==='scope'});},
  async submit(){
   const p=this,s=states.get(p);if(!s||!s.visible||!p.data.available||p.data.statusLoading||s.statusBusy||s.authBusy||s.session)return;
   const chosen=p.data.mode;let body;
   try{body=chosen==='claim'?claimBody(p.data.inviteCode,p.data.password,p.data.repeatPassword,p.data.consent):loginBody(p.data.loginId,p.data.password);}catch(e){p.setData({error:failure(e)});return;}
   const n=++s.epoch;s.authBusy=true;p.setData({...form(),mode:chosen,busy:true,error:''});
   try{
    const session=parseSession((await s.api.request(chosen,{body})).data,now());
    if(!live(p,s,n))return;
    if(chosen==='login'&&session.login_id!==body.login_id)throw Error('identity mismatch');
    s.session=session;arm(p,s,session);p.setData({loggedIn:true,newLoginId:chosen==='claim'?session.login_id:''});
    await refreshPage(p,s,1);
   }catch(e){if(live(p,s,n)){const uncertain=chosen==='claim'&&(!e||!e.status||e.status>=500);p.setData({error:uncertain?'认领结果未确认，关联码可能已被使用。请联系机构核对授权，勿自动重试。':failure(e)});if(e&&e.status===503)p.setData({available:false});}}
   finally{if(live(p,s,n)){s.authBusy=false;p.setData({busy:false});}}
  },
  refresh(){const s=states.get(this);return refreshPage(this,s,this.data.noticePage);},
  previousNotices(){const s=states.get(this);if(this.data.hasPrev)return refreshPage(this,s,this.data.noticePage-1);},
  nextNotices(){const s=states.get(this);if(this.data.hasNext)return refreshPage(this,s,this.data.noticePage+1);},
  beginPreference(e){
   const s=states.get(this),session=active(this,s),prefs=this.data.preferences,action=dataOf(e).action;
   if(!session||!prefs||s.authBusy||s.readBusy||s.actionBusy||!['enable','disable'].includes(action)||prefs.internal_enabled===(action==='enable'))return;
   this.setData({prefConfirm:action,error:''});
  },
  cancelPreference(){this.setData({prefConfirm:''});},
  async confirmPreference(){
   const p=this,s=states.get(p),session=active(p,s),action=p.data.prefConfirm;
   if(!session||s.authBusy||s.readBusy||s.actionBusy||!p.data.preferences||!['enable','disable'].includes(action))return;
   const desired=action==='enable';if(p.data.preferences.internal_enabled===desired){p.setData({prefConfirm:''});return;}
   const n=s.epoch;s.actionBusy=true;p.setData({prefConfirm:'',busy:true,error:''});
   try{
    const result=parsePreferences((await requestCurrent(p,s,n,session,'setPreferences',{body:{internal_enabled:desired,confirm:true}})).data);
    if(result.internal_enabled!==desired)throw Error('preference mismatch');
    if(!current(p,s,n,session))return;
    p.setData({preferences:result,notices:[],noticeTotal:0,noticePage:1,hasPrev:false,hasNext:false});
    s.actionBusy=false;await refreshPage(p,s,1);
   }catch(e){if(live(p,s,n)&&s.session===session){p.setData({preferences:null,notices:[],noticeTotal:0,hasPrev:false,hasNext:false});handleSessionFailure(p,s,e);}}
   finally{if(live(p,s,n)&&s.session===session){s.actionBusy=false;p.setData({busy:false});}}
  },
  async markNoticeRead(e){
   const p=this,s=states.get(p),session=active(p,s),id=noticeId(dataOf(e).id);
   if(!session||!id||s.authBusy||s.readBusy||s.actionBusy||!p.data.preferences||!p.data.preferences.internal_enabled||!p.data.notices.some(x=>x.id===id&&x.status==='unread'))return;
   const n=s.epoch;s.actionBusy=true;p.setData({busy:true,error:''});
   try{
    const updated=parseNotice((await requestCurrent(p,s,n,session,'readNotice',{id,body:{confirm:true}})).data);
    if(updated.id!==id||updated.status!=='read')throw Error('notice mismatch');
    if(current(p,s,n,session))p.setData({notices:p.data.notices.map(x=>x.id===id?updated:x)});
   }catch(e){if(live(p,s,n)&&s.session===session){p.setData({notices:[],noticeTotal:0,hasPrev:false,hasNext:false});handleSessionFailure(p,s,e);}}
   finally{if(live(p,s,n)&&s.session===session){s.actionBusy=false;p.setData({busy:false});}}
  },
  async logout(){
   const p=this,s=states.get(p),session=active(p,s);if(!session)return;
   // Local revocation is immediate even if the connection fails. A late
   // response for this old token cannot wipe or disclose a newer session.
   clear(p,s,'已退出本机家长会话。');const n=s.epoch;
   try{const r=await s.api.request('logout',{token:session.session_token});if(live(p,s,n)&&r.ok!==true)p.setData({error:'已退出本机；服务端退出结果未核对，请联系机构核对授权。'});}
   catch(e){if(live(p,s,n)&&![401,403].includes(e&&e.status))p.setData({error:'已退出本机；服务端退出未确认，原会话可能有效至到期。必要时请联系机构撤销授权。'});}
  }
 };
}
if(typeof Page==='function')Page(createGuardianPage({wxApi:wx,apiOrigin:config.apiOrigin}));
module.exports={createGuardianPage};
