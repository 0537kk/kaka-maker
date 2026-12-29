// A login entitlement is an absolute instant, not an organization contract
// date or a purchased package. UI uses fixed Beijing UTC+08:00 so neither
// OS timezone nor daylight saving changes the submitted instant.
const OFFSET_MS=8*60*60*1000;
const CANONICAL=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
export const ACCOUNT_EXPIRY_HINT='北京时间（UTC+08:00）；到达该时刻即不可登录，已登录会话也会失效。无限期表示不设账号时限，不代表套餐或机构服务永不过期。';
export const ACCOUNT_SEAT_EXPIRY_HINT='账号到期不会自动释放席位；到期的已启用教师和学员仍占席位，须另行明确停用。';
const invalidInput=()=>Error('请填写有效的账号到期时间（北京时间 UTC+08:00），或明确选择无限期。');
function canonicalInstant(value){
 if(typeof value!=='string'||!CANONICAL.test(value)||value.startsWith('0000-'))return null;
 const time=Date.parse(value);
 return Number.isFinite(time)&&new Date(time).toISOString()===value?time:null;
}
function beijingLocal(utcMs){
 const local=new Date(utcMs+OFFSET_MS).toISOString();
 return CANONICAL.test(local)&&!local.startsWith('0000-')?local.slice(0,-1):null;
}
export function beijingExpiryToUtc(raw){
 const m=typeof raw==='string'&&/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(raw);
 if(!m||m[0]!==raw)throw invalidInput();
 const wall=m[1]+':'+(m[2]||'00')+'.'+(m[3]||'').padEnd(3,'0')+'Z',ms=canonicalInstant(wall);
 if(ms===null)throw invalidInput();
 const utc=new Date(ms-OFFSET_MS).toISOString();
 if(canonicalInstant(utc)===null)throw invalidInput();
 return utc;
}
export function accountExpiryDraft(original,{creating=false}={}){
 if(creating)return {mode:'unlimited',local:'',original:undefined,creating:true};
 if(original===null)return {mode:'unlimited',local:'',original,creating:false};
 const ms=canonicalInstant(original),local=ms===null?null:beijingLocal(ms);
 return {mode:local===null?'preserve':'limited',local:local||'',original,creating:false};
}
export function accountExpiryPayload(draft,{key='account_expires_at'}={}){
 if(!draft||draft.mode==='preserve'){
   if(draft?.creating)throw invalidInput();
   return {};
 }
 let value;
 if(draft.mode==='unlimited')value=null;
 else if(draft.mode==='limited')value=beijingExpiryToUtc(draft.local);
 else throw invalidInput();
 return !draft.creating&&value===draft.original?{}:{[key]:value};
}
export function accountExpiryView(value,now=Date.now()){
 if(value===null)return {state:'unlimited',label:'无限期',tone:'gray',time:''};
 if(value===undefined)return {state:'unknown',label:'有效期未核对',tone:'gray',time:''};
 const ms=canonicalInstant(value);
 if(ms===null)return {state:'invalid',label:'有效期配置异常',tone:'red',time:''};
 const local=beijingLocal(ms),ended=ms<=now;
 return {state:ended?'expired':'active',label:ended?'账号已到期':'未到期',tone:ended?'red':'green',time:local?local.replace('T',' ')+'（北京时间）':value+'（UTC）'};
}
const errors={
 account_expired:'账号有效期已到期，请联系管理员续期后重新登录。',
 account_expiry_invalid:'账号有效期配置无效，请管理员核对准确到期时间或设为无限期。',
 last_permanent_admin:'平台必须至少保留一名正常启用的永久无限期平台管理员；此操作未完成。',
};
export function accountExpiryError(error){return Object.hasOwn(errors,error?.code)?errors[error.code]:(error?.message||'操作未完成，请稍后核对。');}
