// 渲染层只通过预加载桥调用主进程；token 永远留在主进程里。
export const k = globalThis.window?.kaka;

export async function cloudRequest(path, { method = 'GET', body } = {}) {
  const r = await k.cloud.request({ method, path, body });
  if (!r.ok) {
    const err = new Error(r.error?.message || `请求失败（${r.status || '网络错误'}）`);
    err.code = r.error?.code || 'request_failed';
    err.status = r.status;
    throw err;
  }
  return r.data;
}

export const ROLE_LABEL = { student: '小小创客', teacher: '创客老师', org_admin: '机构管理员', platform_admin: '平台总管理员' };
export const KIND_LABEL = { web: '网页', game: '游戏', python: 'Python', cpp: 'C++', arduino: '硬件', image: '图像', video: '视频', audio: '音频', doc: '文档', scratch: '图形化' };

export function timeAgo(iso) {
  if (!iso) return '';
  const t = new Date(String(iso).replace(' ', 'T')).getTime();
  if (!Number.isFinite(t)) return String(iso).slice(0, 10);
  const diff = Date.now() - t;
  if (diff < 60 * 1000) return '刚刚';
  if (diff < 60 * 60 * 1000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 24 * 60 * 60 * 1000) return `${Math.floor(diff / 3600000)} 小时前`;
  if (diff < 7 * 24 * 60 * 60 * 1000) return `${Math.floor(diff / 86400000)} 天前`;
  const d = new Date(t);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

export function formatDate(iso) {
  if (!iso) return '—';
  const d = new Date(String(iso).replace(' ', 'T'));
  if (!Number.isFinite(d.getTime())) return String(iso).slice(0, 10);
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
}

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
