import {studentProtectionView} from './student-protection.mjs';
import {safetyAccess} from './safety-reports.mjs';
import {privacyAccess} from './privacy-requests.mjs';

const ORG_ROLES=new Set(['org_admin','teacher','student']);
const IDENTITY_ERRORS=new Set(['session_revoked','token_expired','unauthorized','account_disabled','org_disabled','invalid_identity','no_org','org_service_not_started','org_service_expired','org_service_window_invalid','account_expired','account_expiry_invalid','mfa_required','password_change_required','credential_state_invalid','auth_https_required']);
function capabilitiesOf(reply){
  const a=Array.isArray(reply?.capabilities)?reply.capabilities.filter(x=>typeof x==='string'):null;
  const b=Array.isArray(reply?.user?.capabilities)?reply.user.capabilities.filter(x=>typeof x==='string'):null;
  return [...new Set(a&&b?a.filter(x=>b.includes(x)):a||b||[])];
}
export function normalizeSession(reply){
  const user=reply?.user;
  if(!reply?.ok||!user||!Number.isSafeInteger(Number(user.id))||Number(user.id)<=0||user.status!=='active')return null;
  if(user.role==='platform_admin'){
    if(user.org_id!=null||reply.org!=null)return null;
  } else if(!ORG_ROLES.has(user.role)||!reply.org||reply.org.status!=='active'||Number(reply.org.id)!==Number(user.org_id)||Number(user.org_id)<=0)return null;
  const capabilities=capabilitiesOf(reply);
  return {user:{...user,capabilities},org:reply.org||null,capabilities,studentProtection:user.role==='student'?studentProtectionView(reply.student_protection):null,epoch:Number.isSafeInteger(reply.session_epoch)?reply.session_epoch:null};
}
export function desktopAccess(session){
  const caps=new Set(session?.capabilities||[]);
  const role=session?.user?.role;
  const platform=role==='platform_admin';
  const member=ORG_ROLES.has(role)&&session?.org?.status==='active'&&Number(session.org.id)===Number(session?.user?.org_id);
  const has=x=>Boolean(member&&caps.has(x));
  const workspace=has('work.manage');
  // Existing classroom handoff grants meeting.read/work.read but not general class.read.
  const classroomOnly=has('meeting.read')&&!has('class.read');
  return {
    platform,workspace,academic:!classroomOnly&&(has('academic.read')||has('academic.read_own')||has('academic.attendance')),safetyReports:safetyAccess(session).allowed,privacyRequests:privacyAccess(session),ai:workspace&&has('ai.use'),courses:has('course.read')&&!classroomOnly,
    classroomOnly,studentClassroom:role==='student'&&has('meeting.read'),
    teacherAssignments:role==='teacher'&&!classroomOnly&&has('assignment.read'),
    studentAssignments:role==='student'&&!classroomOnly&&(has('assignment.read')||has('learning.read')),
    teacherPrep:role==='teacher'&&!classroomOnly&&(has('class.read')||has('course.read')),
    teacherClassroom:role==='teacher'&&!classroomOnly&&has('class.read')&&has('course.read')&&has('meeting.read'),
    community:has('work.read')&&!classroomOnly,
    hackathon:!classroomOnly&&(has('hackathon.submit')||has('hackathon.review')||has('work.review')),
    submitHackathon:role==='student'&&has('hackathon.submit')&&!classroomOnly,
    workRead:has('work.read'),workManage:workspace,materials:has('material.read'),creativeMaterials:has('creative_material.read')&&has('class.read'),
  };
}
export function canUseWork(session,work){
  return Boolean(desktopAccess(session).workManage&&work&&work.can_edit!==false&&Number(work.user_id)===Number(session.user.id)&&Number(work.org_id)===Number(session.org.id));
}
// Fixed, safe explanations for login and live server identity revocation.
export function accountSessionMessage(error,fallback='登录失败，请稍后再试'){
 if(error?.code==='account_expired')return '账号有效期已到期，请联系管理员续期后重新登录。';
 if(error?.code==='account_expiry_invalid')return '账号有效期配置无效，请联系管理员核对。';
 return error?.message||fallback;
}
export function sessionFailure(result,path=''){
  if(path==='/api/auth/login')return false;
  return result?.status===401||(result?.status===403&&(path==='/api/auth/me'||IDENTITY_ERRORS.has(result.error?.code)));
}
export function firstPage(access){
  if(access?.studentClassroom&&access.classroomOnly)return 'studentClassroom';
  return ['workspace','studentClassroom','teacherPrep','teacherClassroom','studentAssignments','teacherAssignments','academic','community','courses','hackathon','safetyReports','privacyRequests'].find(k=>access?.[k]===true)||'unavailable';
}
