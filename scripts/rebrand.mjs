#!/usr/bin/env node
// Generate a new, verified source-only white-label directory from the authorized
// STAGED Git index. No install/build/seed/start, Git write, fetch or publishing.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {TextDecoder} from 'node:util';
import signedUpdate from '../desktop/electron/signed-update.cjs';
import {validateProfile,selectTrackedFiles,shouldReplaceBrand,brandRules,replaceOnce,validateBrandIcon,rebrandError,
 REQUIRED_SOURCE_FILES,MAX_SOURCE_BYTES,MAX_ICON_BYTES,SYNTHETIC_PHONE,SYNTHETIC_PASSWORD} from './rebrand-policy.mjs';

const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const fail=rebrandError;
const MAX_BLOB=64*1024*1024,MAX_INDEX=16*1024*1024;
const textExt=/\.(?:js|mjs|cjs|jsx|ts|tsx|json|html|css|scss|py|md|yaml|yml|toml|txt|sql|wxml|wxss|svg|plist|example)$/i;
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const json=value=>Buffer.from(JSON.stringify(value,null,2)+'\n','utf8');
const utf8=b=>{try{return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(b);}catch{fail('invalid_source_encoding');}};
const folded=s=>path.resolve(s).normalize('NFC').toLowerCase();
const samePath=(a,b)=>folded(a)===folded(b);
const within=(a,b)=>samePath(a,b)||folded(b).startsWith(folded(a)+path.sep);
const lstat=p=>{try{return fs.lstatSync(p);}catch(e){if(e.code==='ENOENT')return null;throw e;}};
function darwinAlias(p){
 if(process.platform!=='darwin')return p;
 for(const alias of ['/tmp','/var'])if(p===alias||p.startsWith(alias+'/')){
  const real=fs.realpathSync(alias);
  if(real==='/private'+alias&&fs.lstatSync(alias).isSymbolicLink())return real+p.slice(alias.length);
 }
 return p;
}
function physical(p,{file=false}={}){
 const abs=darwinAlias(path.resolve(p)),root=path.parse(abs).root,parts=abs.slice(root.length).split(path.sep).filter(Boolean);
 let cur=root;
 for(let i=0;i<parts.length;i++){
  cur=path.join(cur,parts[i]);const st=fs.lstatSync(cur),last=i===parts.length-1;
  if(st.isSymbolicLink()||(!(last&&file)&&!st.isDirectory())||last&&file&&(!st.isFile()||st.nlink!==1))fail('unsafe_input_path');
 }
 const resolved=fs.realpathSync(abs);
 if(!samePath(abs,resolved))fail('unsafe_input_path');
 return resolved;
}
const sameStat=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.nlink===b.nlink&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
function readLocal(file,max){
 const abs=physical(file,{file:true}),before=fs.lstatSync(abs);
 if(!Number.isSafeInteger(before.size)||before.size<1||before.size>max)fail('source_too_large');
 const fd=fs.openSync(abs,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0));
 try{
  if(!sameStat(before,fs.fstatSync(fd)))fail('input_changed');
  const b=Buffer.alloc(before.size);let at=0;
  while(at<b.length){const n=fs.readSync(fd,b,at,b.length-at,at);if(!n)fail('input_changed');at+=n;}
  if(!sameStat(before,fs.fstatSync(fd))||!sameStat(before,fs.lstatSync(abs)))fail('input_changed');
  return b;
 }finally{fs.closeSync(fd);}
}
function outputTarget(root,v,input){
 const normal=darwinAlias(path.resolve(input||path.join(root,'white-label','out',v.brand.slug)));
 const controlled=path.join(root,'white-label','out',v.brand.slug);
 if(within(normal,root)||within(root,normal)&&!samePath(normal,controlled))fail('source_output_overlap');
 const parent=path.dirname(normal);
 if(samePath(normal,controlled)&&!lstat(parent)){
  const white=physical(path.join(root,'white-label'));
  if(!samePath(white,path.dirname(parent)))fail('unsafe_output_path');
  try{fs.mkdirSync(parent,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
 }
 const actualParent=physical(parent),out=path.join(actualParent,path.basename(normal));
 if(within(out,root)||within(root,out)&&out!==controlled)fail('source_output_overlap');
 if(lstat(out))fail('output_exists');
 return {out,parent:actualParent};
}
function iconInput(profilePath,value,kind,v){
 if(value===null)return null;
 const base=physical(path.dirname(profilePath));
 const full=path.isAbsolute(value)?value:path.resolve(base,value);
 const actual=physical(full,{file:true});
 if(!path.isAbsolute(value)&&!within(base,actual))fail('unsafe_input_path');
 const bytes=readLocal(actual,MAX_ICON_BYTES),meta=validateBrandIcon(bytes,kind,{isDefault:v.isDefault});
 return {target:'desktop/build/icon.'+kind,bytes,meta};
}
function gitRead(root,args,input,maxBuffer=MAX_INDEX){
 const env={PATH:process.env.PATH||'/usr/bin:/bin',LANG:'C',LC_ALL:'C',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',
  GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0',GIT_OPTIONAL_LOCKS:'0',GIT_CONFIG_COUNT:'0',GIT_NO_REPLACE_OBJECTS:'1'};
 // Force local object reads; the protocol allowlist also disallows promisor
 // fetches if a missing object is encountered by an older Git client.
 env.GIT_ALLOW_PROTOCOL='';
 const r=spawnSync('git',['--no-replace-objects','-C',root,...args],{input:input===undefined?undefined:Buffer.from(input),maxBuffer,timeout:120000,windowsHide:true,shell:false,env});
 if(r.error||r.status!==0)fail('git_index_unavailable');
 return r.stdout;
}
function readStaged(root){
 const top=utf8(gitRead(root,['rev-parse','--show-toplevel'])).trim();
 if(!samePath(physical(top),root))fail('invalid_source_checkout');
 const selected=selectTrackedFiles(utf8(gitRead(root,['ls-files','--stage','-z'])));
 const paths=new Set(selected.map(x=>x.path));
 if(REQUIRED_SOURCE_FILES.some(f=>!paths.has(f)))fail('source_snapshot_incomplete');
 const format=utf8(gitRead(root,['rev-parse','--show-object-format'])).trim();
 if(!['sha1','sha256'].includes(format)||selected.some(x=>x.oid.length!==(format==='sha1'?40:64)))fail('source_blob_missing');
 const oids=[...new Set(selected.map(x=>x.oid))],request=oids.join('\n')+'\n';
 const checks=utf8(gitRead(root,['cat-file','--batch-check'],request)).trimEnd().split('\n'),sizes=new Map();
 if(checks.length!==oids.length)fail('source_blob_missing');
 for(let i=0;i<oids.length;i++){
  const m=/^([a-f0-9]+) blob (0|[1-9]\d*)$/.exec(checks[i]);
  if(!m||m[1]!==oids[i]||!Number.isSafeInteger(Number(m[2]))||Number(m[2])>MAX_BLOB)fail('source_blob_missing');
  sizes.set(m[1],Number(m[2]));
 }
 // Limit the total even for many paths sharing one Git object.
 const total=selected.reduce((n,x)=>n+sizes.get(x.oid),0);
 if(!Number.isSafeInteger(total)||total>MAX_SOURCE_BYTES)fail('source_too_large');
 const output=gitRead(root,['cat-file','--batch'],request,MAX_SOURCE_BYTES+4*1024*1024),blobs=new Map();let at=0;
 for(const oid of oids){
  const lf=output.indexOf(10,at);if(lf<at||lf-at>200)fail('source_blob_missing');
  const header=output.toString('ascii',at,lf);
  const size=sizes.get(oid);if(header!==oid+' blob '+size||lf+1+size>=output.length||output[lf+1+size]!==10)fail('source_blob_missing');
  const bytes=output.subarray(lf+1,lf+1+size);
  const computed=crypto.createHash(format).update(Buffer.from('blob '+size+'\0','ascii')).update(bytes).digest('hex');if(computed!==oid)fail('source_blob_hash_mismatch');
  blobs.set(oid,bytes);at=lf+size+2;
  if(bytes.subarray(0,42).toString('ascii').startsWith('version https://git-lfs.github.com/spec/v1'))fail('source_blob_missing');
 }
 if(at!==output.length)fail('source_blob_missing');
 return {entries:selected,blobs,sourceDigest:sha(Buffer.from(JSON.stringify(selected)))};
}
const parsedJson=b=>{try{return JSON.parse(utf8(b));}catch{fail('invalid_source_json');}};
function packageName(rel,brand){
 if(rel.startsWith('cloud-api/'))return brand.slug+'-cloud';
 if(rel.startsWith('admin-web/'))return brand.slug+'-admin-web';
 if(rel.startsWith('desktop/'))return brand.slug+'-maker-desktop';
 return brand.slug+'-maker-replica';
}
function rewritePackage(rel,bytes,v,privacyRules){
 const p=parsedJson(bytes),name=packageName(rel,v.brand);
 if(!p||typeof p!=='object'||Array.isArray(p)||typeof p.name!=='string')fail('invalid_source_json');
 if(rel.endsWith('package-lock.json')){
  if(!p.packages||!p.packages['']||p.packages[''].name!==p.name)fail('invalid_source_lock');
  p.name=name;p.packages[''].name=name;
 }else{
  p.name=name;
  if(rel==='desktop/package.json')p.productName=v.brand.product_name;
  for(const k of ['description','author'])if(typeof p[k]==='string')p[k]=replaceOnce(p[k],[...brandRules(v),...privacyRules]);
 }
 return json(p);
}
function engineBrand(bytes,v){
 const input=parsedJson(bytes);
 if(!input||typeof input!=='object'||Array.isArray(input)||typeof input.engine_version!=='string')fail('invalid_engine_metadata');
 const retained=Object.fromEntries(['engine_version','upstream_engine','fork_branch','base_branch','fork_commit','fork_commit_full','soul_path','ui_language','default_theme','share_site'].filter(k=>Object.hasOwn(input,k)).map(k=>[k,input[k]]));
 return json({...retained,...v.brand,brand:v.brand.product_name,brand_en:v.brand.name_en,persona:v.brand.persona,homepage:''});
}
function legacyIdentity(seedBytes){
 const text=utf8(seedBytes);
 // Match the legacy special demo fixture, not a real DB/account. Its values
 // exist only inside the authorized staged source and are never printed.
 const matches=[...text.matchAll(/\bphone\s*:\s*(['"])(\d{11})\1\s*,\s*name\s*:\s*(['"])平台超级管理员\3[^;\r\n]{0,2048}?\bpassword_hash\s*:\s*hashPassword\((['"])([^'"\\\r\n]{4,128})\4\)/g)];
 if(matches.length>1||matches.length===0&&/\bname\s*:\s*['"]平台超级管理员['"]/.test(text))fail('legacy_demo_identity_unresolved');
 if(!matches.length)return [];
 const [, ,phone,, ,password]=matches[0];
 return [[phone,SYNTHETIC_PHONE],[password,SYNTHETIC_PASSWORD]].filter(([a,b])=>a!==b);
}
function manualWorkflow(text){
 const m=/^on:\s*\n((?:[ \t]+[^\n]*\n)*)/m.exec(text.replace(/\r\n/g,'\n'));
 if(!m||! /^\s+workflow_dispatch:\s*$/m.test(m[1])||/^\s{2}\S[^:\n]*:/m.test(m[1].replace(/^\s+workflow_dispatch:\s*$/m,'')))fail('non_manual_workflow');
 return text;
}
const localHost=v=>new URL(v.brand.api_base).protocol==='http:'&&new URL(v.brand.api_base).hostname==='[::1]'?'::1':'127.0.0.1';
const localOrigin=v=>'http://'+(localHost(v)==='::1'?'[::1]':'127.0.0.1')+':'+v.devPort;
function generatedStart(v){
 const config={host:localHost(v),port:v.devPort,brand:{schema:1,slug:v.brand.slug,product_id:v.brand.product_id}};
 const body=String.raw`
if(process.env.NODE_ENV!=='development'&&process.env.NODE_ENV!=='test'){console.error('start_environment_forbidden: 仅显式 NODE_ENV=development 或 test 才可启动白标本地开发服务。');process.exit(1);}
const root=fs.realpathSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')),cloud=path.join(root,'cloud-api'),data=path.join(cloud,'data'),host=config.host,port=Number(process.env.PORT||config.port);
const identity=path.join(data,'.white-label-cloud-identity.json'),expected=JSON.stringify(config.brand)+'\n';
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const bad=code=>{throw Object.assign(Error(code),{code});};
function stat(p){try{return fs.lstatSync(p);}catch(e){if(e.code==='ENOENT')return null;throw e;}}
function safeTree(p,device){
 let count=0;
 function walk(file){
  const st=fs.lstatSync(file);
  if(st.isSymbolicLink()||st.dev!==device||!same(fs.realpathSync(file),file)||++count>100000)bad('cloud_data_path_invalid');
  if(st.isDirectory()){for(const name of fs.readdirSync(file))walk(path.join(file,name));}
  else if(!st.isFile()||st.nlink!==1)bad('cloud_data_path_invalid');
 }
 walk(p);
}
function verifyData(create){
 const base=stat(cloud);
 if(!base?.isDirectory()||base.isSymbolicLink()||!same(fs.realpathSync(cloud),cloud))bad('cloud_data_path_invalid');
 let d=stat(data);
 if(!d){if(!create)return;fs.mkdirSync(data,{mode:0o700});d=stat(data);}
 if(!d?.isDirectory()||d.isSymbolicLink()||d.dev!==base.dev||!same(fs.realpathSync(data),data))bad('cloud_data_path_invalid');
 safeTree(data,base.dev);
 const old=stat(identity);
 if(!old){
  if(fs.readdirSync(data).length)bad('cloud_data_identity_unknown');
  if(create)fs.writeFileSync(identity,expected,{flag:'wx',mode:0o600});
  return;
 }
 if(!old.isFile()||old.isSymbolicLink()||old.nlink!==1||old.size!==Buffer.byteLength(expected))bad('cloud_data_identity_unknown');
 const fd=fs.openSync(identity,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
 try{
  const current=fs.fstatSync(fd);
  if(current.dev!==old.dev||current.ino!==old.ino||current.nlink!==1||current.size!==old.size)bad('cloud_data_identity_unknown');
  if(fs.readFileSync(fd,'utf8')!==expected)bad('cloud_data_identity_unknown');
 }finally{fs.closeSync(fd);}
}
if(!Number.isSafeInteger(port)||port<1||port>65535){console.error('invalid_port');process.exit(1);}
try{verifyData(false);}catch(e){console.error(e.code==='cloud_data_identity_unknown'?'cloud_data_identity_unknown: 不读取未核验归属的现有数据。':'cloud_data_path_invalid: 拒绝外部或链接数据。');process.exit(1);}
const probe=net.createServer(socket=>socket.destroy());
try{await new Promise((resolve,reject)=>{probe.once('error',reject);probe.listen({host,port,exclusive:true},resolve);});await new Promise((resolve,reject)=>probe.close(e=>e?reject(e):resolve()));}
catch{console.error('port_in_use: 端口已被占用；拒绝复用其他服务。');process.exit(1);}
try{verifyData(true);}catch(e){console.error(e.code==='cloud_data_identity_unknown'?'cloud_data_identity_unknown: 不读取未核验归属的现有数据。':'cloud_data_path_invalid: 拒绝外部或链接数据。');process.exit(1);}
const env={};for(const k of ['PATH','Path','HOME','USERPROFILE','SystemRoot','WINDIR','TEMP','TMP','TMPDIR','LANG','LC_ALL'])if(process.env[k]!==undefined)env[k]=process.env[k];
Object.assign(env,{NODE_ENV:'development',HOST:host,PORT:String(port),KAKA_DATA_DIR:data,KAKA_DB:path.join(data,'kaka.sqlite'),KAKA_JWT_SECRET:crypto.randomBytes(48).toString('hex'),KAKA_TRUST_PROXY:'false',KAKA_SMS_MODE:'disabled',KAKA_PAYMENT_MODE:'disabled',KAKA_WXPAY_REFUNDS_ENABLED:'false',KAKA_GUARDIAN_ENABLED:'false',KAKA_DEMO_ACCOUNTS_ENABLED:'false'});
const child=spawnSync(process.execPath,['src/server.js'],{cwd:cloud,env,stdio:'inherit',shell:false});process.exitCode=child.status??1;
`;
 return Buffer.from("#!/usr/bin/env node\n// Foreground local development only. Reject unknown or linked data and never reuse another service.\n"+
  "import fs from 'node:fs';import net from 'node:net';import path from 'node:path';import crypto from 'node:crypto';import {spawnSync} from 'node:child_process';import {fileURLToPath} from 'node:url';\n"+
  "const config="+JSON.stringify(config)+";\n"+body,'utf8');
}
const generatedStop=()=>Buffer.from("#!/usr/bin/env node\nconsole.log('此白标开发服务器以前台方式运行，请在启动它的原终端按 Ctrl+C；不会终止其他进程。');\n");
function deploymentEnv(v){
 const slug=v.brand.slug;
 return Buffer.from(
'# TEMPLATE ONLY: new independent deployment. Replace placeholders under operator control. Never commit real secrets.\n'+
'NODE_ENV=production\nHOST=127.0.0.1\nPORT='+v.devPort+'\nKAKA_TRUSTED_PROXY_CIDRS=127.0.0.1/32\n'+
'KAKA_DATA_DIR=/var/lib/'+slug+'-cloud\n# KAKA_DB=/var/lib/'+slug+'-cloud/kaka.sqlite\n'+
'KAKA_JWT_SECRET=CHANGE_ME__INDEPENDENT_RANDOM_SECRET\n# KAKA_TOKEN_TTL=28800\n'+
'# KAKA_AI_ENC_KEY=<independent-random-secret-at-least-32-characters>\n# KAKA_AI_ENC_KEY_FILE=/etc/'+slug+'-cloud/ai-encryption.key\n'+
'# KAKA_BOOTSTRAP_ADMIN_PHONE=\n# KAKA_BOOTSTRAP_ADMIN_PASSWORD=\n# KAKA_BOOTSTRAP_ADMIN_NAME=\n'+
'KAKA_SMS_MODE=disabled\n# KAKA_SMS_SECRET_ID=\n# KAKA_SMS_SECRET_KEY=\n# KAKA_SMS_SDK_APP_ID=\n# KAKA_SMS_REGION=\n# KAKA_SMS_SIGN_NAME=\n# KAKA_SMS_RESET_TEMPLATE_ID=\n# KAKA_SMS_BIND_TEMPLATE_ID=\n# KAKA_SMS_OTP_SECRET=\n'+
'KAKA_PAYMENT_MODE=disabled\nKAKA_WXPAY_REFUNDS_ENABLED=false\n# KAKA_WXPAY_APPID=\n# KAKA_WXPAY_MCHID=\n# KAKA_WXPAY_MERCHANT_SERIAL=\n# KAKA_WXPAY_MERCHANT_PRIVATE_KEY_FILE=\n# KAKA_WXPAY_PLATFORM_KEY_ID=\n# KAKA_WXPAY_PLATFORM_PUBLIC_KEY_FILE=\n# KAKA_WXPAY_API_V3_KEY=\n# KAKA_WXPAY_NOTIFY_URL=https://<real-host>/api/payments/wechat/notify\n'+
'KAKA_GUARDIAN_ENABLED=false\n# KAKA_GUARDIAN_RATE_SECRET=\n# KAKA_RUNTIME_DIR=/opt/'+slug+'/replica/releases/runtime-mirror\n','utf8');
}
function deploymentRules(v){
 const slug=v.brand.slug;
 return [['/var/lib/kaka-cloud','/var/lib/'+slug+'-cloud'],['/etc/kaka-cloud','/etc/'+slug+'-cloud'],
 ['/opt/kaka/replica','/opt/'+slug+'/replica'],['/etc/ssl/kaka-cloud','/etc/ssl/'+slug+'-cloud'],
 ['kaka-cloud.example.invalid',slug+'-cloud.example.invalid'],['kaka-cloud-aggregate.log',slug+'-cloud-aggregate.log'],
 ['kaka_cloud_aggregate',slug.replace(/-/g,'_')+'_cloud_aggregate'],['User=kaka-cloud','User='+slug+'-cloud'],['Group=kaka-cloud','Group='+slug+'-cloud'],
 ['kaka-cloud.env',slug+'-cloud.env'],['http://127.0.0.1:8787','http://127.0.0.1:'+v.devPort]];
}
function transform(file,bytes,v,privacyRules){
 if(file==='README.md'||file==='desktop/brand.json'||file==='admin-web/src/brand.json')return null;
 if(file==='scripts/start.mjs')return generatedStart(v);
 if(file==='scripts/stop.mjs')return generatedStop();
 if(file==='deploy/kaka-cloud.env.example')return deploymentEnv(v);
 if(file==='miniprogram/config.js'||file==='miniprogram/config.example.js')return Buffer.from("// Deployment-owned config is deliberately blank. Never put AppID, AppSecret, tokens or credentials here.\nmodule.exports=Object.freeze({apiOrigin:''});\n");
 if(file==='engine/kaka/brand.json')return engineBrand(bytes,v);
 if(file==='package.json'||file==='package-lock.json'||/^(?:cloud-api|admin-web|desktop)\/package(?:-lock)?\.json$/.test(file))return rewritePackage(file,bytes,v,privacyRules);
 if(file==='.gitignore')return Buffer.from(utf8(bytes).replace(/\s*$/,'\n')+'\n/white-label/out/\n/white-label/.white-label-*/\n','utf8');
 if(file==='.github/workflows/release-readiness.yml')return Buffer.from(manualWorkflow(utf8(bytes)));
 const official=file.startsWith('engine/')&&!file.startsWith('engine/kaka/');
 if(official||!textExt.test(file)){
  if(privacyRules.some(([old])=>bytes.includes(Buffer.from(old))))fail('source_sensitive_content');
  return bytes;
 }
 let text=utf8(bytes);
 // Runtime brandText templates are transformed exactly once at runtime. Do
 // not pre-replace a string that the branded renderer would transform again.
 const dynamicTemplate=/\bbrandText\s*\(/.test(text)&&/^(?:admin-web|desktop)\/src\//.test(file);
 const rules=[...privacyRules,...(shouldReplaceBrand(file)&&!dynamicTemplate?brandRules(v):[])];
 if(file==='cloud-api/src/server.js'){
  if(!text.includes('Number(process.env.PORT || 8787)'))fail('server_port_config_incomplete');
  rules.push(['Number(process.env.PORT || 8787)','Number(process.env.PORT || '+v.devPort+')']);
 }
 if(file==='admin-web/vite.config.js'){
  if(!text.includes('http://127.0.0.1:8787'))fail('server_port_config_incomplete');
  rules.push(['http://127.0.0.1:8787',localOrigin(v)]);
 }
 if(file.startsWith('deploy/'))rules.push(...deploymentRules(v));
 if(file==='engine/kaka/home/config.yaml')rules.push(['brand: 咔咔创客','brand: '+JSON.stringify(v.brand.product_name)],['persona: 阿飞','persona: '+JSON.stringify(v.brand.persona)]);
 text=replaceOnce(text,rules);
 // Never carry forward a deployment host or certificate locations from a
 // modified sample template, even if the operator staged it deliberately.
 if(file==='deploy/nginx.conf.example'){
  const slug=v.brand.slug;
  text=text.replace(/(^\s*server_name\s+)[^;\n]*;/gm,'$1'+slug+'-cloud.example.invalid;')
   .replace(/(^\s*ssl_certificate\s+)[^;\n]*;/gm,'$1/etc/ssl/'+slug+'-cloud/fullchain.pem;')
   .replace(/(^\s*ssl_certificate_key\s+)[^;\n]*;/gm,'$1/etc/ssl/'+slug+'-cloud/privkey.pem;')
   .replace(/(^\s*proxy_pass\s+)[^;\n]*;/gm,'$1http://127.0.0.1:'+v.devPort+';');
 }
 if(file==='miniprogram/app.json'){
  const j=parsedJson(Buffer.from(text));for(const key of ['appid','appId','appSecret','AppSecret'])delete j[key];return json(j);
 }
 return Buffer.from(text,'utf8');
}
function info(v){
 const b=v.brand;
 return '# '+b.product_name+' · 白标源码副本\n\n'
  +'产品标识：'+b.product_id+'；品牌 slug：'+b.slug+'；默认 API：'+b.api_base+'；本地独立开发端口：'+v.devPort+'。\n\n'
  +(v.isDefault?'注意：这是原品牌身份的源码副本，并非独立白标身份；不要误用原桌面数据目录或现有服务器。':'本副本是独立品牌身份，不会迁移原品牌的账号、作品、数据库、授权或凭据。')+'\n\n'
  +'按审核后的 Git 暂存索引生成，未暂存及未跟踪内容不复制；生成过程未安装依赖、构建、启动、播种数据库、签名或发布。源码中的合成演示账号仅用于隔离开发，正式环境须独立初始化。\n\n'
  +'部署必须单独配置数据目录、服务账号、认证密钥、模型/短信/支付等真实凭据、HTTPS 域名和独立端口。切勿将本品牌连接到原品牌数据库或正式服务。显式 API 地址由操作者负责验证。本机开发启动须显式 NODE_ENV=development 或 test，仅监听回环、拒绝占用端口、不复用健康实例，且以前台方式运行；白标不显示快捷演示登录。\n\n'
  +'Windows 打包前在本副本内建立独立本地 Git 仓库并审核暂存所有必要源文件；生成清单仅用于完整性核对，不替代 Git 索引。不能据此宣称 Windows 实机打包或生产签名通过。\n\n'
  +'图标仅在显式提供并通过容器检查时复制；无新图标时跳过系统图标，不继承原品牌图标。未复制旧运行时发布物、更新地址与公钥、正式数据、证据截图或日志。生成器只支持 macOS/Linux 原子目录发布。\n\n'
  +'保留上游 Hermes Agent 源码与许可证（engine/LICENSE）、原 fork 元数据和必要技术兼容标识。已生成 white-label/manifest.json（所有输出文件除清单自身的路径、字节数和 SHA-256）。\n';
}
function readme(v,docs){
 return '# '+v.brand.product_name+'（'+v.brand.name_en+'）\n\n这是独立源码副本，基础工程的历史验收不代表本品牌实际生产验收。请先阅读 [白标说明](WHITE-LABEL-INFO.md)。\n\n'
  +'## 本地开发\n\n使用 Node 22+ 和本地独立 CPython/Hermes 环境。依赖使用各子目录已有 lockfile：\n\n'
  +'    npm --prefix cloud-api ci\n    npm --prefix admin-web ci\n    npm --prefix desktop ci\n    npm run build:admin\n    npm run build:desktop\n\n'
  +'仅在确认独立数据目录和开发端口后启动本地演示（macOS/Linux: NODE_ENV=development npm start；Windows PowerShell: $env:NODE_ENV="development"; npm start；前台 Ctrl+C 停止）。默认开发端口 '+v.devPort+'。生成时没有启动服务或创建数据库。\n\n'
  +'## 操作与安全文档\n\n'+docs.map(f=>'- ['+path.posix.basename(f).replace(/\.md$/,'')+']('+encodeURI(f)+')').join('\n')
  +'\n\n正式部署、实际签名、真实供应商和微信等渠道须分别由本品牌运营者独立配置和验证。\n';
}
function writeStaged(root,file,bytes,mode,records){
 if(!Buffer.isBuffer(bytes))bytes=Buffer.from(bytes);
 if(records.has(file))fail('tracked_path_collision');
 const dest=path.join(root,...file.split('/'));fs.mkdirSync(path.dirname(dest),{recursive:true,mode:0o700});
 fs.writeFileSync(dest,bytes,{flag:'wx',mode:mode==='100755'?0o700:0o600});
 records.set(file,{path:file,bytes:bytes.length,sha256:sha(bytes)});
}
function verifyOutput(stage,records,privacy){
 const seen=new Set();let total=0;
 function walk(dir,relative){
  for(const name of fs.readdirSync(dir)){
   const file=relative?relative+'/'+name:name,full=path.join(dir,name),st=fs.lstatSync(full);
   if(st.isSymbolicLink())fail('output_integrity_failed');
   if(st.isDirectory()){walk(full,file);continue;}
   if(!st.isFile()||st.nlink!==1)fail('output_integrity_failed');
   if(file==='white-label/manifest.json')continue;
   const rec=records.get(file),data=fs.readFileSync(full);if(!rec||st.size!==rec.bytes||sha(data)!==rec.sha256)fail('output_integrity_failed');
   if(privacy.some(([old])=>data.includes(Buffer.from(old))))fail('source_sensitive_content');
   seen.add(file);total+=rec.bytes;if(total>MAX_SOURCE_BYTES+1024*1024)fail('source_too_large');
  }
 }
 walk(stage,'');if(seen.size!==records.size)fail('output_integrity_failed');
}
function publish(stage,out,parent){
 let own=null;
 try{
  // mkdir is the exclusive reservation. POSIX rename replaces only this
  // newly-created empty placeholder in our trusted same-parent directory.
  fs.mkdirSync(out,{recursive:false,mode:0o700});own=fs.lstatSync(out);
  const current=fs.lstatSync(out);if(current.dev!==own.dev||current.ino!==own.ino||!current.isDirectory()||fs.readdirSync(out).length)fail('output_exists');
  fs.renameSync(stage,out);
  const fd=fs.openSync(parent,fs.constants.O_RDONLY);try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 }catch(e){
  if(own)try{const current=lstat(out);if(current?.isDirectory()&&!current.isSymbolicLink()&&current.dev===own.dev&&current.ino===own.ino&&fs.readdirSync(out).length===0)fs.rmdirSync(out);}catch{}
  if(e.code==='EEXIST'||e.code==='ENOTEMPTY')fail('output_exists');throw e;
 }
}
export async function generateWhiteLabel({sourceRoot=ROOT,profilePath,out}={}){
 if(!['darwin','linux'].includes(process.platform))fail('unsupported_generator_platform');
 const root=physical(sourceRoot),profileFile=physical(profilePath||path.join(root,'white-label','profile.json'),{file:true});
 const v=validateProfile(signedUpdate.parseStrictJson(readLocal(profileFile,16*1024),{maxBytes:16*1024}));
 const target=outputTarget(root,v,out);
 const icons=[iconInput(profileFile,v.iconIcns,'icns',v),iconInput(profileFile,v.iconIco,'ico',v)].filter(Boolean);
 const source=readStaged(root),map=new Map(source.entries.map(e=>[e.path,source.blobs.get(e.oid)]));
 // A generated clone is not re-used as an unreviewed source for recursively
 // deriving a different brand; original identity constants remain fixed.
 const sourceBrand=parsedJson(map.get('desktop/brand.json'));
 if(sourceBrand.slug!=='kaka'||sourceBrand.product_id!=='cn.kakamaker.desktop')fail('source_brand_not_original');
 const privacy=legacyIdentity(map.get('cloud-api/src/seed.js'));
 const stage=fs.mkdtempSync(path.join(target.parent,'.white-label-')),stageIdentity=fs.lstatSync(stage),records=new Map();
 try{
  for(const entry of source.entries){
   const bytes=transform(entry.path,source.blobs.get(entry.oid),v,privacy);
   if(bytes===null)continue;
   if(privacy.some(([old])=>bytes.includes(Buffer.from(old))))fail('source_sensitive_content');
   writeStaged(stage,entry.path,bytes,entry.mode,records);
  }
  for(const file of ['desktop/brand.json','admin-web/src/brand.json'])writeStaged(stage,file,json(v.brand),'100644',records);
  writeStaged(stage,'white-label/profile.json',json(v.publicProfile),'100644',records);
  for(const icon of icons)writeStaged(stage,icon.target,icon.bytes,'100644',records);
  writeStaged(stage,'WHITE-LABEL-INFO.md',Buffer.from(info(v)),'100644',records);
  writeStaged(stage,'README.md',Buffer.from(readme(v,source.entries.map(e=>e.path).filter(f=>f.startsWith('docs/')))),'100644',records);
  const files=[...records.values()].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  const manifest={schema:1,brand:{slug:v.brand.slug,product_id:v.brand.product_id},is_default_brand:v.isDefault,
   source_index_sha256:source.sourceDigest,source:'staged-git-index',created_at:new Date().toISOString(),files,
   icons:icons.map(i=>({path:i.target,...i.meta}))};
  const manifestFile=path.join(stage,'white-label','manifest.json');
  fs.writeFileSync(manifestFile,json(manifest),{flag:'wx',mode:0o600});
  verifyOutput(stage,records,privacy);
  const manifestHash=sha(fs.readFileSync(manifestFile));
  publish(stage,target.out,target.parent);
  return {ok:true,slug:v.brand.slug,product_id:v.brand.product_id,is_default_brand:v.isDefault,api_base:v.brand.api_base,development_port:v.devPort,files:files.length+1,output:target.out,manifest_sha256:manifestHash};
 }finally{
  try{const s=lstat(stage);if(s?.isDirectory()&&!s.isSymbolicLink()&&s.dev===stageIdentity.dev&&s.ino===stageIdentity.ino)fs.rmSync(stage,{recursive:true,force:true});}catch{}
 }
}
function args(argv){
 let profilePath,out;
 for(let i=0;i<argv.length;i++){
  const a=argv[i];
  if(a==='--out'){if(out||typeof argv[i+1]!=='string'||argv[i+1].startsWith('--'))fail('invalid_arguments');out=argv[++i];}
  else if(a.startsWith('--')||profilePath)fail('invalid_arguments');else profilePath=a;
 }
 return {profilePath,out};
}
if(process.argv[1]&&samePath(process.argv[1],fileURLToPath(import.meta.url))){
 try{console.log(JSON.stringify(await generateWhiteLabel(args(process.argv.slice(2)))));}
 catch(e){console.error(JSON.stringify({ok:false,code:typeof e.code==='string'&&/^[a-z0-9_]{1,80}$/.test(e.code)?e.code:'rebrand_failed',
  message:'白标源码未能生成。未覆盖已有目录，未执行部署、依赖安装或数据库初始化。'}));process.exitCode=1;}
}
