// The public status endpoint never accepts a destination or credential from
// the renderer. A packaged/remote/white-label app cannot read demo readiness.
'use strict';
const {parseStrictJson}=require('./signed-update.cjs');
const {TextDecoder}=require('node:util');
const PATH='/api/auth/demo-status';
function localEndpoint(base,{packaged,nodeEnv,defaultBrand}={}){
 if(packaged||!defaultBrand||(nodeEnv&&nodeEnv!=='development'&&nodeEnv!=='test'))return null;
 try{
  const u=new URL(base);
  if(u.origin!==base||u.username||u.password||u.search||u.hash||!['http:','https:'].includes(u.protocol)||!['localhost','127.0.0.1','[::1]'].includes(u.hostname))return null;
  return u.origin+PATH;
 }catch{return null;}
}
function exact(x,keys){return x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===keys.join(',');}
async function checkedDemoStatus(url,fetchImpl){
 if(!url||typeof fetchImpl!=='function')return false;
 let reader;
 try{
  const response=await fetchImpl(url,{method:'GET',headers:{Accept:'application/json'},credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(5000)});
  if(response.status!==200||response.redirected===true||response.url&&response.url!==url||!response.body||
     !/^application\/json(?:\s*;|$)/i.test(response.headers?.get('content-type')||''))return false;
  const len=response.headers.get('content-length');if(len!==null&&(!/^\d{1,5}$/.test(len)||Number(len)>2048))return false;
  reader=response.body.getReader();const chunks=[];let size=0;
  for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>2048)return false;chunks.push(Buffer.from(value));}
  const raw=parseStrictJson(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks,size)));
  return exact(raw,['data'])&&exact(raw.data,['enabled'])&&raw.data.enabled===true;
 }catch{return false;}finally{if(reader){try{await reader.cancel();}catch{}try{reader.releaseLock();}catch{}}}
}
module.exports={localEndpoint,checkedDemoStatus};
