// Organization-wide authorized admission, persisted independently of sessions
// and provider/billing state. Sliding 60 seconds, serialized in SQLite.
import {row,rows,run,tx,insertRow,now} from './db.js';
import {HttpError} from './crud.js';
export const RATE_SCOPES=Object.freeze([{scope:'course_access',label:'课程访问'},{scope:'ai_request',label:'新增 AI 请求'},{scope:'works_publish',label:'作品公开发布'}]);
const names=new Set(RATE_SCOPES.map(x=>x.scope)),WINDOW=60000,DEFAULT=60,MAX=10000,MIN=1;
export function canonicalRateScope(s) {
 if(names.has(s))return s;
 if(s==='org'||s==='课程访问')return 'course_access';
 if(s==='ai_chat')return 'ai_request';
 return null;
}
const validLimit=n=>Number.isSafeInteger(n)&&n>=MIN&&n<=MAX;
const validEnabled=n=>n===0||n===1;
const validOrg=id=>Number.isSafeInteger(id)&&id>0;
const invalidLimit=()=>new HttpError(400,'每分钟访问上限须为1–10000的整数','invalid_rate_limit');
const invalidScope=()=>new HttpError(400,'请选择已支持的限流范围','invalid_rate_scope');
export function validateRateDefault(v){if(!validLimit(v))throw invalidLimit();return v;}
export function ratePolicy(db){
 const setting=row(db,"SELECT value_json FROM platform_settings WHERE key='access.rate_limit_default'");
 let configured=DEFAULT,valid=true;
 if(setting){try{configured=JSON.parse(setting.value_json);valid=validLimit(configured);}catch{valid=false;}}
 const n=valid?configured:DEFAULT;
 return {window_seconds:60,min:MIN,max:MAX,defaults:Object.fromEntries(RATE_SCOPES.map(x=>[x.scope,n])),default_valid:valid,scopes:RATE_SCOPES.map(x=>({...x}))};
}
function isRuleValid(r){return !!canonicalRateScope(r.scope)&&validOrg(r.org_id)&&validLimit(r.max_per_minute)&&validEnabled(r.enabled);}
export function presentRateRule(db,r){
 const canonical=canonicalRateScope(r.scope);
 return {...r,scope_canonical:canonical,rule_valid:isRuleValid(r)&&!!row(db,'SELECT id FROM orgs WHERE id=?',[r.org_id]),legacy:canonical===null||r.scope!==canonical};
}
function effectiveOne(all,scope,fallback){
 const matching=all.filter(r=>canonicalRateScope(r.scope)===scope),valid=matching.filter(r=>isRuleValid(r)&&r.enabled===1);
 return {scope,max_per_minute:valid.length?valid.reduce((m,r)=>Math.min(m,r.max_per_minute),MAX):fallback,source:valid.length?'override':'default',active_rule_ids:valid.map(r=>r.id),legacy_conflicts:valid.length>1,invalid_rule_ids:matching.filter(r=>!isRuleValid(r)).map(r=>r.id)};
}
export function effectiveRatePolicy(db,orgId){
 if(!validOrg(orgId)||!row(db,'SELECT id FROM orgs WHERE id=?',[orgId]))throw new HttpError(404,'机构不存在','not_found');
 const policy=ratePolicy(db),all=rows(db,'SELECT * FROM rate_limits WHERE org_id=? ORDER BY id',[orgId]);
 return {org_id:orgId,defaults:policy.defaults,default_valid:policy.default_valid,scopes:RATE_SCOPES.map(x=>effectiveOne(all,x.scope,policy.defaults[x.scope]))};
}
export function validateRateRule(db,raw,data,existing){
 const supplied=(k)=>Object.hasOwn(raw,k);
 const orgId=supplied('org_id')?raw.org_id:existing?.org_id;
 if(!validOrg(orgId)||!row(db,'SELECT id FROM orgs WHERE id=?',[orgId]))throw new HttpError(400,'限流规则必须指定有效机构','invalid_org');
 if(existing&&existing.org_id!==orgId)throw new HttpError(409,'限流规则所属机构不可变更','rate_rule_org_immutable');
 const scope=supplied('scope')?raw.scope:existing?.scope;
 if(supplied('scope')&&!names.has(scope))throw invalidScope();
 const canonical=canonicalRateScope(scope);
 const enabled=supplied('enabled')?(raw.enabled===true?1:raw.enabled===false?0:raw.enabled):(existing?.enabled??1);
 if(!validEnabled(enabled))throw new HttpError(400,'启用状态须为布尔值或0/1','invalid_rate_enabled');
 const limit=supplied('max_per_minute')?raw.max_per_minute:(existing?.max_per_minute??ratePolicy(db).defaults.course_access);
 if(supplied('max_per_minute')&&!validLimit(limit))throw invalidLimit();
 // Unknown or invalid legacy rows can be explicitly disabled/deleted, but
 // cannot be activated without choosing a supported scope and valid bound.
 if(!canonical&&(!existing||enabled===1))throw invalidScope();
 if(!validLimit(limit)&&(!existing||enabled===1))throw invalidLimit();
 if(canonical&&(!existing||canonicalRateScope(existing.scope)!==canonical)){
  const duplicate=rows(db,'SELECT id,scope FROM rate_limits WHERE org_id=? ORDER BY id',[orgId]).some(r=>r.id!==existing?.id&&canonicalRateScope(r.scope)===canonical);
  if(duplicate)throw new HttpError(409,'该机构已存在同范围限流规则，请编辑原规则','rate_rule_conflict');
 }
 data.org_id=orgId;data.scope=scope;data.max_per_minute=limit;data.enabled=enabled;data.updated_at=now();
}
export function admitOrgRate(db,orgId,scope,at=Date.now()){
 if(!validOrg(orgId)||!names.has(scope))throw new HttpError(403,'机构限流身份无效','forbidden');
 if(!Number.isSafeInteger(at)||at<0||at>8640000000000000)throw new HttpError(503,'机构限流时钟不可用','rate_limit_unavailable');
 return tx(db,()=>{
  const limit=effectiveRatePolicy(db,orgId).scopes.find(x=>x.scope===scope).max_per_minute;
  const cutoff=at-WINDOW;
  // The time index permits bounded cleanup of expired admissions across all
  // tenants. Each admitted hit is one row, rejected attempts are never counted.
  run(db,'DELETE FROM org_rate_events WHERE occurred_ms<=?',[cutoff]);
  const used=row(db,'SELECT COUNT(*) n,MIN(occurred_ms) oldest FROM org_rate_events WHERE org_id=? AND scope=? AND occurred_ms>?',[orgId,scope,cutoff]);
  if(Number(used.n)>=limit){
    const previous=row(db,'SELECT last_report_ms FROM org_rate_reports WHERE org_id=? AND scope=?',[orgId,scope])?.last_report_ms;
    if(previous===undefined||previous<=cutoff){
      run(db,'INSERT INTO org_rate_reports(org_id,scope,last_report_ms) VALUES(?,?,?) ON CONFLICT(org_id,scope) DO UPDATE SET last_report_ms=excluded.last_report_ms',[orgId,scope,at]);
      // At most one institutional representative anomaly in a minute. No actor,
      // address, URL, body, model inputs, private resources or per-denial growth.
      insertRow(db,'access_events',{org_id:orgId,kind:'rate_limit',detail:`scope=${scope}; max_per_minute=${limit}`,created_at:new Date(at).toISOString().slice(0,19).replace('T',' ')});
    }
    // For a live threshold reduction, enough older admissions must expire to
    // regain a slot; the oldest row alone would give a premature retry time.
    const offset=Number(used.n)-limit;
    const eligible=row(db,'SELECT occurred_ms FROM org_rate_events WHERE org_id=? AND scope=? AND occurred_ms>? ORDER BY occurred_ms,id LIMIT 1 OFFSET ?',[orgId,scope,cutoff,offset]).occurred_ms;
    return {allowed:false,retryAfter:Math.max(1,Math.ceil((eligible+WINDOW-at)/1000)),max_per_minute:limit,scope};
  }
  insertRow(db,'org_rate_events',{org_id:orgId,scope,occurred_ms:at});
  return {allowed:true,retryAfter:0,max_per_minute:limit,scope};
 });
}
export function enforceOrgRate(db,req,scope){
 // Only the authoritative post-guard identity establishes quota ownership.
 const who=req.user;
 if(!who||!['org_admin','teacher','student'].includes(who.role)||!validOrg(who.org_id))throw new HttpError(403,'机构限流身份无效','forbidden');
 const outcome=admitOrgRate(db,who.org_id,scope);
 if(!outcome.allowed){const e=new HttpError(429,`本机构该范围访问频率已达上限，请等待 ${outcome.retryAfter} 秒后重试`,'org_rate_limited');e.retryAfter=outcome.retryAfter;throw e;}
}
const coursePaths=new Set(['/api/org/courses','/api/org/courses/:id','/api/org/lessons/:id/prompt-board']);
const aiPaths=new Set(['/api/org/ai/voice-dialogue','/api/org/ai/chat','/api/org/ai/hermes/v1/chat/completions','/api/org/ai/hermes/meetings/:meetingId/v1/chat/completions',
 '/api/org/ai/hermes/models/kaka-code/v1/chat/completions','/api/org/ai/hermes/models/kaka-code/meetings/:meetingId/v1/chat/completions',
 '/api/org/ai/vision-analyze','/api/org/ai/vision-analyze/meetings/:meetingId','/api/org/ai/asr-transcribe','/api/org/ai/asr-transcribe/meetings/:meetingId',
 '/api/org/ai/reference-media/image','/api/org/ai/reference-media/video','/api/org/ai/reference-media/image/meetings/:meetingId','/api/org/ai/reference-media/video/meetings/:meetingId',
 '/api/org/ai/image-generate','/api/org/ai/video-generate','/api/org/ai/audio-generate','/api/org/knowledge/answer','/api/org/knowledge/answer/meetings/:meetingId']);
const publishPaths=new Set(['/api/org/cloud/works/:id/publish','/api/org/public-shares','/api/org/public-shares/:id/issue']);
export function installOrgRateRoutes(app,db){
 app.addHook('onRoute',opts=>{
  const methods=Array.isArray(opts.method)?opts.method:[opts.method];
  const path=opts.url;
  const scope=methods.some(m=>m==='GET'||m==='HEAD')&&coursePaths.has(path)?'course_access':methods.includes('POST')&&aiPaths.has(path)?'ai_request':methods.includes('POST')&&publishPaths.has(path)?'works_publish':null;
  if(!scope)return;
  const guards=Array.isArray(opts.preHandler)?opts.preHandler:[opts.preHandler].filter(Boolean);
  if(!guards.length)throw new Error('Protected organization rate route needs its existing identity guard');
  opts.preHandler=[...guards,async req=>{enforceOrgRate(db,req,scope);}];
 });
}
