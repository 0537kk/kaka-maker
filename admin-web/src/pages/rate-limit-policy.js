// The backend owns scope canonicalization and current effective rule choice.
// The form may create only recognized canonical scopes and exact integers.
export const RATE_MIN=1,RATE_MAX=10000;
export const RATE_SCOPES=Object.freeze([
 {value:'course_access',label:'课程访问',description:'受限的课程读取请求'},
 {value:'ai_request',label:'AI 请求',description:'新的 AI 请求（不等于套餐或单堂课额度）'},
 {value:'works_publish',label:'作品发布',description:'受限的作品发布操作'},
]);
const scopeSet=new Set(RATE_SCOPES.map(s=>s.value));
export function parseRateLimit(raw){
 const n=typeof raw==='number'?raw:typeof raw==='string'&&/^[1-9]\d*$/.test(raw)?Number(raw):NaN;
 if(!Number.isSafeInteger(n)||n<RATE_MIN||n>RATE_MAX)throw Error('每分钟上限必须为 1–10000 的整数，不会自动取整。');
 return n;
}
export function changedDefaultRate(value,old){
 if(String(value??'')===String(old??''))return null;
 return parseRateLimit(value);
}
export const canonicalRateScope=s=>scopeSet.has(s)?s:null;
export const rateScopeLabel=s=>RATE_SCOPES.find(x=>x.value===s)?.label||'未知范围（未生效）';
export const enabledRule=r=>r?.enabled===1||r?.enabled===true;
export function rateRulePatch(form,existing=null){
 const id=typeof form.org_id==='number'?form.org_id:typeof form.org_id==='string'&&/^[1-9]\d*$/.test(form.org_id)?Number(form.org_id):NaN;
 if(!Number.isSafeInteger(id)||id<1)throw Error('请选择要限流的机构。');
 if(existing&&id!==existing.org_id)throw Error('既有限流规则不能迁移到其他机构。');
 const scope=canonicalRateScope(form.scope);if(!scope)throw Error('请选择明确的限流范围。');
 if(typeof form.enabled!=='boolean')throw Error('请明确设置规则是否启用。');
 const out={max_per_minute:parseRateLimit(form.max_per_minute),enabled:form.enabled?1:0};
 if(!existing)return {org_id:id,scope,...out};
 return {...(scope!==existing.scope_canonical?{scope}:{}),...out};
}
export function retryAfterSeconds(value){
 if(typeof value!=='string'||!/^\d{1,5}$/.test(value))return null;
 const n=Number(value);return Number.isSafeInteger(n)&&n>=1&&n<=86400?n:null;
}
export function rateLimitMessage(code,retry){
 if(code!=='org_rate_limited')return null;
 const seconds=Number.isSafeInteger(retry)&&retry>0&&retry<=86400?retry:null;
 return '本机构该类操作过于频繁，当前请求未完成。'+(seconds===null?'请稍后手动重试。':'请等待 '+seconds+' 秒后手动重试。');
}
export const RATE_PRECEDENCE='每分钟上限由服务端按机构与范围实时核验。存在多个有效启用的同范围规则时取最小值；没有有效启用的规则时才使用平台默认。停用或删除不会取消限流，也不会改变其他适用规则。';
function validDefaults(defaults){
 if(!defaults||typeof defaults!=='object')return null;
 try{if(RATE_SCOPES.some(x=>typeof defaults[x.value]!=='number'))return null;const out=Object.fromEntries(RATE_SCOPES.map(x=>[x.value,parseRateLimit(defaults[x.value])]));return new Set(Object.values(out)).size===1?out:null;}catch{return null;}
}
export function verifiedRatePolicy(data){
 if(!data||data.window_seconds!==60||data.min!==RATE_MIN||data.max!==RATE_MAX||typeof data.default_valid!=='boolean'||!Array.isArray(data.scopes)||data.scopes.length!==3||new Set(data.scopes.map(s=>s?.scope)).size!==3||data.scopes.some(s=>!canonicalRateScope(s?.scope)))return null;
 const defaults=validDefaults(data.defaults);return defaults?{...data,defaults}:null;
}
const validIds=a=>Array.isArray(a)&&a.every(x=>Number.isSafeInteger(x)&&x>0)&&new Set(a).size===a.length;
export function verifiedEffectiveRate(data,orgId){
 if(!data||data.org_id!==Number(orgId)||!Number.isSafeInteger(data.org_id)||data.org_id<1||typeof data.default_valid!=='boolean'||!Array.isArray(data.scopes)||data.scopes.length!==3)return null;
 const defaults=validDefaults(data.defaults),seen=new Set();
 if(!defaults)return null;
 for(const row of data.scopes){
  if(!row||!canonicalRateScope(row.scope)||seen.has(row.scope)||!['override','default'].includes(row.source)||!validIds(row.active_rule_ids)||!validIds(row.invalid_rule_ids)||typeof row.legacy_conflicts!=='boolean')return null;
  try{if(typeof row.max_per_minute!=='number'||parseRateLimit(row.max_per_minute)!==row.max_per_minute)return null;}catch{return null;}
  if(row.source==='default'&&(row.active_rule_ids.length!==0||row.max_per_minute!==defaults[row.scope])||row.source==='override'&&row.active_rule_ids.length===0)return null;
  seen.add(row.scope);
 }
 return {org_id:data.org_id,defaults,default_valid:data.default_valid,scopes:data.scopes};
}
const RULE_ERRORS={
 invalid_rate_limit:'每分钟上限须为 1–10000 的整数，请重新核对。',
 invalid_rate_scope:'请选择已支持的明确限流范围。',
 rate_rule_conflict:'该机构已经存在相同限流范围的规则（含已停用或旧映射），请编辑已有规则。',
 rate_rule_org_immutable:'既有规则不能迁移到其他机构；请为目标机构新增规则。',
};
export function rateConfigError(code){return Object.hasOwn(RULE_ERRORS,code)?RULE_ERRORS[code]:null;}
