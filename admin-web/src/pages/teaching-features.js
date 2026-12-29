// Fixed, server-implemented teaching features. Historical connector records are
// never an execution/configuration surface.
import {can} from '../permissions.js';
export const FIXED_TEACHING_FEATURES=Object.freeze({
 course_lesson_outline:'tool',classroom_timer:'tool',
 storyboard_plan:'skill',debug_reflection:'skill',lesson_reflection:'skill',
});
const text=(value,max=300)=>typeof value==='string'?value.slice(0,max):'';
const id=value=>{const n=Number(value);return ['number','string'].includes(typeof value)&&Number.isSafeInteger(n)&&n>0?n:null;};
const revision=value=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?value:null;
const flag=value=>typeof value==='boolean';
const fixed=(key,type)=>typeof key==='string'&&Object.hasOwn(FIXED_TEACHING_FEATURES,key)&&FIXED_TEACHING_FEATURES[key]===type;
export function teachingFeatureAccess(user,scope){
 if(user?.status!=='active'||!id(user.id)||!can(user,'teaching_tools.manage'))return false;
 if(scope==='admin')return user.role==='platform_admin'&&user.org_id==null;
 return scope==='org'&&user.role==='org_admin'&&id(user.org_id)!==null&&id(user.org?.id)===id(user.org_id)&&user.org?.status==='active';
}
export function teachingFeatureSessionKey(user,scope){return [scope,user?.id??'',user?.org_id??'',user?.role??'',teachingFeatureAccess(user,scope)].join('|');}
export function normalizeTeachingFeature(user,scope,r){
 if(!teachingFeatureAccess(user,scope)||!r||!fixed(r.key,r.type)||!flag(r.enabled)||revision(r.revision)===null)return null;
 const item={key:r.key,type:r.type,name:text(r.name,120)||r.key,description:text(r.description,2000),enabled:r.enabled,revision:r.revision,updatedAt:text(r.updated_at,80),scope};
 if(r.type==='skill')item.template=text(r.template,16000);
 if(scope==='org'){
   if(![r.platform_enabled,r.student_enabled,r.effective_enabled,r.effective_student_enabled].every(flag))return null;
   item.platformEnabled=r.platform_enabled;item.studentEnabled=r.student_enabled;
   // Never advertise a stale or inconsistent runtime grant as effective.
   item.effectiveEnabled=r.platform_enabled&&r.enabled&&r.effective_enabled;
   item.effectiveStudentEnabled=item.effectiveEnabled&&r.student_enabled&&r.effective_student_enabled;
 }
 return item;
}
export function normalizeLegacyConnector(user,row){
 if(!teachingFeatureAccess(user,'admin')||row?.legacy!==true||!id(row.id))return null;
 // Read only the purpose-built redacted hint; never access or reflect endpoint.
 return {id:id(row.id),name:text(row.name,120)||'历史连接登记',description:text(row.description,1000),category:text(row.category,100),
  transport:text(row.transport,60),endpointHint:text(row.endpoint_hint,250)||'历史地址或启动命令已保留，未接入',enabled:false,legacy:true,createdAt:text(row.created_at,80)};
}
export function buildPlatformFeatureUpdate(user,feature,enabled){
 if(!teachingFeatureAccess(user,'admin')||feature?.scope!=='admin')throw new Error('当前账号没有平台教学工具管理权限。');
 if(!fixed(feature.key,feature.type)||revision(feature.revision)===null||!flag(enabled))throw new Error('教学工具配置无效，请刷新。');
 return {enabled,revision:feature.revision};
}
export function buildOrgFeatureUpdate(user,feature,form){
 if(!teachingFeatureAccess(user,'org')||feature?.scope!=='org')throw new Error('当前账号没有机构教学工具管理权限。');
 if(!fixed(feature.key,feature.type)||revision(feature.revision)===null||!flag(form.enabled)||!flag(form.studentEnabled))throw new Error('教学工具配置无效，请刷新。');
 if(form.enabled&&!feature.platformEnabled)throw new Error('平台尚未开放该项，机构不可启用。');
 const student_enabled=Boolean(form.enabled&&form.studentEnabled);
 if(student_enabled&&!feature.effectiveStudentEnabled&&!form.confirmStudent)throw new Error('请明确确认允许本机构学生使用该教学功能。');
 const payload={enabled:form.enabled,student_enabled,revision:feature.revision};
 if(student_enabled&&!feature.effectiveStudentEnabled&&form.confirmStudent)payload.confirm_student_use=true;
 return payload;
}
export function featureStatus(feature,scope){
 if(scope==='admin')return feature.enabled?{label:'平台已开放',tone:'green'}:{label:'平台已停用',tone:'gray'};
 if(!feature.platformEnabled)return {label:'平台未开放',tone:'gray'};
 if(feature.effectiveEnabled)return {label:'本机构已启用',tone:'green'};
 if(feature.enabled)return {label:'本机构配置未生效',tone:'amber'};
 return {label:'本机构未启用',tone:'gray'};
}
const scopePrefix=scope=>{if(!['admin','org'].includes(scope))throw new Error('未知管理范围');return '/'+scope;};
export const teachingFeaturesPath=scope=>scopePrefix(scope)+'/teaching-features';
export function teachingFeaturePath(scope,key){if(typeof key!=='string'||!Object.hasOwn(FIXED_TEACHING_FEATURES,key))throw new Error('无效的固定教学功能');return teachingFeaturesPath(scope)+'/'+key;}
export function historyPath(page=1){return '/admin/mcp-connectors?page='+Math.max(1,Math.trunc(Number(page)||1))+'&page_size=50';}
export function teachingFeatureError(error){
 if(error?.code==='stale_revision')return '配置已更新，请刷新后重新确认。';
 if(error?.code==='platform_disabled')return '平台已停用此项，本机构当前不可启用。请刷新查看状态。';
 if(error?.code==='student_confirmation_required')return '学生使用权限尚未明确确认，请重新操作。';
 if(error?.status===403||error?.status===404)return '当前账号没有权限操作该配置，或记录不可访问。';
 if(error?.status===401)return '登录已失效，请重新登录。';
 return error?.message||'暂时无法完成操作，请刷新后重试。';
}
