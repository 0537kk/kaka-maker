// 咔咔创客 · 管理后台 API 客户端
import { createContext, useContext } from 'react';

const TOKEN_KEY = 'kaka_admin_token';

export const auth = {
  get token() { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; } },
  set(t) { try { localStorage.setItem(TOKEN_KEY, t); } catch { /* ignore */ } },
  clear() { try { localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ } },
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

/** path 以 / 开头、不含 /api 前缀，如 '/org/accounts?role=student' */
export async function api(path, { method = 'GET', body, signal } = {}) {
  const headers = { Accept: 'application/json' };
  if (auth.token) headers.Authorization = `Bearer ${auth.token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(`/api${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, signal });
  } catch (e) {
    if (e?.name === 'AbortError') throw e;
    throw new ApiError('无法连接服务器，请确认后端已启动（默认 http://127.0.0.1:8787）', 0, 'network_error');
  }
  const ct = res.headers.get('content-type') || '';
  const isJson = ct.includes('application/json');
  let payload = null;
  if (isJson) { try { payload = await res.json(); } catch { payload = null; } }
  if (!res.ok) {
    const msg = payload?.error?.message || payload?.message || `请求失败（${res.status}）`;
    const code = payload?.error?.code || '';
    if (res.status === 401 && path !== '/auth/login') {
      auth.clear();
      window.dispatchEvent(new CustomEvent('kaka:unauthorized'));
    }
    throw new ApiError(msg, res.status, code);
  }
  return isJson ? payload : payload ?? res;
}

export async function downloadFile(path, filename) {
  const headers = {};
  if (auth.token) headers.Authorization = `Bearer ${auth.token}`;
  const res = await fetch(`/api${path}`, { headers });
  if (!res.ok) throw new ApiError(`下载失败（${res.status}）`, res.status);
  const blob = await res.blob();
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
