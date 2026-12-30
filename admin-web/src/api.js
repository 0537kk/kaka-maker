// 咔咔创客 · 管理后台 API 客户端
import { createContext, useContext } from 'react';
import {brand,brandStorageKey} from './brand.js';
import {institutionOperationError} from './pages/institution-entitlements.js';
import {accountExpiryError} from './pages/account-expiry.js';
import {rateLimitMessage,retryAfterSeconds,rateConfigError} from './pages/rate-limit-policy.js';
import {institutionSecureTransport} from './pages/institution-secure-transport.js';
import {secureAuthOrigin,isAuthSecurityPath,safeAuthError} from './pages/account-security-policy.js';

const TOKEN_KEY = brandStorageKey('kaka_admin_token');

export const auth = {
  notice: '',
  get token() { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; } },
  set(t) { this.notice=''; try { localStorage.setItem(TOKEN_KEY, t); } catch { /* ignore */ } },
  clear() { this.notice=''; try { localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ } },
};

export class ApiError extends Error {
  constructor(message, status = 0, code = '') { super(message); this.status = status; this.code = code; }
}

export function toQuery(params = {}) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    q.set(k, String(v));
  }
  const s = q.toString();
  return s ? `?${s}` : '';
}

const invalidIdentityCodes = new Set(['mfa_required','password_change_required','credential_state_invalid','auth_https_required','org_disabled','account_disabled','invalid_identity','no_org','session_revoked','org_service_not_started','org_service_expired','org_service_window_invalid','account_expired','account_expiry_invalid']);
function apiErrorForResponse(status,payload,path,retryAfterHeader,transient=false,requestToken=auth.token) {
  const code=payload?.error?.code || '';
  const original=payload?.error?.message || payload?.message || '';
  const identityInvalid=status===403&&invalidIdentityCodes.has(code);
  const retryAfter=retryAfterSeconds(retryAfterHeader);
  let message=original||`请求失败（${status}）`;
  if(status===403&&!identityInvalid) message=/[权]|禁止|不能|仅限/.test(original)?original:'当前账号无权执行此操作，请联系管理员确认权限。';
  message=accountExpiryError({code,message:institutionOperationError({code,message})});
  if(status===429)message=rateLimitMessage(code,retryAfter)||message;
  else if(status===400||status===409)message=rateConfigError(code)||message;
  if(isAuthSecurityPath(path))message=safeAuthError(code,status===429?retryAfter:null);
  const wrongFactor=status===401&&code==='mfa_verification_failed'&&isAuthSecurityPath(path)&&path!=='/auth/me'&&path!=='/auth/logout';
  if(!transient&&requestToken&&requestToken===auth.token&&path!=='/auth/login'&&((status===401&&!wrongFactor)||identityInvalid)) {
    auth.clear();
    auth.notice=identityInvalid?(message||'账号或所属机构不可用，请联系管理员。'):'登录状态已失效，请重新登录。';
    window.dispatchEvent(new CustomEvent('kaka:unauthorized'));
  }
  const error=new ApiError(message,status,code);
  if(retryAfter!==null)error.retryAfter=retryAfter;
  return error;
}
/** path 以 / 开头、不含 /api 前缀，如 '/org/accounts?role=student' */
export async function api(path,{method='GET',body,signal,temporaryToken,expectedToken,privateRequest=false}={}) {
  const security=isAuthSecurityPath(path);
  if(privateRequest&&!secureAuthOrigin())throw new ApiError('此私有请求必须通过安全连接完成。',403,'secure_transport_required');
  const institutionPrivate=/^\/(?:org\/(?:student-protection|media-reviews)(?:\/|$|\?)|admin\/student-media-policy(?:\/|$|\?))/.test(path);
  if(institutionPrivate&&!institutionSecureTransport(globalThis.window?.location,globalThis.window?.isSecureContext))throw new ApiError('学生保护与媒体审核须通过 HTTPS 安全连接处理。',403,'institution_https_required');
  const privateKnowledge=/^\/(?:admin|org)\/knowledge-(?:docs\/(?:import(?:-preview)?|\d+\/embeddings\/(?:index|preview))|bases\/\d+\/embeddings\/(?:status|search))$/.test(path);
  if(privateKnowledge&&!secureAuthOrigin())throw new ApiError('知识文件或向量操作需要 HTTPS 安全通道。',403,'knowledge_https_required');
  if(security&&!secureAuthOrigin())throw new ApiError(safeAuthError('auth_https_required'),403,'auth_https_required');
  if(temporaryToken!==undefined&&(!['/auth/login','/auth/logout','/auth/me','/auth/mfa/verify','/auth/password/change'].includes(path)||expectedToken!==undefined))throw new ApiError('临时验证仅允许固定安全接口。',403,'invalid_auth_challenge');
  if(expectedToken!==undefined&&(!expectedToken||expectedToken!==auth.token))throw new ApiError('登录会话已变更，请重新操作。',409,'session_changed');
  const headers = { Accept: 'application/json' };
  const requestToken=path==='/auth/login'?'':temporaryToken===undefined?auth.token:temporaryToken;
  if (requestToken) headers.Authorization = `Bearer ${requestToken}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(`/api${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, signal, ...(privateRequest||privateKnowledge||institutionPrivate||security||temporaryToken!==undefined?{redirect:'error',cache:'no-store',credentials:'omit'}:{}) });
  } catch (e) {
    if (e?.name === 'AbortError') throw e;
    throw new ApiError(`无法连接服务器，请确认本品牌后台已启动（配置地址 ${brand.api_base}）`, 0, 'network_error');
  }
  const ct = res.headers.get('content-type') || '';
  const isJson = ct.includes('application/json');
  let payload = null;
  if (isJson) { try { payload = await res.json(); } catch { payload = null; } }
  if(temporaryToken===undefined&&requestToken&&requestToken!==auth.token)throw new ApiError('登录会话已变更，旧请求已丢弃。',409,'session_changed');
  if(!res.ok)throw apiErrorForResponse(res.status,payload,path,res.headers.get('Retry-After'),temporaryToken!==undefined,requestToken);
  return isJson ? payload : payload ?? res;
}

export async function downloadFile(path, filename) {
  const headers = {},requestToken=auth.token;
  if(requestToken)headers.Authorization=`Bearer ${requestToken}`;
  const res = await fetch(`/api${path}`, { headers });
  if(requestToken&&requestToken!==auth.token)throw new ApiError('登录会话已变更，旧下载已丢弃。',409,'session_changed');
  if(!res.ok){let payload=null;try{payload=await res.json();}catch{/* 非 JSON 响应 */}throw apiErrorForResponse(res.status,payload,path,res.headers.get('Retry-After'),false,requestToken);}
  const blob = await res.blob();
  if(requestToken&&requestToken!==auth.token)throw new ApiError('登录会话已变更，旧下载已丢弃。',409,'session_changed');
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename || 'download.csv';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function fmtTime(v) {
  if (!v) return '—';
  const d = new Date(String(v).replace(' ', 'T') + (String(v).includes('Z') ? '' : 'Z'));
  if (Number.isNaN(d.getTime())) return String(v);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
export function fmtDate(v) { return v ? fmtTime(v).slice(0, 10) : '—'; }
export function fmtNum(v) { return Number(v || 0).toLocaleString('zh-CN'); }
export function fmtMoney(v) { return `¥${Number(v || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`; }

export const AuthContext = createContext(null);
export function useAuth() { return useContext(AuthContext); }

export const ROLE_LABEL = { platform_admin: '平台管理员', org_admin: '机构管理员', teacher: '老师', student: '学员' };
export const SOURCE_LABEL = { official: '官方课', school: '本校课', plaza: '广场课' };
export const STATUS_LABEL = {
  active: '启用', disabled: '已停用', deleted: '已删除', draft: '草稿', published: '已发布', archived: '已归档', taken_down: '已下架',
  pending: '待支付', paid: '已支付', closed: '已关闭', activated: '已开通', void: '已作废',
  approved: '已通过', rejected: '已驳回', live: '进行中', ended: '已结束', success: '成功', failed: '失败',
};
export function parseJsonField(v, fallback = []) {
  if (v === null || v === undefined || v === '') return fallback;
  if (typeof v === 'object') return v;
  try { return JSON.parse(v); } catch { return fallback; }
}
