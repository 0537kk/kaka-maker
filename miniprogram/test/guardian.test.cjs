const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const {validApiOrigin,createGuardianApi,parseWechatStatus}=require('../lib/guardian-api');
const {createGuardianPage}=require('../pages/guardian/index');
const config=require('../config');
const ORIGIN='https://guardian.example.com'; // mock transport only; never contacted
const SCOPE='learning_summary';
const MSG='学习摘要可查看，请登录家长摘要核对。';
const TOKEN=crypto.randomBytes(32).toString('base64url'),TOKEN2=crypto.randomBytes(32).toString('base64url'),INVITE=crypto.randomBytes(32).toString('base64url');
const LOGIN='abcd0123abcd0123abcd0123',PWD='Synthetic-password-2027';
const NOW=Date.UTC(2026,11,29,9,0,0),iso=n=>new Date(n).toISOString();
const session=(token=TOKEN,student_name='合成学员甲')=>({login_id:LOGIN,session_token:token,expires_at:iso(NOW+8*3600000),relationship:'parent',scope:SCOPE,student_name});
const me=s=>({student_name:s.student_name,relationship:s.relationship,scope:SCOPE,expires_at:s.expires_at});
const summary=s=>({student_name:s.student_name,scope:SCOPE,period_days:90,period_start:iso(NOW-90*86400000),period_end:iso(NOW),attendance:{attended_count:3,private:'never display'},assignments:{received_count:4,submitted_count:1,reviewed_count:2,returned_count:1,not_submitted_count:0},private:'never display'});
const prefs=(v=true)=>({internal_enabled:v,org_enabled:true,wechat_available:false});
const wechat={mode:'not_connected',available:false,reason:'provider_contract_not_verified'};
const notice=(status='unread')=>({id:7,status,message:MSG,created_at:iso(NOW-1000),read_at:status==='read'?iso(NOW):null,private:'never display'});
const noticeList=(v=true)=>({data:v?[notice()]:[],total:v?1:0,page:1,page_size:20});
function mockWx({sdk='3.10.0',platform='ios',redirectCapability=true,handler}={}){
 const calls=[],tasks=[],pending=[];let systemCalls=0,forbidden=0;
 const api={getAppBaseInfo(){systemCalls++;return {SDKVersion:sdk};},getDeviceInfo(){systemCalls++;return {platform};},canIUse(x){systemCalls++;return redirectCapability&&x==='request.object.redirect.manual';},
  request(options){calls.push(options);const task={aborted:false,headers:null,abort(){this.aborted=true;options.fail({errMsg:'aborted'});},onHeadersReceived(cb){this.headers=cb;}};tasks.push(task);
   queueMicrotask(()=>{const input=handler?.(options,task);if(input==='hold'){pending.push({options,task});return;}if(input==='redirect'){task.headers?.({statusCode:302,header:{Location:'https://untrusted.invalid/steal'}});return;}
    if(input?.error){options.fail({errMsg:'private provider error '+TOKEN});return;}
    options.success({statusCode:input?.status??200,header:{'Content-Type':'application/json; charset=utf-8',...(input?.headers||{})},data:input?.body??{data:{mode:'enabled',available:true}}});});return task;},
  login(){forbidden++;throw Error('no WeChat login');},requestSubscribeMessage(){forbidden++;throw Error('no subscription');},setStorage(){forbidden++;throw Error('no persistence');},setStorageSync(){forbidden++;throw Error('no persistence');},getStorageSync(){forbidden++;throw Error('no persistence');},getStorage(){forbidden++;throw Error('no persistence');},
 };
 return {api,calls,tasks,pending,systemCalls:()=>systemCalls,forbidden:()=>forbidden};
}
function fakeTimers(){let seq=0;const scheduled=new Map();return {setTimeout(fn){const id=++seq;scheduled.set(id,{fn,type:'timeout'});return id;},clearTimeout(id){scheduled.delete(id);},setInterval(fn){const id=++seq;scheduled.set(id,{fn,type:'interval'});return id;},clearInterval(id){scheduled.delete(id);},fire(type){for(const [id,t] of [...scheduled])if(t.type===type&&scheduled.has(id)){if(type==='timeout')scheduled.delete(id);t.fn();}},size:()=>scheduled.size};}
function pageFixture(mock,{origin=ORIGIN,now=()=>NOW}={}){
 const timers=fakeTimers(),def=createGuardianPage({wxApi:mock.api,apiOrigin:origin,now,timers});
 const p={...def,data:JSON.parse(JSON.stringify(def.data)),setData(patch){Object.assign(this.data,patch);}};
 return {p,timers};
}
function responder({getSession=()=>session(),getPrefs=()=>prefs(),getNoticeList=()=>noticeList(),getSummary,extra}={}){
 return (o,t)=>{
  const route=o.url.slice(ORIGIN.length);const modified=extra?.(o,t,route);if(modified!==undefined)return modified;
  if(route==='/api/guardian/status')return {body:{data:{mode:'enabled',available:true}}};
  if(route==='/api/guardian/login'||route==='/api/guardian/claim')return {status:route.endsWith('claim')?201:200,body:{data:getSession()}};
  if(route==='/api/guardian/me')return {body:{data:me(getSession())}};
  if(route==='/api/guardian/summary')return {body:{data:getSummary?getSummary():summary(getSession())}};
  if(route==='/api/guardian/notices/preferences')return {body:{data:getPrefs()}};
  if(route.startsWith('/api/guardian/notices?'))return {body:getNoticeList()};
  if(route==='/api/guardian/wechat/status')return {body:{data:wechat}};
  if(route==='/api/guardian/notices/7/read')return {body:{data:notice('read')}};
  if(route==='/api/guardian/logout')return {body:{ok:true}};
  throw Error('mock received non-allowlisted path '+route);
 };
}
const input=value=>({detail:{value}}),dataset=value=>({currentTarget:{dataset:value}}),tick=()=>new Promise(resolve=>setImmediate(resolve));
async function login(p){p.setLoginId(input(LOGIN));p.setPassword(input(PWD));await p.submit();}
function assertNoSecrets(p){const shown=JSON.stringify(p.data);for(const s of [TOKEN,TOKEN2,INVITE,PWD])assert.ok(!shown.includes(s));}

test('default build and invalid origins disable all network and disregard launch/scanned host and invite values',async()=>{
 assert.equal(config.apiOrigin,'');assert.equal(validApiOrigin(''),null);
 for(const bad of [null,'http://guardian.example.com','https://127.0.0.1','https://localhost','https://foo.local','https://guardian.example.com/','https://guardian.example.com:444','https://a.example.com/api','https://user@guardian.example.com','https://guardian.example.com?x=1','https://guardian.example.com#x','https://guardian.example.com\\evil','https://evil..com','https://GUARDIAN.example.com','https://guardían.example.com','https://guardian.example.com\n'])assert.equal(validApiOrigin(bad),null,bad);
 assert.equal(validApiOrigin(ORIGIN),ORIGIN);
 const mock=mockWx(),{p}=pageFixture(mock,{origin:config.apiOrigin});await p.onLoad({apiOrigin:ORIGIN,url:ORIGIN,invite_code:INVITE});await p.onShow();await login(p);
 assert.equal(p.data.configured,false);assert.equal(p.data.available,false);assert.equal(p.data.wechatAvailable,false);assert.equal(mock.calls.length,0);assert.equal(mock.systemCalls(),0);assert.equal(mock.forbidden(),0);assertNoSecrets(p);p.onUnload();
});

test('clients without proven redirect interception cannot log in or send requests',async()=>{
 for(const opts of [{sdk:'3.2.1'},{platform:'windows'},{platform:'mac'},{redirectCapability:false},{sdk:'invalid'}]){
  const mock=mockWx(opts),api=createGuardianApi(mock.api,ORIGIN);assert.equal(api.ready,false);await assert.rejects(api.request('status'));assert.equal(mock.calls.length,0);
 }
});

test('native requests allowlist fixed HTTPS guardian paths, canonical Guardian credentials and bounded parameters, reject redirects without follow',async()=>{
 const mock=mockWx({handler:o=>o.url.endsWith('/status')?'redirect':{body:{data:{}}}}),api=createGuardianApi(mock.api,ORIGIN);assert.equal(api.ready,true);
 await assert.rejects(api.request('status'),e=>e.code==='guardian_redirect');
 assert.equal(mock.calls.length,1);assert.equal(mock.tasks[0].aborted,true);
 for(const [action,args] of [['/api/org/users',{}],['bindWechat',{}],['subscribe',{}],['send',{}],['status',{token:TOKEN}],['me',{token:'Bearer '+TOKEN}],['me',{token:TOKEN,url:'https://untrusted.invalid'}],['notices',{token:TOKEN,page:'1&student_id=7'}],['readNotice',{token:TOKEN,id:'7/../../users',body:{confirm:true}}],['login',{body:{login_id:LOGIN,password:PWD,org_id:1}}],['setPreferences',{token:TOKEN,body:{internal_enabled:true,confirm:true,openid:'fake'}}]])await assert.rejects(api.request(action,args));
 assert.equal(mock.calls.length,1);
 await api.request('login',{body:{login_id:LOGIN,password:PWD}});await api.request('notices',{token:TOKEN,page:2});await api.request('readNotice',{token:TOKEN,id:7,body:{confirm:true}});
 const [anon,list,read]=mock.calls.slice(1);assert.equal(anon.url,ORIGIN+'/api/guardian/login');assert.equal(anon.header.Authorization,undefined);assert.deepEqual(anon.data,{login_id:LOGIN,password:PWD});
 assert.equal(list.url,ORIGIN+'/api/guardian/notices?page=2&page_size=20');assert.equal(list.header.Authorization,'Guardian '+TOKEN);assert.equal(read.url,ORIGIN+'/api/guardian/notices/7/read');assert.deepEqual(read.data,{confirm:true});
 for(const o of mock.calls){assert.equal(o.redirect,'manual');assert.equal(o.enableCache,false);assert.equal(o.timeout,10000);assert.equal(o.url.startsWith(ORIGIN+'/api/guardian/'),true);assert.ok(!JSON.stringify(o.header).includes('Bearer '));assert.ok(!o.url.includes(PWD)&&!o.url.includes(TOKEN));}
 assert.equal(mock.forbidden(),0);assert.deepEqual(parseWechatStatus(wechat),wechat);assert.throws(()=>parseWechatStatus({mode:'connected',available:true}));
});

test('page uses real guardian contracts for login, current identity, summary, internal notices and explicit preferences/read actions; no WeChat operations',async()=>{
 let internal=true;const mock=mockWx({handler:responder({getPrefs:()=>prefs(internal),getNoticeList:()=>noticeList(internal),extra:o=>{if(o.method==='PUT'){internal=o.data.internal_enabled;return {body:{data:prefs(internal)}};}}})}),{p,timers}=pageFixture(mock);
 await p.onLoad({apiOrigin:'https://untrusted.invalid',invite_code:INVITE});await p.onShow();assert.equal(p.data.available,true);await login(p);
 assert.equal(p.data.loggedIn,true);assert.equal(p.data.summary.student_name,'合成学员甲');assert.equal(p.data.summary.attendance.attended_count,3);assert.equal(p.data.summary.assignments.reviewed_count,2);assert.equal(p.data.notices[0].message,MSG);assert.equal(p.data.wechatAvailable,false);assert.ok(!JSON.stringify(p.data).includes('never display'));assertNoSecrets(p);
 const before=mock.calls.length;p.beginPreference(dataset({action:'disable'}));assert.equal(mock.calls.length,before);assert.equal(p.data.prefConfirm,'disable');p.cancelPreference();assert.equal(mock.calls.length,before);
 await p.markNoticeRead(dataset({id:'999'}));assert.equal(mock.calls.length,before);await p.markNoticeRead(dataset({id:'7'}));assert.equal(p.data.notices[0].status,'read');
 p.beginPreference(dataset({action:'disable'}));await p.confirmPreference();assert.equal(p.data.preferences.internal_enabled,false);assert.deepEqual(p.data.notices,[]);
 assert.equal(mock.calls.filter(x=>x.method==='PUT').length,1);assert.equal(mock.calls.filter(x=>x.url.endsWith('/notices/7/read')).length,1);
 assert.equal(mock.forbidden(),0);assertNoSecrets(p);await p.logout();assert.equal(p.data.loggedIn,false);assert.equal(p.data.summary,null);assert.deepEqual(p.data.notices,[]);assert.equal(timers.size(),0);assertNoSecrets(p);p.onUnload();
});

test('claim demands same passwords, explicit limited consent; keeps login ID only in memory and clears forms on claim and exit',async()=>{
 const mock=mockWx({handler:responder()}),{p}=pageFixture(mock);await p.onLoad();p.switchToClaim();p.setInviteCode(input(INVITE));p.setPassword(input(PWD));p.setRepeatPassword(input(PWD+'x'));p.setConsent(input(['scope']));await p.submit();assert.equal(mock.calls.filter(x=>x.url.endsWith('/claim')).length,0);
 p.setRepeatPassword(input(PWD));p.setConsent(input([]));await p.submit();assert.equal(mock.calls.filter(x=>x.url.endsWith('/claim')).length,0);
 p.setConsent(input(['scope']));await p.submit();const req=mock.calls.find(x=>x.url.endsWith('/claim'));assert.deepEqual(req.data,{invite_code:INVITE,password:PWD,confirm_scope:true});assert.equal(req.header.Authorization,undefined);
 assert.equal(p.data.newLoginId,LOGIN);assertNoSecrets(p);p.onHide();assert.equal(p.data.newLoginId,'');assert.equal(p.data.loggedIn,false);assertNoSecrets(p);p.onUnload();assert.equal(mock.forbidden(),0);
});

test('revocation, expiration and background discard private view and ignore stale callbacks from previous request',async()=>{
 let mode='normal',now=NOW;const mock=mockWx({handler:responder({extra:(_o,_t,route)=>route.endsWith('/summary')?(mode==='revoked'?{status:401,body:{error:{code:'guardian_auth_failed',message:'private '+TOKEN}}}:mode==='hold'?'hold':undefined):undefined})}),{p,timers}=pageFixture(mock,{now:()=>now});
 await p.onLoad();await login(p);assert.equal(p.data.loggedIn,true);mode='revoked';await p.refresh();assert.equal(p.data.loggedIn,false);assert.equal(p.data.summary,null);assertNoSecrets(p);
 mode='normal';await login(p);assert.equal(p.data.loggedIn,true);mode='hold';const old=p.refresh();await tick();const held=mock.pending.at(-1);assert.ok(held);
 p.onHide();assert.equal(held.task.aborted,true);assert.equal(p.data.loggedIn,false);assert.equal(p.data.summary,null);assert.deepEqual(p.data.notices,[]);assert.equal(timers.size(),0);
 held.options.success({statusCode:200,header:{'Content-Type':'application/json'},data:{data:summary(session())}});await old;assert.equal(p.data.summary,null);
 mode='normal';await p.onShow();await login(p);assert.equal(p.data.loggedIn,true);now=NOW+8*3600000;timers.fire('timeout');assert.equal(p.data.loggedIn,false);assert.equal(p.data.summary,null);assertNoSecrets(p);p.onUnload();
});

test('late logout result cannot replace newly logged-in view; unexpected connected status never activates WeChat',async()=>{
 let token=TOKEN;const mock=mockWx({handler:responder({getSession:()=>session(token,token===TOKEN?'合成学员甲':'合成学员乙'),extra:(_o,_t,route)=>route.endsWith('/logout')?'hold':route.endsWith('/wechat/status')?{body:{data:{mode:'connected',available:true,reason:'forged'}}}:undefined})}),{p}=pageFixture(mock);
 await p.onLoad();await login(p);assert.equal(p.data.wechatAvailable,false);assert.equal(p.data.loggedIn,true);
 const old=p.logout();await tick();const call=mock.pending.at(-1);assert.ok(call);assert.equal(call.options.header.Authorization,'Guardian '+TOKEN);assert.equal(p.data.loggedIn,false);
 token=TOKEN2;await login(p);assert.equal(p.data.loggedIn,true);call.options.success({statusCode:503,header:{'Content-Type':'application/json'},data:{error:{message:'private'}}});await old;
 assert.equal(p.data.loggedIn,true);assert.equal(p.data.wechatAvailable,false);assertNoSecrets(p);assert.equal(mock.forbidden(),0);p.onUnload();
});

test('native scaffold includes one guardian page, no external URL inputs, login/subscribe or persistent credential APIs',()=>{
 const root=path.join(__dirname,'..'),app=JSON.parse(fs.readFileSync(path.join(root,'app.json'),'utf8'));assert.deepEqual(app.pages,['pages/guardian/index']);
 const source=['app.js','config.js','lib/guardian-api.js','pages/guardian/index.js','pages/guardian/index.wxml'].map(x=>fs.readFileSync(path.join(root,x),'utf8')).join('\n');
 assert.doesNotMatch(source,/\b(?:wx|wxApi)\s*\.\s*(?:login|requestSubscribeMessage|setStorage(?:Sync)?|getStorage(?:Sync)?)\s*\(/);assert.doesNotMatch(source,/<web-view\b|open-type=["']share|bindtap=["'](?:subscribe|bindWechat|sendWechat)/);
 assert.match(fs.readFileSync(path.join(root,'pages/guardian/index.wxml'),'utf8'),/正式微信.*未连接/);assert.ok(!source.includes('guardian.example.com'));
});

test('status refresh cannot be stuck by changing claim/login tab, and authenticated status refresh rechecks revocation',async()=>{
 let holdStatus=false,revoked=false;const mock=mockWx({handler:responder({extra:(_o,_t,route)=>route==='/api/guardian/status'&&holdStatus?'hold':route==='/api/guardian/me'&&revoked?{status:401,body:{error:{code:'guardian_auth_failed'}}}:undefined})}),{p}=pageFixture(mock);
 await p.onLoad();assert.equal(p.data.available,true);
 holdStatus=true;const refresh=p.refreshStatus();await tick();const held=mock.pending.at(-1);assert.ok(held);assert.equal(p.data.statusLoading,true);
 p.switchToClaim();assert.equal(p.data.mode,'login','must not cancel status in a way that leaves the security gate in-flight forever');
 held.options.success({statusCode:200,header:{'Content-Type':'application/json'},data:{data:{mode:'enabled',available:true}}});await refresh;
 assert.equal(p.data.statusLoading,false);holdStatus=false;await login(p);assert.equal(p.data.loggedIn,true);revoked=true;
 await p.refreshStatus();assert.equal(p.data.loggedIn,false);assert.equal(p.data.summary,null);assertNoSecrets(p);p.onUnload();
});
