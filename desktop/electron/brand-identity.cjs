// White-label identity is trusted local application configuration, never
// account input or a downloaded branding record. Original brand keeps its
// established Electron path; a clone has a separate marked storage root.
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const net=require('node:net');
const {parseStrictJson}=require('./signed-update.cjs');
const DEFAULT=Object.freeze({schema:1,slug:'kaka',product_name:'咔咔创客',name_en:'KAKA MAKER',short_name:'咔咔',persona:'咔咔',ascii_name:'KakaMaker',product_id:'cn.kakamaker.desktop',api_base:'http://127.0.0.1:8787',accent_color:null,mark:'K'});
const RESERVED=/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|clock\$|conin\$|conout\$)$/i;
const MARKER='.brand-identity.json';
const fail=(message='本机品牌配置无效，已停止启动。')=>{throw Object.assign(Error(message),{code:'invalid_brand_identity'});};
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===keys.slice().sort().join(',');
const label=/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const display=(x,n,english=false)=>typeof x==='string'&&Array.from(x).length>=1&&Array.from(x).length<=n&&(english?/^[A-Za-z0-9]+(?:[ -][A-Za-z0-9]+)*$/:/^[\p{Script=Han}A-Za-z0-9]+(?:[ -][\p{Script=Han}A-Za-z0-9]+)*$/u).test(x);
const productId=x=>typeof x==='string'&&x.length<=120&&x.split('.').length>=2&&x.split('.').every(v=>v.length<=63&&label.test(v));
function originAllowed(x){
  if(typeof x!=='string'||x.length>512)return false;
  try{
    const u=new URL(x),host=u.hostname,plain=host.startsWith('[')&&host.endsWith(']')?host.slice(1,-1):host;
    if(u.origin!==x||u.username||u.password||u.search||u.hash||!['http:','https:'].includes(u.protocol))return false;
    if(!net.isIP(plain)&&!plain.split('.').every(v=>v.length<=63&&/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(v)))return false;
    return u.protocol==='https:'||['localhost','127.0.0.1','[::1]'].includes(host);
  }catch{return false;}
}
function validateBrandConfig(raw){
  if(!exact(raw,Object.keys(DEFAULT))||raw.schema!==1||typeof raw.slug!=='string'||raw.slug.length<2||raw.slug.length>32||!label.test(raw.slug)||RESERVED.test(raw.slug)||
     !display(raw.product_name,32)||!display(raw.name_en,48,true)||!display(raw.short_name,12)||!display(raw.persona,16)||
     typeof raw.ascii_name!=='string'||raw.ascii_name.length<2||raw.ascii_name.length>48||!/^[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*$/.test(raw.ascii_name)||RESERVED.test(raw.ascii_name)||
     !productId(raw.product_id)||!originAllowed(raw.api_base)||raw.accent_color!==null&&!(typeof raw.accent_color==='string'&&/^#[0-9A-F]{6}$/.test(raw.accent_color))||
     raw.mark!==raw.ascii_name[0].toUpperCase())fail();
  const isDefault=raw.slug===DEFAULT.slug||raw.product_id===DEFAULT.product_id;
  if(isDefault){for(const k of ['slug','product_id','product_name','name_en','short_name','persona','ascii_name','mark'])if(raw[k]!==DEFAULT[k])fail('原品牌身份不可混用为白标目录。');}
  else if(raw.ascii_name.toLowerCase()===DEFAULT.ascii_name.toLowerCase())fail('新品牌须使用独立应用名称。');
  return Object.freeze(Object.fromEntries(Object.keys(DEFAULT).map(k=>[k,raw[k]])));
}
const isDefaultBrand=brand=>brand.slug===DEFAULT.slug&&brand.product_id===DEFAULT.product_id;
function loadBrandConfig(file){
  try{const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.size<1||st.size>8192)fail();return validateBrandConfig(parseStrictJson(fs.readFileSync(file)));}
  catch{fail();}
}
function resolveBrandApiBase(brand,override){
  if(override===undefined||override===null||override==='')return brand.api_base;
  const base=String(override).replace(/\/+$/,'');
  if(!isDefaultBrand(brand)){if(!originAllowed(base))fail('白标云端地址须为 HTTPS 或本机回环 HTTP。');return base;}
  // Keep the existing original-brand explicit development/deployment
  // override, while rejecting credentials/query/fragment and non-HTTP URLs.
  try{const u=new URL(base);if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.search||u.hash||/[?#]/.test(base))throw Error('invalid');return base;}
  catch{fail('云端服务地址无效。');}
}
function brandUserDataName(brand){return isDefaultBrand(brand)?null:brand.slug+'--'+brand.product_id;}
function lstatOrNull(file){try{return fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')return null;throw e;}}
function markerContents(brand){return JSON.stringify({schema:1,slug:brand.slug,product_id:brand.product_id})+'\n';}
function verifyBrandStorage(root,brand,{allowMissingDefault=false}={}){
  try{
    const s=lstatOrNull(root);
    if(!s&&isDefaultBrand(brand)&&allowMissingDefault)return;
    if(!s?.isDirectory()||s.isSymbolicLink())fail('本机品牌数据目录无效。');
    const file=path.join(root,MARKER),m=lstatOrNull(file);
    if(isDefaultBrand(brand)){if(m)fail('原品牌不能读取白标数据目录。');return;}
    if(!m?.isFile()||m.isSymbolicLink()||m.nlink!==1||m.size>1024||fs.readFileSync(file,'utf8')!==markerContents(brand))fail('白标数据目录的品牌记录不匹配，未读取既有账号或作品。');
  }catch{fail('本机品牌数据目录身份无效或不匹配，未读取既有资料。');}
}
const fold=s=>path.resolve(s).normalize('NFC').toLowerCase();
const inside=(base,target)=>fold(base)===fold(target)||fold(target).startsWith(fold(base)+path.sep);
function prospectiveCanonical(target){
  let at=path.resolve(target),tail=[];
  while(!lstatOrNull(at)){const parent=path.dirname(at);if(parent===at)fail();tail.unshift(path.basename(at));at=parent;}
  const st=fs.lstatSync(at);if(!st.isDirectory()||st.isSymbolicLink())fail('本机品牌数据目录不能为链接或文件。');
  return path.join(fs.realpathSync.native(at),...tail);
}
function initializeBrandIdentity(app,brand,{userDataOverride,apiOverride}={}){
  brand=validateBrandConfig(brand);
  const apiBase=resolveBrandApiBase(brand,apiOverride);
  if(app.isPackaged===true&&!originAllowed(apiBase))fail('正式桌面客户端的机构服务地址须为纯 HTTPS origin 或本机回环 HTTP。');
  if(isDefaultBrand(brand)){
    if(userDataOverride){
      const explicit=path.resolve(userDataOverride);fs.mkdirSync(explicit,{recursive:true});verifyBrandStorage(explicit,brand);app.setPath('userData',explicit);
    }
    // Avoid getPath('userData') before setName, preserving the historical
    // Electron default directory and all existing original-brand data.
    app.setName(brand.product_name);
    return {brand,apiBase,userData:userDataOverride?path.resolve(userDataOverride):null};
  }
  const appData=app.getPath('appData');
  if(typeof appData!=='string'||!path.isAbsolute(appData))fail('无法确定白标数据目录。');
  const anchor=fs.realpathSync.native(appData);
  if(userDataOverride&&(typeof userDataOverride!=='string'||!path.isAbsolute(userDataOverride)))fail('白标数据目录覆盖须为绝对路径。');
  const target=prospectiveCanonical(userDataOverride||path.join(anchor,brandUserDataName(brand)));
  const stock=path.join(anchor,DEFAULT.product_name);
  if(inside(stock,target)||inside(target,stock))fail('白标数据目录不能与原品牌重叠。');
  // Refuse nested directories within an already branded root as well.
  for(let p=path.dirname(target);;p=path.dirname(p)){
    if(lstatOrNull(path.join(p,MARKER)))fail('白标数据目录不能嵌在其他品牌目录内。');
    if(path.dirname(p)===p)break;
  }
  fs.mkdirSync(target,{recursive:true,mode:0o700});
  const root=fs.realpathSync.native(target);
  if(root!==target||inside(stock,root)||inside(root,stock))fail('白标数据目录实际位置不安全。');
  const marker=path.join(root,MARKER);
  if(!lstatOrNull(marker)){
    if(fs.readdirSync(root).length!==0)fail('白标数据目录已有未确认归属的文件，不会自动导入。');
    let fd;try{fd=fs.openSync(marker,'wx',0o600);fs.writeFileSync(fd,markerContents(brand),'utf8');fs.fsyncSync(fd);}
    catch(e){if(e.code!=='EEXIST')fail('无法安全创建白标数据目录标记。');}
    finally{if(fd!==undefined)fs.closeSync(fd);}
  }
  verifyBrandStorage(root,brand);
  app.setPath('userData',root);app.setName(brand.product_name);
  return {brand,apiBase,userData:root};
}
module.exports={validateBrandConfig,loadBrandConfig,resolveBrandApiBase,brandUserDataName,initializeBrandIdentity,verifyBrandStorage,isDefaultBrand};
