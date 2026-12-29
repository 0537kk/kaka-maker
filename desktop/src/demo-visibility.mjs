// Renderer defense in depth. The native bridge repeats these checks and
// reads only the fixed public local endpoint without any bearer credentials.
export function localDemoEligible(info,defaultBrand){
 if(!defaultBrand||info?.isPackaged!==false||typeof info.apiBase!=='string')return false;
 try{const u=new URL(info.apiBase);return u.origin===info.apiBase&&!u.username&&!u.password&&['http:','https:'].includes(u.protocol)&&['localhost','127.0.0.1','[::1]'].includes(u.hostname);}catch{return false;}
}
export const verifiedDemoStatus=value=>Boolean(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).join(',')==='enabled'&&value.enabled===true);
