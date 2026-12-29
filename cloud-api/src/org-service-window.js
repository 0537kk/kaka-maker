// Operational service dates, not the immutable offline-signed contract record.
// A start or end bound is inclusive for the whole calendar day in Asia/Shanghai.
import { HttpError } from './crud.js';

const INVALID=Object.freeze({code:'org_service_window_invalid',message:'机构服务期限配置无效，请联系平台管理员'});
const NOT_STARTED=Object.freeze({code:'org_service_not_started',message:'机构服务期限尚未开始，请联系平台管理员'});
const EXPIRED=Object.freeze({code:'org_service_expired',message:'机构服务期限已到期，请联系平台管理员续期'});
const datePattern=/^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;
const shanghaiDate=new Intl.DateTimeFormat('en-US',{
  timeZone:'Asia/Shanghai',calendar:'gregory',numberingSystem:'latn',
  year:'numeric',month:'2-digit',day:'2-digit',era:'short',
});
function dateBound(value){
  if(value==null||value==='')return null;
  const match=typeof value==='string'&&value.length===10&&datePattern.exec(value);
  if(!match)throw new HttpError(400,INVALID.message,INVALID.code);
  const y=Number(match[1]),m=Number(match[2]),d=Number(match[3]);
  const leap=y%4===0&&(y%100!==0||y%400===0);
  const days=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31];
  if(y<1||m<1||m>12||d<1||d>days[m-1])throw new HttpError(400,INVALID.message,INVALID.code);
  return value;
}
export function validateOrgServiceWindow(start,end){
  const contract_start=dateBound(start),contract_end=dateBound(end);
  if(contract_start!==null&&contract_end!==null&&contract_start>contract_end)
    throw new HttpError(400,INVALID.message,INVALID.code);
  return {contract_start,contract_end};
}
export function orgServiceError(org,now=Date.now()){
  try{
    // Missing columns must not silently mean unlimited service; caller must read
    // both authoritative DB fields. Explicit SQL NULL and exact '' are open.
    if(!org||!Object.hasOwn(org,'contract_start')||!Object.hasOwn(org,'contract_end')||
       org.contract_start===undefined||org.contract_end===undefined)
      return INVALID;
    const {contract_start,contract_end}=validateOrgServiceWindow(org.contract_start,org.contract_end);
    if(!(typeof now==='number'||now instanceof Date))return INVALID;
    const values=Object.fromEntries(shanghaiDate.formatToParts(now).map(part=>[part.type,part.value]));
    if(values.era!=='AD')return INVALID;
    const today=dateBound(values.year.padStart(4,'0')+'-'+values.month+'-'+values.day);
    if(contract_start!==null&&today<contract_start)return NOT_STARTED;
    if(contract_end!==null&&today>contract_end)return EXPIRED;
    return null;
  }catch{return INVALID;}
}
