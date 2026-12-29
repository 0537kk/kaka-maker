import {can} from '../permissions.js';

export const PROTECTION_SCOPES=Object.freeze({
 external_ai:Object.freeze({label:'真实外部 AI 使用',description:'允许按平台和机构规则使用真实外部 AI 文字请求及生成能力；未许可时不向真实外部 AI 发送请求或扣取对应费用，本机和演示功能不受影响。'}),
 media_upload:Object.freeze({label:'真实外部媒体上传',description:'针对真实视觉识别、语音转文字等外部媒体上传功能，还必须同时具有有效的真实外部 AI 许可。单独许可媒体不代表可调用外部 AI，也不代替具体资料隐私核对。'}),
 public_share:Object.freeze({label:'公开作品分享',description:'允许按现有公开分享申请与审核流程申请公开，仅使用经过审核的内容。撤销后现有匿名分享链接立即失效；新授予或续期仍需按公开分享流程重新申请审核，不会自动复活旧链接。'}),
});
export const PROTECTION_LABELS=Object.freeze({not_granted:'未授予',granted:'已授权 · 有效',revoked:'已撤销',expired:'已过期'});
const pos=n=>Number.isSafeInteger(n)&&n>0;
const name=v=>typeof v==='string'&&v.trim()&&v.length<=160&&!/[\p{Cc}\p{Cf}\p{Cs}]/u.test(v)?v:(()=>{throw Error('学员资料未能核对。');})();
const iso=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(v)&&Number.isFinite(Date.parse(v));
const timestamp=v=>v==null?null:iso(v)?v:(()=>{throw Error('许可时间未能核对。');})();
const period=365*86400000;
export function studentProtectionAccess(user,action='read'){return Boolean(user?.role==='org_admin'&&pos(user.id)&&pos(user.org_id)&&can(user,'student_protection.read')&&(action==='read'||action==='manage'&&can(user,'student_protection.manage')));}
export function parseProtectionStudent(d,user){if(!studentProtectionAccess(user)||!d||!pos(d.id)||d.org_id!==user.org_id||d.status!=='active'||d.role!=='student')throw Error('无权核对该学员。');return {id:d.id,name:name(d.name)};}
export function parseProtectionState(reply,studentId,{guardian=false,now=Date.now()}={}){
 const d=reply?.data??reply;if(!d||!d.scopes||typeof d.scopes!=='object'||Array.isArray(d.scopes)||Object.keys(d.scopes).length!==Object.keys(PROTECTION_SCOPES).length||!guardian&&(!pos(studentId)||d.student_id!==studentId))throw Error('学生保护许可状态未能核对。');
 const scopes={};
 for(const scope of Object.keys(PROTECTION_SCOPES)){const r=d.scopes[scope];
  if(!r||!['granted','status','verified_at','expires_at','revoked_at'].every(k=>Object.hasOwn(r,k))||!Object.hasOwn(PROTECTION_LABELS,r.status)||typeof r.granted!=='boolean'||r.granted!==(r.status==='granted'))throw Error('单项许可状态未能核对。');
  const verified=timestamp(r.verified_at),expires=timestamp(r.expires_at),revoked=timestamp(r.revoked_at);
  if(r.status==='not_granted'&&(verified||expires||revoked)||r.status==='granted'&&(!verified||!expires||revoked||Date.parse(expires)<=now)||r.status==='expired'&&(!verified||!expires||revoked)||r.status==='revoked'&&!revoked)throw Error('单项许可时间与状态不符。');
  if(Boolean(verified)!==Boolean(expires)||verified&&Date.parse(expires)-Date.parse(verified)!==period||verified&&revoked&&Date.parse(revoked)<Date.parse(verified))throw Error('许可365天有效期未能核对。');
  scopes[scope]={granted:r.granted,status:r.status,verified_at:verified,expires_at:expires,revoked_at:revoked};
 }
 return guardian?{scopes}:{student_id:studentId,student_name:name(d.student_name),scopes};
}
export function protectionConsentBody(scope,granted,confirmed){if(!Object.hasOwn(PROTECTION_SCOPES,scope)||typeof granted!=='boolean'||confirmed!==true)throw Error('请明确确认单一用途的监护许可。');return {scope,granted,confirm:true,...(granted?{guardian_permission_verified:true}:{})};}
export function protectionActionAllowed(state,scope,granted,user){const row=state?.scopes?.[scope];return Boolean(studentProtectionAccess(user,'manage')&&pos(state?.student_id)&&Object.hasOwn(PROTECTION_SCOPES,scope)&&typeof granted==='boolean'&&row&&(granted?row.status!=='granted':row.status!=='revoked')&&(!row.granted||Date.parse(row.expires_at)>Date.now()));}
export function protectionFailure(e){if(e?.status===403||e?.status===404)return '无法访问该学员或没有此保护许可权限。请重新选择本机构有效学员。';if(e?.status===409)return '许可状态可能已变化，请刷新并重新核验。';if(e?.status===400)return '单项许可资料或明确确认未能通过核对。';return '服务端操作结果尚未确认，已禁止再次操作，直到重新核对当前状态。';}
