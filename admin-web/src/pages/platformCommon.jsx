// 平台管理端 · 共用工具（原创）
import React, { useMemo } from 'react';
import { Badge } from '../components.jsx';
import { api, ROLE_LABEL, fmtTime, fmtDate, fmtNum, fmtMoney } from '../api.js';
import { useAsync } from './OrgPages.jsx';

export const KIND_META = {
  web: { label: '创意网页', tone: 'blue', c1: '#2f7cf6', c2: '#7db4ff' },
  game: { label: '小游戏', tone: 'purple', c1: '#6c5ce7', c2: '#a29bfe' },
  python: { label: 'Python', tone: 'green', c1: '#16a36a', c2: '#67d5a8' },
  cpp: { label: 'C++', tone: 'amber', c1: '#d97706', c2: '#fbbf24' },
  arduino: { label: 'Arduino', tone: 'pink', c1: '#e8508f', c2: '#ff9bc2' },
  microbit: { label: 'micro:bit', tone: 'orange', c1: '#ff8a4c', c2: '#ffc074' },
  image: { label: 'AI 绘画', tone: 'pink', c1: '#db2777', c2: '#f9a8d4' },
  video: { label: 'AI 视频', tone: 'blue', c1: '#0ea5b7', c2: '#7dd3fc' },
  audio: { label: 'AI 音乐', tone: 'purple', c1: '#7c3aed', c2: '#c4b5fd' },
  doc: { label: '文档', tone: 'gray', c1: '#64748b', c2: '#94a3b8' },
};
export const kindMeta = (k) => KIND_META[k] || { label: k || '其他', tone: 'gray', c1: '#6c5ce7', c2: '#a29bfe' };
export const MODALITY_LABEL = { chat: '对话', image: '生成图片', video: '生成视频', podcast: '生成播客', audio: '生成配音', asr: '语音听写', realtime: '语音对话', code: '代码（历史）', vision: '视觉（历史）' };
export const modalityLabel = (m) => MODALITY_LABEL[m] || m || '—';
export const MODALITY_TONE = { chat: 'purple', code: 'blue', vision: 'green', image: 'pink', video: 'orange', audio: 'amber', podcast: 'pink', asr: 'green', realtime: 'blue' };
export const USER_STATUS_LABEL = { active: '正常', disabled: '已禁用', deleted: '已注销' };
export const PAY_STATUS_LABEL = { pending: '待支付', paid: '已支付', closed: '已关闭', cancelled: '已取消', failed: '支付失败', refunded: '已退款' };
export const LOGIN_RESULT_LABEL = { success: '成功', failed: '失败', fail: '失败', locked: '已锁定' };
export const roleLabel = (r) => ROLE_LABEL[r] || r || '—';

export function useOrgs() {
  const q = useAsync(() => api('/admin/orgs?page_size=200'), []);
  const orgs = q.data || [];
  const orgMap = useMemo(() => Object.fromEntries(orgs.map((o) => [Number(o.id), o])), [orgs]);
  return { orgs, orgMap, loading: q.loading, error: q.error, reload: q.reload };
}

export function OrgName({ orgId, orgMap }) {
  if (orgId === null || orgId === undefined) return <Badge tone="purple">平台官方</Badge>;
  const o = orgMap?.[Number(orgId)];
  return <span>{o?.name || `机构 #${orgId}`}</span>;
}

export function OrgSelectOptions(orgs, withOfficial = false) {
  const opts = orgs.map((o) => ({ value: o.id, label: `${o.name}${o.status === 'active' ? '' : '（' + (o.status || '') + '）'}` }));
  return withOfficial ? [{ value: '', label: '平台官方（所有机构）' }, ...opts] : opts;
}

/* 简洁的横向占比条，用于平台各统计页 */
export function MeterBar({ value, max = 100, color = 'var(--primary)', height = 8 }) {
  const pct = max > 0 ? Math.max(0, Math.min(100, (Number(value || 0) / max) * 100)) : 0;
  return (
    <div style={{ height, borderRadius: height, background: '#eef1f8', overflow: 'hidden' }}>
      <div style={{ height: '100%', width: `${pct}%`, background: color, borderRadius: height, transition: 'width .3s' }} />
    </div>
  );
}

export { api, ROLE_LABEL, fmtTime, fmtDate, fmtNum, fmtMoney };
