// Shared institution security boundary, independent of any account product.
// Secure HTTPS or a browser-verified loopback development origin only.
export function institutionSecureTransport(location,isSecureContext){
 if(!location||isSecureContext!==true)return false;
 const protocol=location.protocol,host=String(location.hostname||'').toLowerCase();
 return protocol==='https:'||(protocol==='http:'&&['localhost','127.0.0.1','::1','[::1]'].includes(host));
}
