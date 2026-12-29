// Fixed four-role server policy; roles never imply row ownership. Callers must enforce their data scope separately.
import { row, run, now } from './db.js';
import { HttpError } from './crud.js';
import { orgServiceError } from './org-service-window.js';
import { accountExpiryError } from './account-expiry.js';

const own = ['creative_material.read','creative_material.import','class.read','meeting.read','usage.read','course.read','work.read','work.manage','ai.use','assignment.read','knowledge.search','teaching_tools.use','public_share.manage'];
const teaching = ['class.manage','meeting.manage','course.prepare','work.review','training.read','material.read','report.read'];
const orgManagement = ['creative_material.manage','account.manage','org.read','course.manage','billing.manage','billing.read','hackathon.review','notify.manage','audit.read','org.settings','knowledge.manage','teaching_tools.manage','public_share.review','public_share.revoke','invoice.read','invoice.request','contract.read','contract.review','guardian.read','guardian.manage','student_protection.read','student_protection.manage','safety_report.review_org','academic.read','academic.manage','academic.attendance','privacy.review'];
const platformManagement = ['creative_material.read','creative_material.manage','org.manage','org.read','account.manage','course.read','course.manage','work.read','work.review','ai.manage','billing.manage','billing.read','training.read','material.read','report.read','hackathon.review','notify.manage','audit.read','platform.manage','material.manage','usage.read','knowledge.manage','teaching_tools.manage','public_share.supervise','public_share.revoke','invoice.read','invoice.manage','contract.read','contract.manage','guardian.read','safety_report.aggregate','operations.read'];
export const ROLE_PERMISSIONS = Object.freeze({
  platform_admin: Object.freeze(platformManagement),
  org_admin: Object.freeze([...own, ...teaching, ...orgManagement]),
  teacher: Object.freeze([...own, ...teaching, 'assignment.manage','assignment.review','safety_report.review_class','academic.read','academic.attendance']),
  student: Object.freeze([...own, 'hackathon.submit','assignment.submit','learning.read','student_protection.read','safety_report.create','safety_report.read_own','academic.read_own','academic.leave.request','privacy.request','privacy.read_own']),
});
export function capabilitiesFor(user) {
  return Object.hasOwn(ROLE_PERMISSIONS, user?.role) ? [...ROLE_PERMISSIONS[user.role]] : [];
}
export function hasPermission(user, code) {
  return capabilitiesFor(user).includes(code);
}
export function assertPermission(user, code) {
  if (!hasPermission(user, code)) throw new HttpError(403, '无权访问该资源', 'forbidden');
}

// Always derive role, tenant and status from DB; token claims only act as a consistency check.
export const ACCOUNT_STATUSES = Object.freeze(['active','disabled','deleted']);
export const ORG_STATUSES = Object.freeze(['active','suspended','closed']);
export function identityError(db, user) {
  if (!user || !Object.hasOwn(ROLE_PERMISSIONS, user.role) || user.status !== 'active') {
    return { code:'account_disabled',message:'账号已停用或身份无效，请联系管理员' };
  }
  // Some secondary authorization paths select only identity fields. Always
  // consult the account expiration column from the authoritative DB row, so a
  // partial or stale user object cannot turn a missing deadline into unlimited.
  const expiry=accountExpiryError(Number.isSafeInteger(Number(user.id))&&Number(user.id)>0?row(db,'SELECT account_expires_at FROM users WHERE id=?',[user.id]):null);
  if (expiry) return expiry;
  if (user.role === 'platform_admin') {
    if (user.org_id !== null && user.org_id !== undefined) return { code:'invalid_identity',message:'平台管理员账号归属无效' };
    return null;
  }
  if (!Number.isSafeInteger(Number(user.org_id)) || Number(user.org_id) <= 0) return { code:'no_org',message:'账号未归属有效机构' };
  const org=row(db,'SELECT id,status,contract_start,contract_end FROM orgs WHERE id=?',[user.org_id]);
  if (!org || org.status !== 'active') return { code:'org_disabled',message:'机构已停用或不存在，请联系平台管理员' };
  return orgServiceError(org);
}

const sensitive = /pass(word|wd)?|secret|token|code|key|credential|authorization|cookie|phone|api.?key/i;
function safeDetail(value, depth = 0) {
  if (depth > 4) return null;
  if (Array.isArray(value)) return value.slice(0,40).map(x => safeDetail(x,depth+1));
  if (value && typeof value==='object') {
    return Object.fromEntries(Object.entries(value).filter(([key])=>!sensitive.test(key)).slice(0,50).map(([key,val])=>[key,safeDetail(val,depth+1)]));
  }
  if (typeof value === 'string') return value.slice(0,200);
  return value ?? null;
}
export function auditAction(db, req, {action,target_type,target_id=null,org_id=req.user?.org_id??null,detail={},result='success'}) {
  run(db,'INSERT INTO permission_audit_logs(user_id,org_id,actor_role,action,target_type,target_id,result,detail_json,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
    [req.user?.id??null,org_id,req.user?.role??null,String(action),String(target_type),target_id==null?null:String(target_id),String(result),JSON.stringify(safeDetail(detail)),now()]);
}
