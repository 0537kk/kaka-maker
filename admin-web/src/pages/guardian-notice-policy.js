import {can} from '../permissions.js';
import {guardianAccess,GUARDIAN_SCOPE} from './guardian-policy.js';

export const NOTICE_MESSAGE='学习摘要可查看，请登录家长摘要核对。';
export const NOTICE_LABELS=Object.freeze({unread:'未读站内提醒',read:'已读站内提醒',cancelled:'已取消'});
export const NOTICE_RELATIONS=Object.freeze({parent:'父母',guardian:'其他法定监护人'});
const pos=n=>Number.isSafeInteger(n)&&n>0;
const iso=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(v)&&Number.isFinite(Date.parse(v));
const nullableDate=v=>v==null?null:iso(v)?v:(()=>{throw Error('提醒时间未能核对。');})();
const data=d=>d?.data??d;
export function noticeOrgAccess(user,action='read'){return guardianAccess(user,action==='manage'?'manage':'read')&&can(user,'notify.manage');}
export function parseOrgNoticeSettings(reply){const d=data(reply);if(!d||typeof d.internal_enabled!=='boolean'||typeof d.guardian_available!=='boolean'||d.scope!==GUARDIAN_SCOPE||d.wechat_available!==false)throw Error('站内提醒服务状态未能核对。');return {internal_enabled:d.internal_enabled,guardian_available:d.guardian_available,scope:d.scope,wechat_available:false};}
export function parseNoticePreference(reply){const d=data(reply);if(!d||typeof d.internal_enabled!=='boolean'||typeof d.org_enabled!=='boolean'||d.wechat_available!==false)throw Error('家长提醒偏好未能核对。');return {internal_enabled:d.internal_enabled,org_enabled:d.org_enabled,wechat_available:false};}
export function parseWechatNoticeStatus(reply){const d=data(reply);if(!d||d.mode!=='not_connected'||d.available!==false||d.reason!=='provider_contract_not_verified')throw Error('微信通道状态无法核验。');return {mode:'not_connected',available:false,reason:'provider_contract_not_verified'};}
export function parseNoticeRecipient(d){if(!d||!pos(d.link_id)||!pos(d.student_id)||!Object.hasOwn(NOTICE_RELATIONS,d.relationship)||typeof d.student_name!=='string'||!d.student_name.trim()||d.student_name.length>160||/[\p{Cc}\p{Cf}\p{Cs}]/u.test(d.student_name))throw Error('收件资格未能核对。');return {link_id:d.link_id,student_id:d.student_id,student_name:d.student_name,relationship:d.relationship};}
export function parseGuardianNotice(d,{org=false}={}){
 if(!d||!pos(d.id)||!Object.hasOwn(NOTICE_LABELS,d.status)||!org&&d.status==='cancelled'||d.message!==NOTICE_MESSAGE||!iso(d.created_at))throw Error('站内提醒记录未能核对。');
 const read_at=nullableDate(d.read_at),cancelled_at=org?nullableDate(d.cancelled_at):null;
 if(d.status==='unread'&&(read_at||cancelled_at)||d.status==='read'&&(!read_at||cancelled_at)||d.status==='cancelled'&&(!cancelled_at||read_at))throw Error('提醒状态未能核对。');
 const row={id:d.id,status:d.status,message:NOTICE_MESSAGE,created_at:d.created_at,read_at};
 if(org){if(!pos(d.link_id)||!pos(d.student_id)||!Object.hasOwn(NOTICE_RELATIONS,d.relationship))throw Error('机关提醒所属学员未能核对。');Object.assign(row,{link_id:d.link_id,student_id:d.student_id,relationship:d.relationship,cancelled_at});}
 return row;
}
export function parseNoticePage(reply,parse,page,idKey='id'){if(!Array.isArray(reply?.data)||!Number.isSafeInteger(reply.total)||reply.total<0||reply.page!==page||!pos(reply.page_size)||reply.page_size>100)throw Error('提醒列表未能核对。');const seen=new Set(),rows=reply.data.map(r=>{const v=parse(r);if(seen.has(v[idKey]))throw Error('重复提醒记录未能核对。');seen.add(v[idKey]);return v;});return {rows,total:reply.total};}
export function noticePreferenceBody(enabled,confirmed){if(typeof enabled!=='boolean'||confirmed!==true)throw Error('请明确确认是否接收站内提醒。');return {internal_enabled:enabled,confirm:true};}
export function noticeSendBody(linkId,requestId,confirmed){if(!pos(linkId)||typeof requestId!=='string'||!/^[A-Za-z0-9_-]{16,128}$/.test(requestId)||confirmed!==true)throw Error('请明确选择一个已授权对象。');return {link_id:linkId,request_id:requestId,confirm:true};}
export function newNoticeRequestId(){if(typeof globalThis.crypto?.randomUUID==='function')return globalThis.crypto.randomUUID();if(!globalThis.crypto?.getRandomValues)throw Error('无法生成安全站内提醒请求标识。');return [...globalThis.crypto.getRandomValues(new Uint8Array(24))].map(n=>n.toString(16).padStart(2,'0')).join('');}
export function noticeFailure(e){
 if(e?.status===429)return e.retryAfter?'频率已达服务端限制，请等待 '+e.retryAfter+' 秒后重试。':'频率已达服务端限制；每个关联24小时最多1条，机构每天总计最多100条。';
 if(e?.status===403||e?.status===404)return '当前关联不再具备提醒资格，或你无权执行此操作。请刷新资格和授权。';
 if(e?.status===409)return '站内提醒设置或授权状态已变化，请刷新并重新确认。';
 if(e?.status===503)return '家长摘要或站内提醒暂不可用。';
 if(e?.status===400)return '提醒请求未能核对；仅允许固定文本和明确确认。';
 return '提醒操作结果尚未确认，请先刷新记录，不要重复发送新的提醒。';
}
