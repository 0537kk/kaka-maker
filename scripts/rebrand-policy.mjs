// Pure white-label validation and source selection. No filesystem, Git or
// network is accessed by importing this module.
import crypto from 'node:crypto';
import {isIP} from 'node:net';

export const ORIGINAL_PROFILE=Object.freeze({slug:'kaka',productName:'咔咔创客',productNameEn:'KAKA MAKER',brandShort:'咔咔',persona:'阿飞',asciiName:'KakaMaker',bundleId:'cn.kakamaker.desktop'});
const FIELDS=Object.keys(ORIGINAL_PROFILE),OPTIONAL=['apiBase','accentColor','iconIcns','iconIco','note'];
export const MAX_ICON_BYTES=16*1024*1024;
export const MAX_SOURCE_BYTES=256*1024*1024;
const RESERVED=/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|clock\$|conin\$|conout\$)(?:\.|$)/i;
const label=/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const control=/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\p{Cs}]/u;
export function rebrandError(code){const e=new Error('White-label input or source is invalid');e.code=code;throw e;}
const fail=rebrandError;
function plainRecord(x){return x&&typeof x==='object'&&!Array.isArray(x)&&[Object.prototype,null].includes(Object.getPrototypeOf(x));}
function display(x,n,english=false){
 return typeof x==='string'&&Array.from(x).length>=1&&Array.from(x).length<=n&&!control.test(x)&&
  (english?/^[A-Za-z0-9]+(?:[ -][A-Za-z0-9]+)*$/:/^[\p{Script=Han}A-Za-z0-9]+(?:[ -][\p{Script=Han}A-Za-z0-9]+)*$/u).test(x);
}
function productId(x){return typeof x==='string'&&x.length<=120&&!control.test(x)&&x.split('.').length>=2&&x.split('.').every(v=>v.length<=63&&label.test(v));}
export function allowedApiOrigin(x){
 if(typeof x!=='string'||x.length>512||control.test(x))return false;
 try{
  const u=new URL(x),host=u.hostname,plain=host.startsWith('[')&&host.endsWith(']')?host.slice(1,-1):host;
  if(u.origin!==x||u.username||u.password||u.search||u.hash||!['http:','https:'].includes(u.protocol))return false;
  if(!isIP(plain)&&!(plain.length<=253&&plain.split('.').every(v=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(v))))return false;
  return u.protocol==='https:'||['localhost','127.0.0.1','[::1]'].includes(host);
 }catch{return false;}
}
function iconPath(value){
 if(value===undefined||value===null)return null;
 if(typeof value!=='string'||!value||value.length>4096||control.test(value)||value.split(/[\\/]/).includes('..')||
  value.split(/[\\/]/).includes('.')||/^\\\\/.test(value))fail('invalid_brand_icon_path');
 if(!value.startsWith('/')&&!/^[A-Za-z]:[\\/]/.test(value)&&(/[\\:]/.test(value)||value.split('/').some(part=>!part)))fail('invalid_brand_icon_path');
 return value;
}
export function validateProfile(raw){
 if(!plainRecord(raw)||FIELDS.some(k=>!Object.hasOwn(raw,k))||Object.keys(raw).some(k=>![...FIELDS,...OPTIONAL].includes(k)))fail('invalid_brand_profile');
 if(typeof raw.slug!=='string'||raw.slug.length<2||raw.slug.length>32||control.test(raw.slug)||!label.test(raw.slug)||RESERVED.test(raw.slug)||
  !display(raw.productName,32)||!display(raw.productNameEn,48,true)||!display(raw.brandShort,12)||!display(raw.persona,16)||
  typeof raw.asciiName!=='string'||raw.asciiName.length<2||raw.asciiName.length>48||control.test(raw.asciiName)||! /^[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*$/.test(raw.asciiName)||RESERVED.test(raw.asciiName)||
  !productId(raw.bundleId))fail('invalid_brand_profile');
 const isDefault=raw.slug===ORIGINAL_PROFILE.slug||raw.bundleId===ORIGINAL_PROFILE.bundleId;
 if(isDefault&&FIELDS.some(k=>raw[k]!==ORIGINAL_PROFILE[k])||!isDefault&&raw.asciiName.toLowerCase()===ORIGINAL_PROFILE.asciiName.toLowerCase())fail('mixed_brand_identity');
 if(raw.note!==undefined&&(typeof raw.note!=='string'||raw.note.length>1000||control.test(raw.note)))fail('invalid_brand_profile');
 const derived=isDefault?8787:18000+crypto.createHash('sha256').update(raw.slug).digest().readUInt16BE(0)%2000;
 const apiBase=raw.apiBase===undefined?'http://127.0.0.1:'+derived:raw.apiBase;
 if(!allowedApiOrigin(apiBase))fail('invalid_brand_api_base');
 const url=new URL(apiBase),devPort=url.protocol==='http:'?Number(url.port||80):derived;
 let accentColor=null;
 if(raw.accentColor!==undefined&&raw.accentColor!==null){
  if(typeof raw.accentColor!=='string'||raw.accentColor.length!==7||!/^#[0-9A-Fa-f]{6}$/.test(raw.accentColor))fail('invalid_brand_accent');accentColor=raw.accentColor.toUpperCase();
 }
 const brand=Object.freeze({schema:1,slug:raw.slug,product_name:raw.productName,name_en:raw.productNameEn,short_name:raw.brandShort,persona:raw.persona,
  ascii_name:raw.asciiName,product_id:raw.bundleId,api_base:apiBase,accent_color:accentColor,mark:raw.asciiName[0].toUpperCase()});
 const publicProfile=Object.freeze({...Object.fromEntries(FIELDS.map(k=>[k,raw[k]])),apiBase,accentColor});
 return Object.freeze({brand,publicProfile,isDefault,devPort,iconIcns:iconPath(raw.iconIcns),iconIco:iconPath(raw.iconIco)});
}
export function replaceOnce(text,rules){
 // Match against the original string only; replacement strings are data, not
 // regex replacement templates or inputs to further branding passes.
 const values=new Map(rules.filter(([from,to])=>typeof from==='string'&&from&&typeof to==='string'&&from!==to));
 const meta=new Set('\\^$.*+?()[]{}|');const escape=v=>Array.from(v,c=>meta.has(c)?'\\'+c:c).join('');
 if(!values.size)return text;
 const re=new RegExp([...values.keys()].sort((a,b)=>b.length-a.length).map(escape).join('|'),'g');
 return text.replace(re,m=>values.get(m));
}
export function brandRules(v){
 const p=v.publicProfile;
 return [['咔咔创客',p.productName],['KAKA MAKER',p.productNameEn],['阿飞',p.persona],['咔咔',p.brandShort],['KakaMaker',p.asciiName],['cn.kakamaker.desktop',p.bundleId],
  ...(!v.isDefault?[['.kaka-creator','.'+p.slug+'-creator']]:[])];
}
export function replaceBrandText(text,v){return replaceOnce(text,brandRules(v));}
const keepOriginalPolicy=new Set(['desktop/electron/brand-identity.cjs','desktop/src/brand.mjs','admin-web/src/brand.js',
 'desktop/electron/signed-update.cjs','desktop/electron/update-client.cjs','desktop/scripts/update-trust-pack.mjs',
 'desktop/scripts/brand-pack.mjs','desktop/scripts/pack-win-policy.mjs','desktop/electron/runtime-platform.cjs',
 'scripts/rebrand.mjs','scripts/rebrand-policy.mjs']);
const textExtensions=/\.(?:js|mjs|cjs|jsx|ts|tsx|json|html|css|scss|py|md|yaml|yml|toml|txt|sql|wxml|wxss|svg|plist)$/i;
export function shouldReplaceBrand(file){
 if(keepOriginalPolicy.has(file)||file.split('/').includes('test')||file.split('/').includes('tests')||
  file.startsWith('docs/')||file.endsWith('/package-lock.json')||file.startsWith('.github/'))return false;
 return textExtensions.test(file)&&(!file.startsWith('engine/')||file.startsWith('engine/kaka/'));
}
export function validateBrandIcon(input,kind,{isDefault=false}={}){
 if(!(Buffer.isBuffer(input)||input instanceof Uint8Array)||input.byteLength<8||input.byteLength>MAX_ICON_BYTES)fail('invalid_brand_icon');
 const b=Buffer.from(input),sha256=crypto.createHash('sha256').update(b).digest('hex');
 if(!isDefault&&sha256==='5978ff384da2c1ec3aa00004fe249df93d6eff3112309734312764cf249ef55d')fail('original_brand_icon_forbidden');
 if(kind==='icns'){
  if(b.toString('ascii',0,4)!=='icns'||b.readUInt32BE(4)!==b.length)fail('invalid_brand_icon');
  let offset=8,hasData=false,entries=0;
  while(offset<b.length){
   if(offset+8>b.length||++entries>256||! /^[A-Za-z0-9 ]{4}$/.test(b.toString('ascii',offset,offset+4)))fail('invalid_brand_icon');
   const size=b.readUInt32BE(offset+4);if(size<8||offset+size>b.length)fail('invalid_brand_icon');
   if(size>8)hasData=true;offset+=size;
  }
  if(offset!==b.length||!hasData)fail('invalid_brand_icon');
 }else if(kind==='ico'){
  if(b.length<22||b.readUInt16LE(0)!==0||b.readUInt16LE(2)!==1)fail('invalid_brand_icon');
  const count=b.readUInt16LE(4),head=6+count*16;if(count<1||count>64||head>b.length)fail('invalid_brand_icon');
  const ranges=[];
  for(let n=0;n<count;n++){
   const at=6+n*16,bytes=b.readUInt32LE(at+8),offset=b.readUInt32LE(at+12);
   if(b[at+3]!==0||bytes<12||offset<head||offset+bytes>b.length||ranges.some(([l,r])=>offset<r&&offset+bytes>l))fail('invalid_brand_icon');
   const image=b.subarray(offset,offset+bytes),png=Buffer.from([137,80,78,71,13,10,26,10]);
   if(image.subarray(0,8).equals(png)){
    if(image.length<24||image.toString('ascii',12,16)!=='IHDR'||image.readUInt32BE(8)!==13||image.readUInt32BE(16)<1||image.readUInt32BE(20)<1)fail('invalid_brand_icon');
   }else{const header=image.readUInt32LE(0);if(![12,40,52,56,108,124].includes(header)||image.length<header)fail('invalid_brand_icon');}
   ranges.push([offset,offset+bytes]);
  }
 }else fail('invalid_brand_icon');
 return {bytes:b.length,sha256};
}
const topFiles=new Set(['.gitignore','README.md','package.json','package-lock.json','.github/workflows/release-readiness.yml']);
const cloudFiles=new Set(['cloud-api/package.json','cloud-api/package-lock.json','cloud-api/RBAC.md']);
const webFiles=new Set(['admin-web/package.json','admin-web/package-lock.json','admin-web/index.html','admin-web/vite.config.js','admin-web/src/brand.json']);
const desktopFiles=new Set(['desktop/package.json','desktop/package-lock.json','desktop/index.html','desktop/vite.config.mjs','desktop/brand.json']);
const miniFiles=new Set(['miniprogram/README.md','miniprogram/app.js','miniprogram/app.json','miniprogram/config.js','miniprogram/config.example.js','miniprogram/sitemap.json']);
const deployFiles=new Set(['deploy/kaka-cloud.env.example','deploy/kaka-cloud.service.example','deploy/nginx.conf.example']);
const forbiddenParts=new Set(['.git','.hg','.svn','.venv','node_modules','__pycache__','.pytest_cache','.mypy_cache','.ruff_cache','.cache','.run','.kaka','.hermes','.kaka-creator','.ssh','.aws','.gnupg','.kube','.azure','.config','.local','dist','out','publish','releases','release-assets','credentials','secrets']);
function forbidden(pathname){
 const parts=pathname.split('/'),lower=parts.map(p=>p.toLowerCase()),name=lower.at(-1);
 if(lower.some(p=>forbiddenParts.has(p)||p.startsWith('.env')||p==='.ds_store'||p==='thumbs.db'))return true;
 if(/\.(?:key|pem|pfx|p12)\.json$/i.test(name))return true;
 if(['update-trust.json','private-key.json','id_rsa','id_ed25519','credential.json','credentials.json','secrets.json','secret.json','token.json','tokens.json','auth.json','api-key.json','api_key.json','auth-token.json','appsecret.json','.npmrc','.pypirc'].includes(name))return true;
 if(/\.(?:key|pem|pfx|p12|crt|cer|jks|kdbx|sqlite(?:3|[-.].*)?|db|db-wal|db-shm|log|pid|pyc|pyo|exe|msi|dmg|pkg|zip|tar|tgz|gz|7z|rar)$/i.test(name))return true;
 return false;
}
export function allowedTrackedPath(rel){
 if(topFiles.has(rel)||cloudFiles.has(rel)||webFiles.has(rel)||desktopFiles.has(rel)||miniFiles.has(rel)||deployFiles.has(rel))return true;
 if(forbidden(rel))return false;
 if(rel.startsWith('engine/'))return !rel.startsWith('engine/.github/');
 if(/^cloud-api\/(?:src|scripts|test)\//.test(rel)||/^admin-web\/(?:src|test)\//.test(rel)||/^desktop\/(?:src|electron|scripts|test)\//.test(rel)||/^miniprogram\/(?:lib|pages|test)\//.test(rel))return true;
 if(/^scripts\/(?:[A-Za-z0-9_-]+\.(?:mjs|cjs|js|py)|test\/.+\.(?:mjs|cjs|js))$/.test(rel))return true;
 if(/^docs\/[^/]+\.md$/.test(rel)&&!rel.startsWith('docs/验收报告'))return true;
 return false;
}
function safeTrackedPath(rel){
 if(typeof rel!=='string'||Buffer.byteLength(rel,'utf8')>1024||rel.split('/').some(s=>!s||s.length>255||s==='.'||s==='..'||control.test(s)||/[\\:*?"<>|]/.test(s)||/[ .]$/.test(s)||RESERVED.test(s)||/~\d+(?:\.|$)/i.test(s)))fail('unsafe_tracked_path');
}
function registerPath(registry,rel){
 const parts=rel.split('/');
 for(let i=1;i<=parts.length;i++){
  const exact=parts.slice(0,i).join('/'),key=exact.normalize('NFC').toUpperCase(),file=i===parts.length,old=registry.get(key);
  if(old&&(old.exact!==exact||file||old.file))fail('tracked_path_collision');
  if(!old)registry.set(key,{exact,file});
 }
}
export function selectTrackedFiles(index){
 if(typeof index!=='string'||!index.endsWith('\0'))fail('invalid_git_index');
 const result=[],registry=new Map();
 for(const record of index.slice(0,-1).split('\0')){
  const m=/^(\d{6}) ([a-f0-9]{40}|[a-f0-9]{64}) ([0-3])\t([^\n]+)$/.exec(record);
  if(!m)fail('invalid_git_index');
  const [,mode,oid,stage,rel]=m;if(!allowedTrackedPath(rel))continue;
  safeTrackedPath(rel);registerPath(registry,rel);
  if(stage!=='0'||!['100644','100755'].includes(mode)||/^0+$/.test(oid))fail('unsafe_tracked_file');
  result.push({path:rel,oid,mode});
  if(result.length>20000)fail('source_too_large');
 }
 return result.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
}
export const REQUIRED_SOURCE_FILES=Object.freeze([
 '.gitignore','README.md','package.json','.github/workflows/release-readiness.yml',
 'cloud-api/package.json','cloud-api/package-lock.json','cloud-api/src/server.js','cloud-api/src/app.js','cloud-api/src/schema.sql','cloud-api/src/db.js','cloud-api/src/seed.js',
 'cloud-api/src/routes/auth.js','cloud-api/src/routes/org.js','cloud-api/src/routes/works.js','cloud-api/src/routes/assignments.js','cloud-api/src/routes/ai.js','cloud-api/src/routes/guardians.js','cloud-api/src/routes/safety-reports.js','cloud-api/scripts/backup.mjs','cloud-api/scripts/production-check.mjs',
 'admin-web/package.json','admin-web/package-lock.json','admin-web/index.html','admin-web/vite.config.js','admin-web/src/App.jsx','admin-web/src/brand.js','admin-web/src/brand.json',
 'desktop/package.json','desktop/package-lock.json','desktop/index.html','desktop/vite.config.mjs','desktop/brand.json','desktop/src/App.jsx','desktop/src/brand.mjs',
 'desktop/electron/main.cjs','desktop/electron/preload.cjs','desktop/electron/brand-identity.cjs','desktop/electron/signed-update.cjs','desktop/electron/runtime-bootstrap.cjs','desktop/electron/update-client.cjs','desktop/scripts/pack.mjs','desktop/scripts/pack-win.mjs','desktop/scripts/pack-win-policy.mjs','desktop/scripts/pack-win-renderer.mjs','desktop/scripts/update-trust-pack.mjs','desktop/scripts/brand-pack.mjs',
 'engine/LICENSE','engine/uv.lock','engine/pyproject.toml','engine/kaka/brand.json','engine/kaka/home/SOUL.md','engine/hermes_cli/web_server.py','engine/tui_gateway/server.py',
 'scripts/rebrand.mjs','scripts/rebrand-policy.mjs','scripts/start.mjs','scripts/stop.mjs',
 'deploy/kaka-cloud.env.example','deploy/kaka-cloud.service.example','deploy/nginx.conf.example','miniprogram/app.js','miniprogram/app.json','miniprogram/config.js','miniprogram/lib/guardian-api.js',
]);
export const SYNTHETIC_PHONE='13800000099';
export const SYNTHETIC_PASSWORD='WhiteLabelDemoOnly123';
