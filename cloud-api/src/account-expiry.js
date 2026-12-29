// Absolute account validity is independent from the organization's calendar
// service window, account status, package and historical valid_until fields.
import {HttpError} from './crud.js';
const INVALID=Object.freeze({code:'account_expiry_invalid',message:'账号有效期配置无效，请联系管理员'});
const EXPIRED=Object.freeze({code:'account_expired',message:'账号有效期已到期，请联系管理员续期'});
const canonical=/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/;
const explicit=/^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.([0-9]{1,3}))?(Z|([+-])([0-9]{2}):([0-9]{2}))$/;
function invalid(){throw new HttpError(400,INVALID.message,INVALID.code);}
export function normalizeAccountExpiry(value){
 if(value===null)return null;
 const m=typeof value==='string'&&value.length>=20&&value.length<=29&&explicit.exec(value);
 if(!m||m[0]!==value)invalid();
 const [,ys,mos,ds,hs,mins,ss,,zone,,offsetH,offsetM]=m;
 const y=Number(ys),mo=Number(mos),day=Number(ds),h=Number(hs),min=Number(mins),sec=Number(ss);
 const leap=y%4===0&&(y%100!==0||y%400===0),days=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31];
 if(y<1||mo<1||mo>12||day<1||day>days[mo-1]||h>23||min>59||sec>59)invalid();
 if(zone!=='Z'){
  const oh=Number(offsetH),om=Number(offsetM);
  if(oh>14||om>59||oh===14&&om!==0||zone==='-00:00')invalid();
 }
 const ms=Date.parse(value);
 if(!Number.isFinite(ms))invalid();
 const result=new Date(ms).toISOString();
 if(result.length!==24||!canonical.test(result)||result.startsWith('0000-'))invalid();
 return result;
}
// Retain a single validator under both descriptive names for route integrations.
export const validateAccountExpiry=normalizeAccountExpiry;
export function persistedAccountExpiryMs(value){
 if(value===null)return null;
 if(typeof value!=='string'||value.length!==24||!canonical.test(value)||normalizeAccountExpiry(value)!==value)invalid();
 return Date.parse(value);
}
export function accountExpiryError(user,nowMs=Date.now()){
 try{
  if(!user||!Object.hasOwn(user,'account_expires_at')||!Number.isSafeInteger(nowMs))return INVALID;
  const end=persistedAccountExpiryMs(user.account_expires_at);
  return end!==null&&nowMs>=end?EXPIRED:null;
 }catch{return INVALID;}
}
