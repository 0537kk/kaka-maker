// 咔咔创客 · 认证：scrypt 口令哈希 + HMAC-SHA256 签名令牌（Bearer）
import crypto from 'node:crypto';
import { row } from './db.js';
import { isUnsafeProductionPassword } from './demo-credentials.js';
export { isUnsafeProductionPassword };
import { capabilitiesFor, hasPermission, identityError } from './permissions.js';
import { accountExpiryError, persistedAccountExpiryMs } from './account-expiry.js';
import { HttpError } from './crud.js';
import {activeMfaAccount,mfaReady,validMfaChallenge} from './auth-mfa.js';

export const TOKEN_TTL_SECONDS = Math.max(1,Math.trunc(Number(process.env.KAKA_TOKEN_TTL) || 7 * 24 * 3600));
const DEV_SECRET = 'kaka-dev-secret-change-in-production';
const isProduction = () => process.env.NODE_ENV === 'production';
function secret() {
  const configured = process.env.KAKA_JWT_SECRET;
  if (isProduction() && (!configured || configured === DEV_SECRET || configured.length < 32)) {
    throw new Error('Production requires KAKA_JWT_SECRET (at least 32 characters, not the development default)');
  }
  return configured || DEV_SECRET;
}
export function assertAuthConfig() { secret(); }
export function authRateDigest(scope,parts){return crypto.createHmac('sha256',secret()).update('kaka-auth-rate-v1\0'+scope+'\0'+JSON.stringify(parts)).digest('hex');}
export function mustChangePassword(user){return user?.must_change_password===1||user?.must_change_password===true;}

export function validNewPassword(password) {
  const p = typeof password === 'string' ? password : '';
  return p.length >= (isProduction() ? 10 : 6) && p.length <= 128 && Buffer.byteLength(p,'utf8')<=512 && p.trim().length>0 && !/[\p{Cc}\p{Cs}]/u.test(p) && (!isProduction() || !isUnsafeProductionPassword(p));
}
export function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 32).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password, stored = '') {
  if (typeof password !== 'string' || password.length > 128) return false;
  const [scheme, salt, hash] = String(stored).split('$');
  if (scheme !== 'scrypt' || !salt || !/^[0-9a-f]{64}$/.test(hash||'')) return false;
  const candidate = crypto.scryptSync(password, salt, 32);
  const expected = Buffer.from(hash, 'hex');
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

const dummyLoginHash=hashPassword(crypto.randomBytes(32).toString('hex'));
export function verifyLoginPassword(password,user){
 // Unknown users and damaged password hashes follow the same bounded KDF path.
 const valid=typeof password==='string'&&password.length>=1&&password.length<=128&&Buffer.byteLength(password,'utf8')<=512;
 const stored=typeof user?.password_hash==='string'&&/^scrypt\$[^$]{1,128}\$[a-f0-9]{64}$/.test(user.password_hash)?user.password_hash:dummyLoginHash;
 const ok=verifyPassword(valid?password:'invalid-login-credential',stored);
 return Boolean(valid&&user&&stored!==dummyLoginHash&&ok);
}
export function issueToken(user, { meeting_id, class_id, scope, challenge, mfa_verified=false } = {}) {
  const at=Date.now(), seconds=Math.floor(at/1000), authError=accountExpiryError(user,at);
  if(authError)throw new HttpError(403,authError.message,authError.code);
  if(mustChangePassword(user)&&!['password_change','mfa_pending'].includes(scope))
    throw new HttpError(403,'请先修改临时密码','password_change_required');
  if(scope!==undefined&&!['password_change','mfa_pending'].includes(scope))throw new HttpError(403,'登录凭据范围无效','invalid_identity');
  if(scope&&meeting_id!==undefined)throw new HttpError(403,'登录凭据范围无效','invalid_identity');
  const accountEnd=persistedAccountExpiryMs(user.account_expires_at);
  const payload = {
    uid: Number(user.id), role: user.role, org: user.org_id ?? null,
    tv: Number(user.token_version || 0), exp: seconds + TOKEN_TTL_SECONDS,
  };
  if(scope){
    payload.scope=scope;payload.exp=Math.min(payload.exp,seconds+10*60);
    if(scope==='mfa_pending'){
      if(typeof challenge!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(challenge)||mfa_verified)
        throw new HttpError(403,'登录凭据范围无效','invalid_identity');
      payload.challenge=challenge;
    }
  }
  if(mfa_verified===true)payload.mfa=true;
  if (meeting_id !== undefined) {
    payload.scope = 'meeting'; payload.meeting_id = Number(meeting_id);
    if (class_id !== undefined) payload.class_id = Number(class_id);
    payload.exp = Math.min(payload.exp,seconds+6*3600);
  }
  if(accountEnd!==null){
    const accountSeconds=Math.floor(accountEnd/1000);
    payload.exp=Math.min(payload.exp,accountSeconds);
    // JWT exp is integer seconds. Never round the account deadline up.
    if(payload.exp===accountSeconds&&payload.exp*1000-at<1000)
      throw new HttpError(403,'账号有效期即将到期，请联系管理员续期后登录','account_expired');
  }
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret()).update(body).digest('base64url');
  return {token:`${body}.${sig}`,expires_in:payload.exp-seconds};
}
// Preserve the existing token-only helper for internal fixtures and callers.
export function signToken(user,scope){return issueToken(user,scope).token;}

export function verifyToken(token) {
  try {
    if (typeof token !== 'string' || token.length > 4096) return null;
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [body,sig] = parts;
    if (!body || !sig) return null;
    const expected = crypto.createHmac('sha256', secret()).update(body).digest('base64url');
    const a = Buffer.from(sig); const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload || !Number.isSafeInteger(payload.uid) || payload.uid <= 0 || !Number.isSafeInteger(payload.tv) || payload.tv < 0 ||
        !Number.isSafeInteger(payload.exp) || payload.exp <= Math.floor(Date.now() / 1000) ||
        (payload.mfa!==undefined&&payload.mfa!==true) ||
        (payload.scope!==undefined&&!['meeting','password_change','mfa_pending'].includes(payload.scope)) ||
        (payload.scope==='meeting'&&(!Number.isSafeInteger(payload.meeting_id)||payload.meeting_id<=0)) ||
        (payload.scope!=='meeting'&&(payload.meeting_id!==undefined||payload.class_id!==undefined)) ||
        (payload.scope==='mfa_pending'&&(typeof payload.challenge!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(payload.challenge)||payload.mfa===true)) ||
        (payload.scope!=='mfa_pending'&&payload.challenge!==undefined))return null;
    return payload;
  } catch { return null; }
}

export function publicUser(u, auth = {}) {
  if (!u) return null;
  if(['mfa_pending','password_change'].includes(auth.scope))return {id:u.id,name:u.name,role:u.role,must_change_password:mustChangePassword(u),mfa_enabled:u.mfa_enabled===true,capabilities:[]};
  return {
    id: u.id, phone: u.phone, name: u.name, role: u.role, org_id: u.org_id, status: u.status,
    package_id: u.package_id, package_expire_at: u.package_expire_at, valid_until: u.valid_until, account_expires_at:u.account_expires_at??null,
    last_login_at: u.last_login_at, created_at: u.created_at, must_change_password:mustChangePassword(u),mfa_enabled:u.mfa_enabled===true,capabilities: sessionCapabilities(u,auth),
  };
}
export function sessionCapabilities(user, auth={}) {
  if(['mfa_pending','password_change'].includes(auth.scope))return [];
  const caps=capabilitiesFor(user);
  if (auth.scope !== 'meeting') return caps;
  return caps.filter(c=>['meeting.read','work.manage','work.read','ai.use','knowledge.search','teaching_tools.use','student_protection.read','safety_report.create'].includes(c));
}
const deny = (reply,status,code,message) => reply.code(status).send({error:{message,type:status===401?'authentication_error':'permission_error',code}});
function isMeetingRoute(req, meetingId) {
  const path=String(req.url||'').split('?')[0];
  if (path==='/api/auth/me' || path==='/api/auth/logout' || path==='/api/org/meetings/current') return true;
  if (path==='/api/org/student-protection/me' && req.method==='GET') return true;
  if(path==='/api/org/media-reviews'&&['GET','POST'].includes(req.method)||req.method==='GET'&&(path==='/api/org/media-reviews/status'||/^\/api\/org\/media-reviews\/[1-9][0-9]*(?:\/content)?$/.test(path)))return true;
  if(req.method==='POST'&&/^\/api\/org\/media-reviews\/[1-9][0-9]*\/withdraw$/.test(path))return true;
  if (path==='/api/org/safety-reports' && req.method==='POST') return true;
  if (path===`/api/org/meetings/${meetingId}` || path===`/api/org/meetings/${meetingId}/prompts`) return true;
  if (req.method==='GET' && new RegExp('^/api/org/meetings/'+meetingId+'/assets/[1-9][0-9]*/(?:download|preview)$').test(path)) return true;
  const knowledgePaths=['/api/org/knowledge/libraries','/api/org/knowledge/search','/api/org/knowledge/resolve','/api/org/knowledge/answer',`/api/org/knowledge/answer/meetings/${meetingId}`];
  const teachingPaths=['/api/org/mcp','/api/org/teaching-features/catalog','/api/org/teaching-features/skills/storyboard_plan','/api/org/teaching-features/skills/debug_reflection','/api/org/teaching-features/skills/lesson_reflection'];
  return path.startsWith('/api/org/ai/') || path==='/api/org/cloud/works' || path.startsWith('/api/org/cloud/works/') || knowledgePaths.includes(path) || teachingPaths.includes(path);
}
export function guard(db, roles = null, permissions = null) {
  return async (req, reply) => {
    const header = req.headers.authorization || '';
    const token = typeof header==='string' && /^Bearer /i.test(header) ? header.slice(7).trim() : '';
    if (!token) return deny(reply,401,'unauthorized','未登录或登录已过期');
    const payload = verifyToken(token);
    if (!payload) return deny(reply,401,'token_expired','登录已过期，请重新登录');
    const user = row(db, 'SELECT * FROM users WHERE id = ?', [payload.uid]);
    if (!user || user.status !== 'active' || Number(user.token_version || 0) !== payload.tv ||
        user.role !== payload.role || (user.org_id??null) !== (payload.org??null)) {
      return deny(reply,401,'session_revoked','登录状态已失效');
    }
    const identity = identityError(db,user);
    if (identity) return deny(reply,403,identity.code,identity.message);
    if(![0,1].includes(user.must_change_password))return deny(reply,403,'credential_state_invalid','账号安全状态异常，请联系管理员');
    const mfa=activeMfaAccount(db,user.id);
    user.mfa_enabled=Boolean(mfa);
    const route=String(req.url||'').split('?')[0],post=req.method==='POST',logout=post&&route==='/api/auth/logout';
    if(mfa&&!logout&&isProduction()&&req.protocol!=='https')return deny(reply,403,'auth_https_required','管理员二次验证需要 HTTPS');
    if(mfa&&!logout&&!mfaReady(mfa))return deny(reply,503,'mfa_unavailable','管理员二次验证密钥暂不可用，请联系维护负责人');
    if(payload.scope==='mfa_pending'){
      if(!mfa||!validMfaChallenge(db,user,payload.challenge))return deny(reply,401,'mfa_verification_failed','二次验证凭据失效，请重新登录');
      if(!logout&&!(post&&route==='/api/auth/mfa/verify'))return deny(reply,403,'mfa_required','请先完成二次验证');
      req.user=user;req.auth=payload;return;
    }
    if(mfa&&!logout&&payload.mfa!==true)return deny(reply,403,'mfa_required','请先完成二次验证');
    if(payload.scope==='password_change'){
      if(!mustChangePassword(user))return deny(reply,401,'session_revoked','登录状态已失效');
      if(!logout&&!(post&&route==='/api/auth/password/change'))return deny(reply,403,'password_change_required','请先修改临时密码');
      req.user=user;req.auth=payload;return;
    }
    if(mustChangePassword(user)&&!logout)return deny(reply,403,'password_change_required','请先修改临时密码');
    if (roles && !roles.includes(user.role)) return deny(reply,403,'forbidden','无权访问该资源');
    const required = permissions ? (Array.isArray(permissions)?permissions:[permissions]) : [];
    if (required.some(code=>!hasPermission(user,code)||!sessionCapabilities(user,payload).includes(code))) return deny(reply,403,'forbidden','无权访问该资源');
    if (payload.scope==='meeting') {
      const m = row(db, 'SELECT m.*,c.org_id AS class_org,c.status AS class_status FROM meetings m JOIN classes c ON c.id=m.class_id WHERE m.id=? AND m.org_id=?',[payload.meeting_id,user.org_id]);
      if (user.role !== 'student' || !m || m.state !== 'live' || m.class_status !== 'active' || Number(m.class_org)!==Number(user.org_id) ||
        (payload.class_id!==undefined && Number(m.class_id)!==payload.class_id) ||
        !row(db,'SELECT 1 AS ok FROM class_members WHERE class_id=? AND user_id=?',[m.class_id,user.id]) ||
        !row(db,'SELECT 1 AS ok FROM meeting_members WHERE meeting_id=? AND user_id=?',[m.id,user.id])) {
        return deny(reply,401,'session_revoked','课堂交接会话已结束或无效，请正常登录');
      }
      if (!isMeetingRoute(req,m.id)) return deny(reply,403,'meeting_scope','此会话仅限当前课堂');
      payload.class_id = Number(m.class_id);
      if (req.body?.meeting_id != null && Number(req.body.meeting_id)!==m.id) return deny(reply,403,'meeting_scope','此会话仅限当前课堂');
    }
    req.user = user;
    req.auth = payload;
  };
}

export function randomCode(len = 6) {
  let out = '';
  for (let i = 0; i < len; i++) out += crypto.randomInt(0, 10);
  return out;
}
