// Only local web development may offer synthetic login shortcuts. This
// public read never uses the authenticated API helper, cookies or a token.
export function localDemoOrigin(location){
 try{const u=new URL(location.href);return ['http:','https:'].includes(u.protocol)&&!u.username&&!u.password&&['localhost','127.0.0.1','[::1]'].includes(u.hostname)?u.origin:null;}catch{return null;}
}
export async function readDemoStatus(location=globalThis.location,fetchImpl=globalThis.fetch){
 const origin=localDemoOrigin(location);if(!origin)return false;
 const url=origin+'/api/auth/demo-status';let reader;
 try{
  const response=await fetchImpl('/api/auth/demo-status',{method:'GET',headers:{Accept:'application/json'},credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(5000)});
  if(response.status!==200||response.redirected===true||response.url&&response.url!==url||!response.body||
     !/^application\/json(?:\s*;|$)/i.test(response.headers?.get('content-type')||''))return false;
  const len=response.headers.get('content-length');if(len!==null&&(!/^\d{1,5}$/.test(len)||Number(len)>2048))return false;
  reader=response.body.getReader();const decoder=new TextDecoder('utf-8',{fatal:true});let text='',size=0;
  for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>2048)return false;text+=decoder.decode(value,{stream:true});}text+=decoder.decode();
  // Exact tiny DTO, excluding duplicate keys/unknown fields/coercions.
  return /^[ \t\r\n]*\{[ \t\r\n]*"data"[ \t\r\n]*:[ \t\r\n]*\{[ \t\r\n]*"enabled"[ \t\r\n]*:[ \t\r\n]*true[ \t\r\n]*\}[ \t\r\n]*\}[ \t\r\n]*$/.test(text);
 }catch{return false;}finally{if(reader){try{await reader.cancel();}catch{}try{reader.releaseLock();}catch{}}}
}
