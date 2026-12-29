// Operational service dates are Beijing calendar dates, not timestamps or
// signed legal contract documents. Capacity/usage is authoritative server
// state; missing or inconsistent usage never becomes a fabricated zero.
const int=n=>Number.isSafeInteger(n)&&n>=0;
export const SERVICE_DATE_HINT='YYYY-MM-DD · 北京时间（Asia/Shanghai）；开始日及结束日均包含当天，留空表示该边界不限。';
export const SEAT_HINT='非负整数，0 表示无席位；已启用的教师/学员占用席位，实际新增、启用和恢复由服务端实时核验。';
export function parseServiceDate(raw,label='运营服务日期'){
 if(raw===undefined||raw===null||raw==='')return null;
 if(typeof raw!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(raw))throw Error(label+'须为 YYYY-MM-DD 格式（北京时间），或留空表示不限。');
 const [year,month,day]=raw.split('-').map(Number),leap=year%4===0&&(year%100!==0||year%400===0);
 const days=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31];
 if(year<1||month<1||month>12||day<1||day>days[month-1])throw Error(label+'不是有效的日历日期，请重新填写 YYYY-MM-DD。');
 return raw;
}
export function serviceWindowPayload(form={}){
 const start=parseServiceDate(form.contract_start,'运营服务开始日期'),end=parseServiceDate(form.contract_end,'运营服务结束日期');
 if(start&&end&&start>end)throw Error('运营服务结束日期不能早于开始日期。');
 return {contract_start:start,contract_end:end};
}
export function changedServiceWindow(form,existing=null){
 const next=serviceWindowPayload(form);
 if(!existing)return next;
 return Object.fromEntries(Object.entries(next).filter(([key,value])=>value!==(existing[key]??null)));
}
export function parseSeatCapacity(raw,label='席位数'){
 const n=typeof raw==='number'?raw:typeof raw==='string'&&/^\d+$/.test(raw)?Number(raw):NaN;
 if(!int(n))throw Error(label+'须为非负安全整数；无席位请明确填写 0。');
 return n;
}
export function changedSeatCapacity(form,existing=null){
 const out={};
 for(const [key,label] of [['seats_teacher','教师席位数'],['seats_student','学员席位数']]){
   const value=form[key];
   // Omit untouched fields on edit, even if old records are over capacity or
   // have a malformed historic value. A deliberate correction must validate.
   if(existing&&String(value??'')===String(existing[key]??''))continue;
   const capacity=parseSeatCapacity(value,label);
   if(!existing||capacity!==existing[key])out[key]=capacity;
 }
 return out;
}
export function capacityLabel(n){return int(n)?n===0?'0（无席位）':n.toLocaleString('zh-CN'):'配置异常，需平台核对';}
export function seatUsage(entitlements,role){
 const u=entitlements?.[role],unknown={known:false,value:'—',hint:'席位用量尚未核对，请刷新后以服务端为准。',over:false,zero:false};
 if(!u||!int(u.used)||!int(u.remaining)||typeof u.over_capacity!=='boolean')return unknown;
 if(u.capacity===null){
   if(u.remaining!==0||u.over_capacity!==true)return unknown;
   return {known:true,value:u.used,hint:'席位配置异常 · 暂不可新增，请平台管理员修复。',over:true,zero:false,capacity:null,remaining:0,invalid:true};
 }
 if(!int(u.capacity)||u.remaining!==Math.max(0,u.capacity-u.used)||u.over_capacity!==(u.used>u.capacity))return unknown;
 const hint=u.over_capacity?`上限 ${u.capacity} · 历史超额 ${u.used-u.capacity} · 可新增 0`:
   u.capacity===0?'上限 0（无席位） · 可新增 0':`上限 ${u.capacity} · 可新增 ${u.remaining}`;
 return {known:true,value:u.used,hint,over:u.over_capacity,zero:u.capacity===0,capacity:u.capacity,remaining:u.remaining,invalid:false};
}
const SERVICE_STATES={
 active:['服务期限内','green'],
 not_started:['服务期限尚未开始','amber'],
 expired:['服务期限已结束','red'],
 unavailable:['服务日期配置异常','red'],
};
export function serviceWindowView(raw={}){
 if(!raw||!Object.hasOwn(raw,'contract_start')||!Object.hasOwn(raw,'contract_end'))return {period:'服务日期尚未核对，请刷新后以服务端为准。',state:'unknown',label:'服务状态未核对',tone:'gray'};
 let period,state;
 try{const {contract_start,contract_end}=serviceWindowPayload(raw);period=`${contract_start||'不限开始'} ～ ${contract_end||'不限结束'}（含结束日，北京时间）`;}
 catch{period='服务日期格式异常，请平台管理员人工核对并修正。';state='unavailable';}
 state=state|| (Object.hasOwn(SERVICE_STATES,raw.contract_state)?raw.contract_state:'unknown');
 const [label,tone]=SERVICE_STATES[state]||['服务状态未核对','gray'];
 return {period,state,label,tone};
}
const messages={
 seat_limit_reached:'该角色席位已用满或没有可新增名额（包括历史超额）；本次操作未完成。请联系平台增加席位，或核对不再使用的已启用账号。',
 invalid_seat_capacity:'席位数须为明确的非负安全整数，0 表示无席位。',
 seat_capacity_below_usage:'不能将席位降低到当前已启用账号用量以下。请核对在用账号并调整上限。',
 org_service_not_started:'机构运营服务期限尚未开始（北京时间），请联系平台管理员核对开始日期后重新登录。',
 org_service_expired:'机构运营服务期限已结束（北京时间，含结束日），请联系平台管理员续期后重新登录。',
 org_service_window_invalid:'机构运营服务日期配置无效，请平台管理员核对 YYYY-MM-DD 日期及开始、结束顺序。',
};
export function institutionOperationError(error){return Object.hasOwn(messages,error?.code)?messages[error.code]:(error?.message||'操作未完成，请稍后核对。');}
export const isSeatConflict=error=>['seat_limit_reached','seat_capacity_below_usage','invalid_seat_capacity'].includes(error?.code);
