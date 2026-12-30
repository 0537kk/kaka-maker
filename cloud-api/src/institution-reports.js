// Private institution reports. Recorded AI points, actual ledger postings,
// current tariff estimates and vendor invoices are deliberately distinct.
import {row,rows,tx} from './db.js';
import {HttpError} from './crud.js';
import {normalizeAccountExpiry,accountExpiryError} from './account-expiry.js';
import {normalizePackageDate} from './package-rules.js';
import {getPackageEntitlement} from './package-entitlements.js';
import {orgEntitlements} from './seat-entitlements.js';
import {writeAccountSheet} from './account-sheet.js';
export const REPORT_DATASETS=['ai_usage','attendance','lesson_ledger','point_ledger','accounts'];
const MAX_ROWS=20000,MAX_EXPORT=10000,DAY=86400000;
const MODEL=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const bad=()=>new HttpError(400,'报表筛选参数无效，请核对所选报表支持的筛选维度','invalid_report_query');
const unknownFilter=()=>new HttpError(404,'本机构不存在该筛选对象或历史记录','report_filter_not_found');
const limit=()=>new HttpError(409,'报表数据超过安全查询或导出上限，请缩小日期或人员范围','report_limit');
const amountInvalid=()=>new HttpError(409,'报表数值状态异常，请联系维护人员核对原始台账','report_value_invalid');
const safeId=v=>Number.isSafeInteger(v)&&v>0;
const integer=v=>Number.isSafeInteger(v)?v:null,nonnegative=v=>Number.isSafeInteger(v)&&v>=0?v:null;
const safeLabel=v=>typeof v==='string'?v.slice(0,120):null;
const safeModel=v=>typeof v==='string'&&MODEL.test(v)&&v.length<=128&&!/[^A-Za-z0-9_.:-]/.test(v)?v:null;
const rate=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=1000000?v:null;
function add(a,b){const n=a+b;if(!Number.isSafeInteger(n))throw amountInvalid();return n;}
function queryId(v,optional=true){
 if(v===undefined&&optional)return null;if(typeof v!=='string'||!/^[1-9][0-9]{0,14}$/.test(v)||!safeId(Number(v)))throw bad();return Number(v);
}
function normalizeTime(value){
 if(typeof value!=='string')return null;
 try{return normalizeAccountExpiry(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value)?value.replace(' ','T')+'Z':value);}catch{return null;}
}
function dateRange(q){
 try{
  if(typeof q.from!=='string'||typeof q.to!=='string'||normalizePackageDate(q.from)!==q.from||normalizePackageDate(q.to)!==q.to)throw bad();
  const fromUtc=normalizeAccountExpiry(q.from+'T00:00:00+08:00'),toUtc=normalizeAccountExpiry(q.to+'T00:00:00+08:00');
  const fromMs=Date.parse(fromUtc),toMs=Date.parse(toUtc);if(toMs<=fromMs||toMs-fromMs>90*DAY)throw bad();
  return {from:q.from,to:q.to,fromUtc,toUtc,fromMs,toMs};
 }catch{throw bad();}
}
function parseQuery(q,exporting){
 if(!q||typeof q!=='object'||Array.isArray(q))throw bad();
 const allowed=['dataset','from','to','class_id','user_id','model',...(exporting?['format']:['page','page_size'])];
 if(Object.keys(q).some(k=>!allowed.includes(k))||!REPORT_DATASETS.includes(q.dataset))throw bad();
 const dataset=q.dataset,period=dataset==='accounts'?null:dateRange(q);
 if(dataset==='accounts'&&(q.from!==undefined||q.to!==undefined))throw bad();
 const cls=queryId(q.class_id),user=queryId(q.user_id);
 if(dataset==='point_ledger'&&cls!==null||dataset!=='ai_usage'&&q.model!==undefined)throw bad();
 const model=q.model===undefined?null:safeModel(q.model);if(q.model!==undefined&&!model)throw bad();
 const page=exporting?1:queryId(q.page)??1,page_size=exporting?MAX_EXPORT:queryId(q.page_size)??20;
 if(page>1000000||page_size>(exporting?MAX_EXPORT:100))throw bad();
 if(exporting&&!['csv','xlsx'].includes(q.format))throw bad();
 return {dataset,period,cls,user,model,page,page_size,format:q.format};
}
function verifyFilters(db,org,f){
 if(f.cls!==null){const existing=row(db,'SELECT org_id FROM classes WHERE id=?',[f.cls]);if(existing&&existing.org_id!==org||!existing&&!row(db,'SELECT 1 ok FROM academic_sessions WHERE class_id=? AND org_id=? LIMIT 1',[f.cls,org]))throw unknownFilter();}
 if(f.user!==null&&!row(db,'SELECT 1 ok FROM users WHERE id=? AND org_id=?',[f.user,org])&&
 !row(db,'SELECT 1 ok FROM usage_records WHERE user_id=? AND org_id=? LIMIT 1',[f.user,org])&&
 !row(db,'SELECT 1 ok FROM point_ledger WHERE user_id=? AND org_id=? LIMIT 1',[f.user,org])&&
 !row(db,'SELECT 1 ok FROM academic_roster WHERE student_id=? AND org_id=? LIMIT 1',[f.user,org])&&
 !row(db,'SELECT 1 ok FROM academic_lesson_ledger WHERE student_id=? AND org_id=? LIMIT 1',[f.user,org]))throw unknownFilter();
}
function filtered(f,where,params,userCol,clsCol,modelCol){
 if(f.user!==null){where.push(userCol+'=?');params.push(f.user);}
 if(f.cls!==null&&clsCol){where.push(clsCol+'=?');params.push(f.cls);}
 if(f.model!==null&&modelCol){where.push(modelCol+'=?');params.push(f.model);}
}
// SQLite legacy timestamps are UTC; strict second-pass date normalization
// catches malformed calendar values. Unplaceable historical rows never become
// zero-cost or default-dated records.
function dated(db,select,base,where,params,column,period){
 const sql=base+' WHERE '+where.join(' AND '),jd='julianday('+column+')';
 let unplaced=row(db,'SELECT COUNT(*) n '+sql+' AND '+jd+' IS NULL',params).n;
 const raw=rows(db,'SELECT '+select+' '+sql+' AND '+jd+'>=julianday(?) AND '+jd+'<julianday(?) ORDER BY '+jd+' DESC LIMIT '+(MAX_ROWS+1),[...params,period.fromUtc,period.toUtc]);
 if(raw.length>MAX_ROWS)throw limit();
 const data=[];
 for(const v of raw){const time=normalizeTime(v.record_time);if(!time){unplaced++;continue;}
  const ms=Date.parse(time);if(ms>=period.fromMs&&ms<period.toMs)data.push({...v,record_time:time});}
 data.sort((a,b)=>Date.parse(b.record_time)-Date.parse(a.record_time)||(b.usage_id??b.session_id??b.id??0)-(a.usage_id??a.session_id??a.id??0)||(a.student_id??0)-(b.student_id??0));
 return {data,unplaced};
}
function readAi(db,org,f){
 const where=['u.org_id=?'],p=[org];filtered(f,where,p,'u.user_id','c.id','u.model');
 return dated(db,`u.id usage_id,u.user_id,us.name user_name,us.role,c.id class_id,c.name class_name,u.model,u.modality,u.source,u.points,u.input_tokens,u.output_tokens,
 CASE WHEN u.modality IN ('asr','realtime') AND length(u.detail)<=8192 THEN u.detail ELSE NULL END speech_detail,u.created_at record_time`,
  'FROM usage_records u LEFT JOIN users us ON us.id=u.user_id AND us.org_id=u.org_id LEFT JOIN meetings m ON m.id=u.meeting_id AND m.org_id=u.org_id LEFT JOIN classes c ON c.id=m.class_id AND c.org_id=m.org_id',where,p,'u.created_at',f.period);
}
function speechSnapshot(proofs,v){
 const asr=v.modality==='asr' && v.model==='kaka-asr' && v.source==='openai-compatible-asr';
 const dialogue=v.modality==='realtime' && v.model==='kaka-realtime';
 if(!(asr||dialogue)||typeof v.speech_detail!=='string')return null;
 let d;try{d=JSON.parse(v.speech_detail);}catch{return null;}
 const sample=d?.sample_count,price=d?.price_per_minute;
 if(d?.mode!==(asr?'asr-transcription':'voice-dialogue')||!Number.isSafeInteger(sample)||sample<16000||sample>960000||!Number.isSafeInteger(price)||price<1||price>1000000)return null;
 const receipt=proofs.get(v.usage_id);
 if(!receipt||receipt.user_id!==v.user_id||receipt.sample_count!==sample||receipt.points!==v.points||Math.max(1,Math.ceil(price*sample/960000))!==v.points)return null;
 return {sample,price};
}
function aiRows(db,org,raw){
 const rates=new Map(rows(db,'SELECT name,modality,input_price,output_price,price_per_call FROM ai_models').filter(r=>safeModel(r.name)).map(r=>[r.name,r]));
 const configuredAsr=row(db,'SELECT price_per_minute FROM asr_config LIMIT 1')?.price_per_minute;
 const asrPrice=Number.isSafeInteger(configuredAsr)&&configuredAsr>=1&&configuredAsr<=1000000?configuredAsr:null;
 const proofs=new Map();
 for(const [model,table] of [['kaka-asr','asr_requests'],['kaka-realtime','voice_dialogue_requests']]){
  const ids=raw.filter(v=>v.model===model).map(v=>v.usage_id);
  for(let i=0;i<ids.length;i+=500){
   const subset=ids.slice(i,i+500);
   for(const proof of rows(db,`SELECT usage_id,user_id,sample_count,points FROM ${table} WHERE org_id=? AND status='succeeded' AND usage_id IN (${subset.map(()=>'?').join(',')})`,[org,...subset])){
    proofs.set(proof.usage_id,proofs.has(proof.usage_id)?null:proof);
   }
  }
 }
 const result=raw.map(v=>{
  const model=safeModel(v.model),modality=['chat','code','vision','image','video','audio','asr','podcast','realtime'].includes(v.modality)?v.modality:'unknown',tokensIn=nonnegative(v.input_tokens),tokensOut=nonnegative(v.output_tokens),points=nonnegative(v.points);
  const configured=rates.get(model),snapshot=speechSnapshot(proofs,v);
  let estimate=null;
  if(modality==='asr'||modality==='realtime'){
   const price=modality==='asr'?asrPrice:configured?.modality==='realtime'?configured.price_per_call:null;
   if(snapshot&&Number.isSafeInteger(price)&&price>0&&price<=1000000)estimate=Math.max(1,Math.ceil(price*snapshot.sample/960000));
  }else{
   const config=model==='kaka-local'&&modality==='chat'&&v.source==='demo'?{modality:'chat',input_price:1,output_price:2}:configured;
   if(config?.modality===modality&&['chat','code','vision'].includes(modality)&&tokensIn!==null&&tokensOut!==null&&(tokensIn>0||tokensOut>0)&&rate(config.input_price)!==null&&rate(config.output_price)!==null)
    estimate=Math.max(1,Math.ceil(tokensIn/1000*config.input_price+tokensOut/1000*config.output_price));
   else if(config?.modality===(modality==='podcast'?'audio':modality)&&['image','video','audio','podcast'].includes(modality)&&rate(config.price_per_call)!==null)estimate=Math.max(1,Math.ceil(config.price_per_call));
  }
  if(estimate!==null&&!Number.isSafeInteger(estimate))estimate=null;
  return {usage_id:v.usage_id,user_id:safeId(v.user_id)?v.user_id:null,user_name:safeLabel(v.user_name),role:['student','teacher','org_admin'].includes(v.role)?v.role:null,
   class_id:safeId(v.class_id)?v.class_id:null,class_name:safeLabel(v.class_name),model:model??'unknown',modality,
   source_kind:['demo','mock','local'].includes(v.source)?'server_demo':safeModel(v.source)?'provider_record':'unknown',
   occurred_at:v.record_time,input_tokens:tokensIn,output_tokens:tokensOut,recorded_points:points,current_tariff_points_estimate:estimate,
   historical_rate_known:!!snapshot,vendor_actual_cost:null};
 });
 const summary={calls:result.length,recorded_points:0,unknown_points_rows:0,input_tokens:0,output_tokens:0,unknown_token_rows:0,current_tariff_estimated_points:null,estimate_available_rows:0,estimate_unknown_rows:0,historical_rate_known_rows:0,historical_rate_unknown_rows:0,vendor_actual_cost:null,current_points_per_yuan:null,budget_estimate_fen:null};
 for(const r of result){
  if(r.recorded_points===null)summary.unknown_points_rows++;else summary.recorded_points=add(summary.recorded_points,r.recorded_points);
  if(r.input_tokens===null||r.output_tokens===null)summary.unknown_token_rows++;
  if(r.input_tokens!==null)summary.input_tokens=add(summary.input_tokens,r.input_tokens);if(r.output_tokens!==null)summary.output_tokens=add(summary.output_tokens,r.output_tokens);
  if(r.current_tariff_points_estimate===null)summary.estimate_unknown_rows++;else{summary.estimate_available_rows++;summary.current_tariff_estimated_points=add(summary.current_tariff_estimated_points??0,r.current_tariff_points_estimate);}
  if(r.historical_rate_known)summary.historical_rate_known_rows++;else summary.historical_rate_unknown_rows++;
 }
 const cfg=row(db,"SELECT value_json FROM platform_settings WHERE key='billing.points_per_yuan'");
 try{const x=JSON.parse(cfg?.value_json);if(Number.isSafeInteger(x)&&x>=1&&x<=1000000)summary.current_points_per_yuan=x;}catch{}
 if(summary.current_points_per_yuan!==null&&!summary.unknown_points_rows){
  const n=Number((BigInt(summary.recorded_points)*100n+BigInt(summary.current_points_per_yuan)/2n)/BigInt(summary.current_points_per_yuan));
  if(Number.isSafeInteger(n))summary.budget_estimate_fen=n;
 }
 return {records:result,summary};
}
function usageLedger(db,org,f){
 const where=['l.org_id=?'],params=[org];filtered(f,where,params,'l.user_id',null,null);
 const v=dated(db,'l.id,l.user_id,us.name user_name,l.kind,l.points,l.balance_after,l.created_at record_time','FROM point_ledger l LEFT JOIN users us ON us.id=l.user_id AND us.org_id=l.org_id',where,params,'l.created_at',f.period);
 const summary={credits_points:0,debits_points:0,net_points:0,ai_debit_points:0,ai_refund_points:0,unknown_points_rows:0};
 const records=v.data.map(x=>{
  const points=integer(x.points),kind=safeModel(x.kind)??'unknown';
  if(points===null)summary.unknown_points_rows++;else{
   if(points>0)summary.credits_points=add(summary.credits_points,points);if(points<0)summary.debits_points=add(summary.debits_points,-points);
   summary.net_points=add(summary.net_points,points);
   if(kind==='ai_usage'&&points<0)summary.ai_debit_points=add(summary.ai_debit_points,-points);
   if(kind==='ai_usage_refund'&&points>0)summary.ai_refund_points=add(summary.ai_refund_points,points);
  }
  return {id:x.id,user_id:safeId(x.user_id)?x.user_id:null,user_name:safeLabel(x.user_name),kind,points,balance_after:integer(x.balance_after),occurred_at:x.record_time};
 });
 return {records,summary,unplaced:v.unplaced};
}
function education(db,org,f,attendance){
 const where=[attendance?'s.org_id=?':'l.org_id=?'],params=[org];
 let v,records,summary;
 if(attendance){
  where.push("s.status IN ('attendance_confirmed','settled')");filtered(f,where,params,'r.student_id','s.class_id',null);
  v=dated(db,'s.id session_id,s.class_id,s.class_name,r.student_id,r.student_name,r.status,s.status session_status,s.start_at record_time,COALESCE(-l.units_signed,0) consumed_units',
   "FROM academic_sessions s JOIN academic_roster r ON r.session_id=s.id AND r.org_id=s.org_id LEFT JOIN academic_lesson_ledger l ON l.org_id=s.org_id AND l.session_id=s.id AND l.student_id=r.student_id AND l.kind='consume'",where,params,'s.start_at',f.period);
  summary={present:0,late:0,absent:0,excused:0,unknown_attendance:0,consumed_units:0,unknown_units_rows:0};
  records=v.data.map(x=>{
   const status=['present','late','absent','excused'].includes(x.status)?x.status:'unknown';
   if(status==='unknown')summary.unknown_attendance++;else summary[status]++;
   const units=nonnegative(x.consumed_units);if(units===null)summary.unknown_units_rows++;else summary.consumed_units=add(summary.consumed_units,units);
   return {session_id:x.session_id,class_id:x.class_id,class_name:safeLabel(x.class_name),student_id:x.student_id,student_name:safeLabel(x.student_name),status,session_status:x.session_status,occurred_at:x.record_time,consumed_units:units};
  });
 }else{
  filtered(f,where,params,'l.student_id','s.class_id',null);
  v=dated(db,'l.id,l.student_id,l.student_name,l.kind,l.units_signed,l.balance_after,l.session_id,l.source_session_id,s.class_id,s.class_name,l.created_at record_time',
   'FROM academic_lesson_ledger l LEFT JOIN academic_sessions s ON s.id=l.session_id AND s.org_id=l.org_id',where,params,'l.created_at',f.period);
  summary={granted_units:0,consumed_units:0,net_units:0,unknown_units_rows:0};
  records=v.data.map(x=>{
   const n=integer(x.units_signed),kind=['grant','consume'].includes(x.kind)?x.kind:'unknown';
   if(n===null||kind==='grant'&&n<=0||kind==='consume'&&n>=0||kind==='unknown')summary.unknown_units_rows++;
   else{summary.net_units=add(summary.net_units,n);if(kind==='grant')summary.granted_units=add(summary.granted_units,n);else summary.consumed_units=add(summary.consumed_units,-n);}
   return {id:x.id,student_id:x.student_id,student_name:safeLabel(x.student_name),class_id:safeId(x.class_id)?x.class_id:null,class_name:safeLabel(x.class_name),session_id:x.session_id,source_session_id:x.source_session_id,kind,units_signed:n,balance_after:nonnegative(x.balance_after),occurred_at:x.record_time};
  });
 }
 return {records,summary,unplaced:v.unplaced};
}
function accounts(db,org,f){
 const where=["u.org_id=? AND u.role IN('teacher','student')"],p=[org];
 if(f.user!==null){where.push('u.id=?');p.push(f.user);}
 if(f.cls!==null){where.push("(EXISTS(SELECT 1 FROM class_members cm JOIN classes c ON c.id=cm.class_id AND c.org_id=u.org_id WHERE cm.user_id=u.id AND c.id=?) OR EXISTS(SELECT 1 FROM classes c WHERE c.id=? AND c.org_id=u.org_id AND c.teacher_id=u.id))");p.push(f.cls,f.cls);}
 const raw=rows(db,`SELECT u.id,u.name,u.role,u.status,u.account_expires_at,u.package_id,u.package_expire_at,p.name package_name
 FROM users u LEFT JOIN billing_packages p ON p.id=u.package_id AND p.org_id=u.org_id WHERE ${where.join(' AND ')} ORDER BY u.id LIMIT ${MAX_ROWS+1}`,p);
 if(raw.length>MAX_ROWS)throw limit();
 const summary={active_accounts:0,disabled_accounts:0,deleted_accounts:0,unknown_accounts:0,account_expired:0,account_expiry_invalid:0,package_expired:0,package_invalid:0,package_shared:0,package_active:0};
 const records=raw.map(u=>{
  const status=['active','disabled','deleted'].includes(u.status)?u.status:'unknown';summary[status+'_accounts']++;
  const issue=accountExpiryError(u),expiry=issue?.code==='account_expired'?'expired':issue?'invalid':u.account_expires_at===null?'unlimited':'active';
  if(expiry==='expired')summary.account_expired++;if(expiry==='invalid')summary.account_expiry_invalid++;
  const packageEntitlement=getPackageEntitlement(db,u.id);
  summary['package_'+packageEntitlement.status]++;
  let packageDate=null;try{packageDate=normalizePackageDate(u.package_expire_at);}catch{}
  return {user_id:u.id,user_name:safeLabel(u.name),role:u.role,account_status:status,account_expires_at:expiry==='invalid'?null:normalizeTime(u.account_expires_at),account_expiry_state:expiry,
   package_id:safeId(u.package_id)?u.package_id:null,package_name:safeLabel(u.package_name),package_expires_at:packageDate,package_state:packageEntitlement.status};
 });
 return {records,summary,unplaced:0};
}
export function institutionReport(db,req,{exporting=false}={}){
 const f=parseQuery(req.query,exporting),orgId=req.user.org_id;
 return tx(db,()=>{
  const org=row(db,'SELECT * FROM orgs WHERE id=?',[orgId]);if(!org)throw unknownFilter();verifyFilters(db,orgId,f);
  let result;
  if(f.dataset==='ai_usage'){const raw=readAi(db,orgId,f);result={...aiRows(db,orgId,raw.data),unplaced:raw.unplaced};}
  else if(f.dataset==='point_ledger')result=usageLedger(db,orgId,f);
  else if(f.dataset==='accounts')result=accounts(db,orgId,f);
  else result=education(db,orgId,f,f.dataset==='attendance');
  if(exporting&&result.records.length>MAX_EXPORT)throw limit();
  const period=f.period?{from:f.period.from,to:f.period.to,time_zone:'Asia/Shanghai',end_exclusive:true}:null;
  const data={dataset:f.dataset,generated_at:new Date().toISOString(),period,service:orgEntitlements(db,org),summary:result.summary,
   rows:result.records.slice((f.page-1)*f.page_size,f.page*f.page_size),total:result.records.length,page:f.page,page_size:f.page_size,unplaced_time_count:result.unplaced};
  return exporting?{format:f.format,data}:data;
 });
}
export function reportOptions(db,req){
 if(Object.keys(req.query||{}).length)throw bad();const org=req.user.org_id;
 const classes=rows(db,'SELECT id,name,status FROM classes WHERE org_id=? ORDER BY id LIMIT 1001',[org]),users=rows(db,"SELECT id,name,role,status FROM users WHERE org_id=? AND role IN('teacher','student','org_admin') ORDER BY id LIMIT 2001",[org]);
 const historical=rows(db,'SELECT DISTINCT model FROM usage_records WHERE org_id=? ORDER BY model LIMIT 501',[org]);
 const safe=[...new Set([...historical.map(r=>safeModel(r.model)),...rows(db,'SELECT name FROM ai_models ORDER BY id LIMIT 501').map(r=>safeModel(r.name)),'kaka-asr','kaka-local'].filter(Boolean))].sort();
 return {classes:classes.slice(0,1000).map(c=>({id:c.id,name:safeLabel(c.name),status:['active','archived'].includes(c.status)?c.status:'unknown'})),users:users.slice(0,2000).map(u=>({id:u.id,name:safeLabel(u.name),role:u.role,status:['active','disabled','deleted'].includes(u.status)?u.status:'unknown'})),models:safe.slice(0,500),
  truncated:{classes:classes.length>1000,users:users.length>2000,models:safe.length>500||historical.length>500}};
}
export const REPORT_COLUMNS={
 ai_usage:[['usage_id','用量编号'],['occurred_at','UTC发生时间'],['user_id','用户编号'],['user_name','同机构当前姓名'],['role','当前角色'],['class_id','实际课堂班级编号'],['class_name','同机构当前班级名称'],['model','逻辑模型'],['modality','模态'],['source_kind','记录的通道类型'],['input_tokens','记录输入Token'],['output_tokens','记录输出Token'],['recorded_points','实际用量记录净积分'],['current_tariff_points_estimate','按当前费率估算积分（非历史）'],['historical_rate_known','历史平台费率有证据'],['vendor_actual_cost','供应商实际账单（未记录）']],
 point_ledger:[['id','流水编号'],['occurred_at','UTC入账时间'],['user_id','关联用户编号'],['user_name','同机构当前姓名'],['kind','真实流水类型'],['points','实际增减积分'],['balance_after','机构当时余额']],
 attendance:[['session_id','排课编号'],['occurred_at','UTC排课时间'],['class_id','班级编号'],['class_name','冻结班级'],['student_id','学员编号'],['student_name','冻结学员'],['status','人工确认考勤'],['session_status','确认/结算状态'],['consumed_units','实际已扣课时']],
 lesson_ledger:[['id','流水编号'],['occurred_at','UTC入账时间'],['student_id','学员编号'],['student_name','冻结学员'],['class_id','关联课消班级编号'],['class_name','冻结班级'],['session_id','排课编号'],['source_session_id','补课原课编号'],['kind','课时流水类型'],['units_signed','实际增减课时'],['balance_after','当时课时额度']],
 accounts:[['user_id','用户编号'],['user_name','姓名'],['role','角色'],['account_status','账号现行状态'],['account_expires_at','账号UTC独立到期'],['account_expiry_state','账号有效期状态'],['package_id','套餐编号'],['package_name','本机构套餐'],['package_expires_at','套餐北京时间独立日期'],['package_state','套餐现行权益状态']]
};
export function reportAttachment(format,data){
 const columns=REPORT_COLUMNS[data.dataset],contextColumns=data.period?['报表生成UTC时间','北京时间开始日期（含）','北京时间结束日期（不含）','无法归入时间记录条数']:['当前快照生成UTC时间','机构服务起始日','机构服务结束日','机构服务状态'];
 const extra=data.dataset==='ai_usage'?['当前积分兑换比例（积分/元，仅预算）','估算说明']:[];
 const records=data.rows.map(r=>[
  ...(data.period?[data.generated_at,data.period.from,data.period.to,data.unplaced_time_count]:[data.generated_at,data.service.contract_start,data.service.contract_end,data.service.contract_state]),
  ...columns.map(([key])=>key==='vendor_actual_cost'?'未记录供应商账单':key==='historical_rate_known'?(r[key]?'已核对':'未知'):r[key]??''),
  ...(data.dataset==='ai_usage'?[data.summary.current_points_per_yuan??'未配置','当前平台费率估算不是历史价格、实际缴费或供应商账单']:[])
 ]);
 const result=writeAccountSheet(format,[...contextColumns,...columns.map(x=>x[1]),...extra],records);
 if(result.length>16*1024*1024)throw limit();return result;
}
