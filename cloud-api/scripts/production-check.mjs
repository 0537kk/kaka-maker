#!/usr/bin/env node
// Static, non-mutating deployment preflight. Deliberately does not import db,
// app/bootstrap/seed, open SQLite, read an env file, fetch, or start anything.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {isBuiltin} from 'node:module';
import {fileURLToPath} from 'node:url';
import {trustedProxyConfig} from '../src/ops-config.js';
import {isUnsafeProductionPassword} from '../src/demo-credentials.js';

const rootDefault=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const DEV_SECRET='kaka-dev-secret-change-in-production';
const unsafeText=/[\u0000-\u001f\u007f-\u009f\p{Cs}]/u;
const placeholder=/^(?:change[-_ ]?me|replace[-_ ]?me|fill[-_ ]?me|your[-_ ]|example[-_ ]|placeholder|todo[-_ ])/i;
const isPrivate=st=>(st.mode&0o077)===0;
const owned=st=>typeof process.geteuid!=='function'||st.uid===process.geteuid();
const absolute=p=>typeof p==='string'&&p.length>0&&p.length<=4096&&path.isAbsolute(p)&&!unsafeText.test(p)&&!p.split(path.sep).includes('..');
const strong=v=>typeof v==='string'&&v.length>=32&&v.length<=4096&&Buffer.byteLength(v,'utf8')>=32&&v.trim()===v&&!unsafeText.test(v)&&v!==DEV_SECRET&&!placeholder.test(v)&&new Set(v).size>=8;
function safeStat(p){
 if(!absolute(p))return {invalid:true};
 const resolved=path.resolve(p),base=path.parse(resolved).root;
 let cursor=base;
 const parts=path.relative(base,resolved).split(path.sep).filter(Boolean);
 try{
  let st=fs.lstatSync(base);if(!st.isDirectory()||st.isSymbolicLink())return {invalid:true};
  for(let i=0;i<parts.length;i++){
   cursor=path.join(cursor,parts[i]);
   try{st=fs.lstatSync(cursor);}catch(e){return e.code==='ENOENT'&&i===parts.length-1?{missing:true,path:resolved}:{invalid:true};}
   if(st.isSymbolicLink()||i<parts.length-1&&!st.isDirectory())return {invalid:true};
  }
  return {path:resolved,st};
 }catch{return {invalid:true};}
}
function canAccess(p,mode){try{fs.accessSync(p,mode);return true;}catch{return false;}}
function sameStat(a,b){return a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs&&a.nlink===b.nlink&&a.mode===b.mode;}
function readPrefix(info,max){
 if(!info?.st?.isFile()||info.st.nlink!==1)return null;
 let fd,buf;
 try{
  fd=fs.openSync(info.path,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  const before=fs.fstatSync(fd);if(!before.isFile()||!sameStat(info.st,before))return null;
  const size=Math.min(max,before.size);
  buf=Buffer.alloc(size);let offset=0;
  while(offset<size){const n=fs.readSync(fd,buf,offset,size-offset,offset);if(n===0){buf.fill(0);return null;}offset+=n;}
  const after=fs.fstatSync(fd);if(!sameStat(before,after)){buf.fill(0);return null;}
  return buf;
 }catch{buf?.fill(0);return null;}finally{if(fd!==undefined)try{fs.closeSync(fd);}catch{/* no write */}}
}
function validHeader(info){
 if(info.st.size<100)return false;
 const b=readPrefix(info,100);
 if(!b||b.length!==100)return false;
 try{
  if(!b.subarray(0,16).equals(Buffer.from('SQLite format 3\0','utf8')))return false;
  const raw=b.readUInt16BE(16),size=raw===1?65536:raw;
  return size>=512&&size<=65536&&(size&(size-1))===0&&info.st.size>=size&&info.st.size%size===0&&[1,2].includes(b[18])&&[1,2].includes(b[19]);
 }finally{b.fill(0);}
}
function safeHost(host){
 if(typeof host!=='string'||!net.isIP(host))return false;
 if(net.isIP(host)===4){
  const [a,b]=host.split('.').map(Number);
  return a===127||a===10||a===172&&b>=16&&b<=31||a===192&&b===168;
 }
 try{const canonical=new URL('http://['+host+']').hostname;return canonical==='[::1]'||/^\[f[cd][0-9a-f]{2}:/i.test(canonical);}catch{return false;}
}
function loopback(host){return /^127\./.test(host)||net.isIP(host)===6&&new URL('http://['+host+']').hostname==='[::1]';}
const inRoot=(base,p)=>{const rel=path.relative(base,p);return rel!==''&&!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep);};
function bootstrapOk(env){
 const phone=env.KAKA_BOOTSTRAP_ADMIN_PHONE,password=env.KAKA_BOOTSTRAP_ADMIN_PASSWORD,name=env.KAKA_BOOTSTRAP_ADMIN_NAME;
 return typeof phone==='string'&&/^1\d{10}$/.test(phone)&&typeof password==='string'&&password.length>=12&&password.length<=128&&
  /[A-Za-z]/.test(password)&&/\d/.test(password)&&/[^A-Za-z0-9\s]/.test(password)&&password.trim()===password&&!unsafeText.test(password)&&
  !/^(?:password|weak[-_ ]?password|qwerty|admin[-_ ]?password|123456|kaka123456)/i.test(password)&&!placeholder.test(password)&&!isUnsafeProductionPassword(password)&&new Set(password).size>=8&&!password.includes(phone)&&
  password!==env.KAKA_JWT_SECRET&&(name===undefined||typeof name==='string'&&name.trim().length>0&&name.trim().length<=100&&!unsafeText.test(name));
}
function aiFileValid(info){
 if(!info?.st?.isFile()||info.st.nlink!==1||!isPrivate(info.st)||!owned(info.st)||info.st.size<64||info.st.size>66)return false;
 const b=readPrefix(info,66);if(!b)return false;
 try{return /^[0-9a-fA-F]{64}(?:\r?\n)?$/.test(b.toString('ascii'))&&b.every(v=>v<128);}finally{b.fill(0);}
}
const visible=v=>typeof v==='string'&&v.length>=8&&v.length<=256&&/^[\x21-\x7e]+$/.test(v);
function smsConfigShape(e){
 const a=e.KAKA_SMS_SECRET_ID,b=e.KAKA_SMS_SECRET_KEY,app=e.KAKA_SMS_SDK_APP_ID,region=e.KAKA_SMS_REGION,sign=e.KAKA_SMS_SIGN_NAME,reset=e.KAKA_SMS_RESET_TEMPLATE_ID,bind=e.KAKA_SMS_BIND_TEMPLATE_ID,otp=e.KAKA_SMS_OTP_SECRET;
 return visible(a)&&visible(b)&&/^\d{5,20}$/.test(app||'')&&/^[a-z]{2}-[a-z][a-z0-9-]{1,30}$/.test(region||'')&&typeof sign==='string'&&sign.trim().length>0&&sign.length<=80&&!unsafeText.test(sign)&&/^\d{1,20}$/.test(reset||'')&&/^\d{1,20}$/.test(bind||'')&&reset!==bind&&strong(otp)&&otp.length<=1024&&otp!==b&&otp!==e.KAKA_JWT_SECRET&&otp!==e.KAKA_AI_ENC_KEY;
}
function pemHeader(p,privateKey){
 const info=safeStat(p);
 if(!info.st?.isFile()||info.st.nlink!==1||info.st.size<32||info.st.size>65536||privateKey&&(!isPrivate(info.st)||!owned(info.st)))return false;
 const b=readPrefix(info,128);if(!b)return false;
 try{return (privateKey?/^-----BEGIN (?:RSA )?PRIVATE KEY-----\r?\n/:/^-----BEGIN (?:RSA )?PUBLIC KEY-----\r?\n/).test(b.toString('ascii'));}finally{b.fill(0);}
}
function wechatConfigShape(e){
 const a=e.KAKA_WXPAY_APPID,m=e.KAKA_WXPAY_MCHID,s=e.KAKA_WXPAY_MERCHANT_SERIAL,p=e.KAKA_WXPAY_PLATFORM_KEY_ID,k=e.KAKA_WXPAY_API_V3_KEY,n=e.KAKA_WXPAY_NOTIFY_URL;
 if(!/^wx[A-Za-z0-9]{16,30}$/.test(a||'')||!/^\d{6,32}$/.test(m||'')||!/^\p{ASCII_Hex_Digit}{16,64}$/u.test(s||'')||!/^PUB_KEY_ID_\d{1,52}$/.test(p||'')||typeof k!=='string'||Buffer.byteLength(k,'utf8')!==32||unsafeText.test(k)||typeof n!=='string'||n.length>255||/[\s\\]/.test(n))return false;
 try{
  const u=new URL(n);if(u.protocol!=='https:'||!u.hostname||u.username||u.password||u.search||u.hash||u.pathname!=='/api/payments/wechat/notify')return false;
 }catch{return false;}
 // Header and permissions only. No private key export, signature or provider
 // request; a complete shape is explicitly unverified, never 'ready'.
 return pemHeader(e.KAKA_WXPAY_MERCHANT_PRIVATE_KEY_FILE,true)&&pemHeader(e.KAKA_WXPAY_PLATFORM_PUBLIC_KEY_FILE,false);
}

export function checkProductionConfig({env=process.env,repoRoot=rootDefault,platform=process.platform,nodeVersion=process.versions.node,sqliteBuiltin=isBuiltin('node:sqlite'),allowInitialBootstrap=false}={}){
 const checks=[],integrations={ai_key:'not_ready',sms:'disabled',wechat_payment:'disabled',wechat_refunds:'disabled',guardian:'disabled',wechat_subscription:'not_connected'};
 const emit=(id,status,code,message)=>checks.push({id,status,code,message});
 const pass=(id,code,message)=>emit(id,'pass',code,message),warn=(id,code,message)=>emit(id,'warn',code,message),error=(id,code,message)=>emit(id,'error',code,message);
 if(env.NODE_ENV==='production')pass('environment','production_mode_ok','生产模式已显式开启。');else error('environment','production_mode_required','必须显式使用生产模式；禁止演示数据初始化。');
 const parts=/^(\d+)\.(\d+)\.(\d+)$/.exec(String(nodeVersion||''));
 if(parts&&sqliteBuiltin&&(Number(parts[1])>22||Number(parts[1])===22&&Number(parts[2])>=17))pass('runtime','node_supported','当前 Node 版本与内置 SQLite 模块满足预检要求。');else error('runtime','node_unsupported','请使用受支持的 Node LTS，最低 Node 22.17 且包含内置 SQLite 模块。');
 if(['darwin','linux'].includes(platform))pass('platform','platform_supported','当前系统支持本预检的私有文件权限检查。');else error('platform','platform_not_verified','当前生产预检仅核验 macOS/Linux 的文件权限。');
 if(strong(env.KAKA_JWT_SECRET))pass('jwt','jwt_secret_ok','已明确设置非默认长会话密钥。');else error('jwt','jwt_secret_invalid','请独立配置至少 32 字符的随机会话密钥，不能使用默认值或占位符。');
 if(env.KAKA_AUTH_MFA_KEY!==undefined&&env.KAKA_AUTH_MFA_KEY!==''){
  const mfa=env.KAKA_AUTH_MFA_KEY;
  if(strong(mfa)&&mfa.length<=1024&&![env.KAKA_JWT_SECRET,env.KAKA_AI_ENC_KEY,env.KAKA_GUARDIAN_RATE_SECRET,env.KAKA_SMS_OTP_SECRET,env.KAKA_WXPAY_API_V3_KEY].includes(mfa))pass('mfa','mfa_secret_ok','管理员多因素认证密钥配置形态有效。');
  else error('mfa','mfa_secret_invalid','管理员多因素认证需要独立的随机长密钥，且不得与其他服务密钥复用。');
 }
 const data=safeStat(env.KAKA_DATA_DIR),dirOK=data.st?.isDirectory()&&owned(data.st)&&isPrivate(data.st)&&canAccess(data.path,fs.constants.R_OK|fs.constants.W_OK|fs.constants.X_OK);
 if(!data.st?.isDirectory())error('data','data_dir_invalid','必须明确指定已存在的绝对数据目录，不接受符号链接或无效路径。');
 else if(!dirOK)error('data','data_dir_permissions','数据目录必须由运行账号拥有、保持私有权限并可读写。');
 else pass('data','data_dir_ok','私有数据目录存在，权限符合预检要求。');
 if(dirOK){
  const cloud=safeStat(path.join(data.path,'cloud'));
  if(!cloud.missing&&(!cloud.st?.isDirectory()||!owned(cloud.st)||!canAccess(cloud.path,fs.constants.R_OK|fs.constants.W_OK|fs.constants.X_OK)))error('cloud','cloud_dir_invalid','现有作品文件目录不安全或不可访问。');
  else if(cloud.missing)warn('cloud','cloud_dir_not_created','作品文件目录尚不存在；预检不会创建，正式受控启动时由服务处理。');
  else pass('cloud','cloud_dir_ok','已存在的作品文件目录可访问。');
 }
 const dbConfigured=env.KAKA_DB!==undefined&&env.KAKA_DB!=='';
 if(dirOK){
  const dbName=dbConfigured?env.KAKA_DB:path.join(data.path,'kaka.sqlite'),info=safeStat(dbName);
  if(info.invalid)error('database','db_path_invalid','数据库必须使用不含链接的绝对普通文件路径。');
  else{
   const parent=safeStat(path.dirname(info.path));
   const protectedByData=inRoot(data.path,info.path);
   if(!parent.st?.isDirectory()||!owned(parent.st)||!canAccess(parent.path,fs.constants.R_OK|fs.constants.W_OK|fs.constants.X_OK)||!protectedByData&&!isPrivate(parent.st))error('database','db_parent_permissions','数据库父目录不可用；数据目录外的数据库必须另有私有权限。');
   else if(info.missing){
    if(!allowInitialBootstrap)error('database','db_missing','数据库不存在。仅明确确认全新部署后才可使用首次初始化预检选项。');
    else if(!bootstrapOk(env))error('bootstrap','bootstrap_invalid','首次初始化需合法管理员手机号、强初始密码及有效配置；请通过私有部署环境填写。');
    else pass('bootstrap','initial_bootstrap_confirmed','已明确选择全新部署且初始管理员配置通过格式检查；尚未创建数据库或账号。');
   }else if(!info.st.isFile()||info.st.nlink!==1)error('database','db_path_invalid','数据库必须为普通单链接文件，不接受目录或链接。');
   else if(!owned(info.st)||!canAccess(info.path,fs.constants.R_OK|fs.constants.W_OK)||!protectedByData&&!isPrivate(info.st))error('database','db_permissions','数据库必须由运行账号拥有并可读写；数据目录外的数据库文件必须私有。');
   else if(!validHeader(info))error('database','db_header_invalid','数据库文件头不符合 SQLite 基本格式；未打开数据库或尝试修复。');
   else if(allowInitialBootstrap)error('bootstrap','bootstrap_existing_db','现有数据库不可使用首次初始化预检选项；请按恢复或正常启动流程操作。');
   else{
    pass('database','db_header_ok','现有数据库基本文件头符合 SQLite 格式；未检查业务数据或执行迁移。');
    if(!isPrivate(info.st))warn('database_security','db_file_mode_advice','数据库处于私有数据目录中，仍建议文件自身使用私有权限。');
    if(env.KAKA_BOOTSTRAP_ADMIN_PHONE||env.KAKA_BOOTSTRAP_ADMIN_PASSWORD)warn('bootstrap','bootstrap_values_present','现有数据库不需要初始管理员凭据；请从部署环境安全移除。');
   }
  }
 }else error('database','db_not_checked','数据目录未通过预检，未读取数据库。');
 const host=env.HOST===undefined||env.HOST===''?'127.0.0.1':env.HOST;
 if(!safeHost(host))error('listen_host','listen_host_unsafe','后端应只监听明确的回环或受控私网 IP；禁止通配、公网或任意主机名。');
 else if(loopback(host))pass('listen_host','listen_host_private','后端监听回环地址，适合独立 HTTPS 反向代理。');
 else warn('listen_host','listen_host_firewall_required','后端监听私网地址；必须由部署者验证只有受信反向代理可以访问。');
 const port=env.PORT===undefined||env.PORT===''?'8787':env.PORT;
 if(typeof port!=='string'||!/^[1-9]\d{0,4}$/.test(port)||Number(port)>65535)error('listen_port','listen_port_invalid','服务端口应为合法且明确的整数端口。');
 else if(Number(port)<1024)warn('listen_port','listen_port_privileged','建议由反向代理监听公开服务端口，后端以非特权账号监听高位端口。');
 else pass('listen_port','listen_port_ok','监听端口格式有效，未探测或占用端口。');
 try{
  const proxy=trustedProxyConfig(env);
  if(Array.isArray(proxy)&&proxy.length)pass('proxy','trusted_proxy_explicit','转发头只信任显式 IP/CIDR；仍需部署者验证反代及防火墙。');
  else if(proxy===false)warn('proxy','trusted_proxy_not_configured','未信任转发头；如 TLS 在反代终止，需明确配置实际可信代理，私密 HTTPS 路由否则不可用。');
  else error('proxy','invalid_trusted_proxy_config','生产不能信任任意请求代理；需明确配置可信 IP/CIDR。');
 }catch{error('proxy','invalid_trusted_proxy_config','可信代理配置无效；请使用明确的 IP/CIDR，不允许无范围的代理信任。');}
 const web=safeStat(path.join(repoRoot,'admin-web','dist','index.html'));
 if(web.st?.isFile()&&canAccess(web.path,fs.constants.R_OK))pass('web','admin_web_ok','管理后台入口文件存在并可读取。');else error('web','admin_web_missing','管理后台尚未构建或入口文件不可读取；请先从可信源码完成构建。');
 const envKey=env.KAKA_AI_ENC_KEY,fileKey=env.KAKA_AI_ENC_KEY_FILE;
 if(envKey){
  if(fileKey||!strong(envKey)||envKey===env.KAKA_JWT_SECRET||envKey===env.KAKA_GUARDIAN_RATE_SECRET){integrations.ai_key='not_ready';error('ai_key','ai_key_invalid','仅选择一种独立且强的 AI 加密密钥配置；不可与会话或家长密钥复用。');}
  else{integrations.ai_key='configured_unverified';pass('ai_key','ai_key_configured_unverified','已提供有效格式的独立 AI 加密密钥；未验证任何模型服务。');}
 }else if(fileKey||dirOK){
  const ai=safeStat(fileKey||path.join(data.path,'.ai-secret.key'));
  if(!fileKey&&ai.missing)warn('ai_key','ai_key_not_ready','未提供 AI 加密密钥。外部模型可保持关闭；预检不会生成或保存密钥。');
  else if(!aiFileValid(ai))error('ai_key','ai_key_file_invalid','AI 加密密钥文件须是绝对、无链接的私有正规文件，内容为 32 字节十六进制密钥。');
  else{integrations.ai_key='configured_unverified';pass('ai_key','ai_key_configured_unverified','AI 加密密钥文件格式和权限通过检查；未验证任何模型服务。');}
 }else warn('ai_key','ai_key_not_ready','未能核实 AI 加密密钥；未读取不可信数据目录中的文件。');
 const smsMode=env.KAKA_SMS_MODE||'disabled';
 if(smsMode==='disabled')pass('sms','sms_disabled','短信通道关闭。');
 else if(smsMode==='dev'||smsMode!=='tencent'){integrations.sms='not_ready';error('sms','sms_mode_invalid','生产不允许开发短信演示或未知短信模式。');}
 else{
  integrations.sms=smsConfigShape(env)?'configured_unverified':'not_ready';
  (integrations.sms==='not_ready'?error:warn)('sms',integrations.sms==='not_ready'?'sms_not_ready':'sms_configured_unverified',integrations.sms==='not_ready'?'短信配置不完整或格式不符合要求；未启用或验证发送。':'短信配置通过静态格式检查；没有请求供应商或发送短信。');
 }
 const payMode=env.KAKA_PAYMENT_MODE||'disabled';
 if(payMode==='disabled')pass('wechat_payment','payment_disabled','微信支付通道关闭。');
 else if(payMode==='dev'||payMode!=='wechat'){integrations.wechat_payment='not_ready';error('wechat_payment','payment_mode_invalid','生产不允许模拟支付或未知支付模式。');}
 else{
  integrations.wechat_payment=wechatConfigShape(env)?'configured_unverified':'not_ready';
  (integrations.wechat_payment==='not_ready'?error:warn)('wechat_payment',integrations.wechat_payment==='not_ready'?'payment_not_ready':'payment_configured_unverified',integrations.wechat_payment==='not_ready'?'微信支付配置不完整或格式/文件权限未通过；未验证支付。':'微信支付配置通过初步格式检查；未签单、请求微信或验真实回调。');
 }
 if(env.KAKA_WXPAY_REFUNDS_ENABLED==='true'){
  integrations.wechat_refunds=integrations.wechat_payment==='configured_unverified'?'configured_unverified':'not_ready';
  (integrations.wechat_refunds==='not_ready'?error:warn)('wechat_refunds',integrations.wechat_refunds==='not_ready'?'refunds_not_ready':'refunds_configured_unverified','退款申请配置尚未实测；应完成独立受控验收后再启用。');
 }else if(env.KAKA_WXPAY_REFUNDS_ENABLED!==undefined&&!['','false'].includes(env.KAKA_WXPAY_REFUNDS_ENABLED)){integrations.wechat_refunds='not_ready';error('wechat_refunds','refunds_not_ready','退款开关不是认可的布尔配置。');}
 const guardianMode=env.KAKA_GUARDIAN_ENABLED||'false';
 if(guardianMode==='false')pass('guardian','guardian_disabled','家长授权通道关闭。');
 else if(guardianMode!=='true'){integrations.guardian='not_ready';error('guardian','guardian_mode_invalid','家长通道应明确启用或关闭。');}
 else{
  const g=env.KAKA_GUARDIAN_RATE_SECRET;
  integrations.guardian=strong(g)&&g.length<=1024&&g!==env.KAKA_JWT_SECRET&&g!==env.KAKA_AI_ENC_KEY?'configured_unverified':'not_ready';
  (integrations.guardian==='not_ready'?error:warn)('guardian',integrations.guardian==='not_ready'?'guardian_not_ready':'guardian_configured_unverified',integrations.guardian==='not_ready'?'家长通道缺少独立有效的安全限流密钥。':'家长限流密钥格式通过；未验证实际登录、授权或 HTTPS。');
 }
 warn('wechat_subscription','wechat_subscription_not_connected','微信订阅消息仍未接通正式渠道，不会外发。');
 return {ok:!checks.some(c=>c.status==='error'),schema_version:1,kind:'production_preflight',checks,integrations};
}
function cli(){
 const args=process.argv.slice(2);
 let exit=0,result;
 if(args.length>1||args.length===1&&args[0]!=='--allow-initial-bootstrap'){
  result={ok:false,schema_version:1,kind:'production_preflight',checks:[{id:'arguments',status:'error',code:'invalid_arguments',message:'仅允许无参数运行，或明确选择首次初始化预检选项。'}],integrations:{}};exit=2;
 }else{
  try{result=checkProductionConfig({allowInitialBootstrap:args.length===1});exit=result.ok?0:1;}
  catch{result={ok:false,schema_version:1,kind:'production_preflight',checks:[{id:'preflight',status:'error',code:'preflight_failed',message:'预检未完成，请检查配置和权限；未尝试部署或修复。'}],integrations:{}};exit=1;}
 }
 process.stdout.write(JSON.stringify(result)+'\n');process.exitCode=exit;
}
let direct=false;try{direct=Boolean(process.argv[1]&&fs.realpathSync(process.argv[1])===fileURLToPath(import.meta.url));}catch{/* import only */}
if(direct)cli();
