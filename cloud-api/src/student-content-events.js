// Student safety incidents are sparse metadata, never copies of content.
import {row,rows,run,tx,insertRow} from './db.js';
import {HttpError} from './crud.js';
import {identityError,hasPermission,auditAction} from './permissions.js';
export const CONTENT_REASONS=Object.freeze(['privacy_or_secret','explicit_harm_request','unsafe_output','external_link','inspect_limit','invalid_output']);
const MODALITIES=['chat','code','vision','asr','knowledge','image','video','audio','demo'];
const positive=x=>Number.isSafeInteger(x)&&x>0;
function modalityFor(req){
 const url=String(req.routeOptions?.url||req.url||'').split('?')[0];
 if(url.includes('knowledge/answer'))return 'knowledge';
 if(url.includes('vision-analyze'))return 'vision';
 if(url.includes('asr-transcribe'))return 'asr';
 if(url.includes('models/kaka-code'))return 'code';
 for(const kind of ['image','video','audio'])if(url.includes(kind+'-generate'))return kind;
 return 'chat';
}
export function recordStudentContentEvent(db,req,{stage,reason,modality=modalityFor(req),usageId=null}){
 const a=req.user;if(a?.role!=='student')return;
 if(!positive(a.id)||!positive(a.org_id)||!CONTENT_REASONS.includes(reason)||!MODALITIES.includes(modality)||!['input','output'].includes(stage)||usageId!==null&&!positive(usageId))throw new Error('invalid content safety metadata');
 const make=()=>{
  const at=Date.now();
  if(usageId!==null){
   if(!row(db,'SELECT id FROM usage_records WHERE id=? AND org_id=? AND user_id=?',[usageId,a.org_id,a.id]))throw new Error('invalid content safety usage proof');
   if(row(db,'SELECT id FROM student_content_events WHERE usage_id=? AND stage=?',[usageId,stage]))return;
  }else if(row(db,`SELECT id FROM student_content_events WHERE org_id=? AND student_id=? AND stage=? AND modality=? AND reason=? AND created_ms>=? LIMIT 1`,[a.org_id,a.id,stage,modality,reason,at-60000]))return;
  insertRow(db,'student_content_events',{org_id:a.org_id,student_id:a.id,stage,modality,reason,usage_id:usageId,status:'open',revision:1,created_ms:at});
 };
 if(db.isTransaction)return make();return tx(db,make);
}
function actor(db,req){const a=req.user&&row(db,'SELECT * FROM users WHERE id=?',[req.user.id]);if(!a||a.role!=='org_admin'||a.org_id!==req.user.org_id||identityError(db,a)||!hasPermission(a,'student_protection.manage'))throw new HttpError(403,'无权处理学生保护记录','forbidden');return a;}
const dto=x=>({id:x.id,student_id:x.student_id,stage:x.stage,modality:x.modality,reason:x.reason,status:x.status,usage_id:x.usage_id,created_at:new Date(x.created_ms).toISOString(),acknowledged_at:x.acknowledged_ms==null?null:new Date(x.acknowledged_ms).toISOString(),revision:x.revision});
function invalid(){throw new HttpError(400,'学生保护记录请求参数无效','invalid_request');}
function integer(x,fallback,max){if(x===undefined)return fallback;if(typeof x!=='string'||!/^[1-9][0-9]*$/.test(x)||!positive(Number(x))||Number(x)>max)invalid();return Number(x);}
export function listStudentContentEvents(db,req){
 const a=actor(db,req),q=req.query||{};if(Object.keys(q).some(k=>!['page','page_size','status'].includes(k))||q.status!==undefined&&!['open','acknowledged'].includes(q.status))invalid();
 const page=integer(q.page,1,100000),page_size=integer(q.page_size,20,100),where=['org_id=?'],params=[a.org_id];if(q.status){where.push('status=?');params.push(q.status);}
 const filter=where.join(' AND '),total=row(db,'SELECT COUNT(*) n FROM student_content_events WHERE '+filter,params).n;
 return {data:rows(db,'SELECT * FROM student_content_events WHERE '+filter+' ORDER BY created_ms DESC,id DESC LIMIT ? OFFSET ?',[...params,page_size,(page-1)*page_size]).map(dto),total,page,page_size};
}
export function acknowledgeStudentContentEvent(db,req,id){
 const b=req.body;if(!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).some(k=>!['revision','confirm'].includes(k))||!positive(b.revision)||b.confirm!==true||Object.keys(req.query||{}).length)invalid();
 id=integer(id,null,Number.MAX_SAFE_INTEGER);
 return tx(db,()=>{const a=actor(db,req),e=row(db,'SELECT * FROM student_content_events WHERE id=? AND org_id=?',[id,a.org_id]);
  if(!e)throw new HttpError(404,'学生保护记录不存在','not_found');
  if(e.status!=='open'||e.revision!==b.revision)throw new HttpError(409,'保护记录状态已变化，请刷新','stale_revision');
  if(run(db,"UPDATE student_content_events SET status='acknowledged',acknowledged_ms=?,acknowledged_by=?,revision=revision+1 WHERE id=? AND org_id=? AND status='open' AND revision=?",[Date.now(),a.id,id,a.org_id,b.revision]).changes!==1)throw new HttpError(409,'保护记录状态已变化，请刷新','stale_revision');
  auditAction(db,req,{action:'student_content.acknowledge',target_type:'student_content_event',target_id:id,org_id:a.org_id,detail:{stage:e.stage,reason:e.reason,revision:e.revision+1}});
  return dto(row(db,'SELECT * FROM student_content_events WHERE id=?',[id]));});
}
