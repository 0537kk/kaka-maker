// Canonical immutable INTERNAL contract-draft versions. This module only
// binds reviewed plaintext and metadata to a verified institution ID. It
// provides neither an electronic signature, a seal, nor legal verification.
import crypto from 'node:crypto';
import {HttpError} from './crud.js';

export const CONTRACT_VERSION_LIMITS=Object.freeze({title:120,party:160,terms:20000,terms_utf8_bytes:64*1024,amount_fen:1000000000000});
const FIELDS=Object.freeze(['title','party_a','party_b','start_date','end_date','amount_fen','terms']);
const REQUIRED=FIELDS.filter(key=>key!=='amount_fen');
const allowed=new Set(FIELDS);
const invalid=()=>new HttpError(400,'合同草稿的字段、文本、日期或金额不符合要求。','invalid_contract_version');
const corrupt=()=>new HttpError(409,'合同版本内容或归属的完整性无法确认，请联系管理员核对。','contract_integrity_failed');
const object=o=>o!==null&&typeof o==='object'&&(Object.getPrototypeOf(o)===Object.prototype||Object.getPrototypeOf(o)===null);
const validOrg=id=>Number.isSafeInteger(id)&&id>0;

function ownValue(o,key,required=true){
  const d=Object.getOwnPropertyDescriptor(o,key);
  if(!d){if(required)throw invalid();return undefined;}
  // Never invoke accessors or derive reviewed data from prototype properties.
  if(!Object.hasOwn(d,'value'))throw invalid();
  return d.value;
}
function validText(s,{multiline=false}={}){
  // Reject unsafe/invisible controls rather than removing them and hashing a
  // silently different document. Preserve meaningful joiners, combining
  // characters, visible punctuation, and the exact whitespace of terms.
  if(typeof s!=='string'||!s.isWellFormed()||
     /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/u.test(s)||
     !multiline&&/[\t\n\u2028\u2029]/u.test(s))throw invalid();
}
function name(value,max){
  if(typeof value!=='string'||value.length>max+1024)throw invalid();
  validText(value);
  const s=value.trim();
  if(!s.length||s.length>max)throw invalid();
  return s;
}
function termsText(value){
  if(typeof value!=='string'||value.length>CONTRACT_VERSION_LIMITS.terms*2)throw invalid();
  // CRLF is the single allowed canonicalization of clause text. A lone CR
  // is rejected, not silently converted. Leading/trailing spaces, blank
  // lines, tabs and Unicode normalization differences are hash-significant.
  const s=value.replace(/\r\n/g,'\n');
  validText(s,{multiline:true});
  if(!s.trim()||s.length>CONTRACT_VERSION_LIMITS.terms||Buffer.byteLength(s,'utf8')>CONTRACT_VERSION_LIMITS.terms_utf8_bytes)throw invalid();
  return s;
}
function calendarDate(value){
  if(typeof value!=='string'||value.length!==10)throw invalid();
  const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if(!m)throw invalid();
  const year=Number(m[1]),month=Number(m[2]),day=Number(m[3]);
  const leap=year%4===0&&(year%100!==0||year%400===0),days=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31];
  if(year<1||month<1||month>12||day<1||day>days[month-1])throw invalid();
  return value;
}
function amount(value){
  if(value===undefined||value===null)return null;
  if(!Number.isSafeInteger(value)||value<0||value>CONTRACT_VERSION_LIMITS.amount_fen)throw invalid();
  return value===0?0:value; // one canonical representation for zero, including -0
}
function canonicalHash(orgId,v){
  // Fixed UTF-8 JSON order; all fields and the server-derived tenant are
  // included, even a null amount. Do not use request object enumeration.
  const canonical={org_id:orgId,title:v.title,party_a:v.party_a,party_b:v.party_b,start_date:v.start_date,end_date:v.end_date,amount_fen:v.amount_fen,terms:v.terms};
  return crypto.createHash('sha256').update(JSON.stringify(canonical),'utf8').digest('hex');
}
export function parseContractVersion(input,options={}){
  try{
    const orgId=ownValue(options,'orgId');
    if(!validOrg(orgId)||!object(input)||Reflect.ownKeys(input).some(key=>!allowed.has(key))||REQUIRED.some(key=>!Object.hasOwn(input,key)))throw invalid();
    const title=name(ownValue(input,'title'),CONTRACT_VERSION_LIMITS.title),
      party_a=name(ownValue(input,'party_a'),CONTRACT_VERSION_LIMITS.party),
      party_b=name(ownValue(input,'party_b'),CONTRACT_VERSION_LIMITS.party),
      start_date=calendarDate(ownValue(input,'start_date')),
      end_date=calendarDate(ownValue(input,'end_date')),
      amount_fen=amount(ownValue(input,'amount_fen',false)),
      terms=termsText(ownValue(input,'terms'));
    if(start_date>end_date)throw invalid();
    const v={title,party_a,party_b,start_date,end_date,amount_fen,terms};
    return Object.freeze({...v,content_hash:canonicalHash(orgId,v)});
  }catch{throw invalid();}
}
export function verifyContractVersion(row,orgId){
  try{
    if(!validOrg(orgId)||!object(row)||ownValue(row,'org_id')!==orgId)throw corrupt();
    const hash=ownValue(row,'content_hash');
    if(typeof hash!=='string'||!/^[a-f0-9]{64}$/.test(hash))throw corrupt();
    // DB rows may include IDs, counters and timestamps. Every reviewed
    // content field must nevertheless be present and already canonical, so
    // a tampered stored value cannot match only after normalization.
    const input=Object.fromEntries(FIELDS.map(key=>[key,ownValue(row,key)]));
    const v=parseContractVersion(input,{orgId});
    if(FIELDS.some(key=>!Object.is(input[key],v[key]))||v.content_hash!==hash)throw corrupt();
    return true;
  }catch{throw corrupt();}
}
