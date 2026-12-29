import { can } from '../permissions.js';
import { useAuth } from '../api.js';
// 平台管理端 · 作品库 / 黑客松 / 站内信 / 登录日志 / 微信访客 / 风控禁用 / 访问限流（原创本地实现）
import React, { useEffect, useMemo, useState } from 'react';
import {RATE_SCOPES,RATE_PRECEDENCE,RATE_MIN,RATE_MAX,rateScopeLabel,enabledRule,rateRulePatch,verifiedRatePolicy,verifiedEffectiveRate} from './rate-limit-policy.js';
import {
  FolderKanban, Trophy, Inbox, ScrollText, QrCode, ShieldAlert, Gauge, RefreshCw, AlertTriangle, Send, CheckCircle2, XCircle,
  Eye, EyeOff, Search, Building2, Users, Clock, Globe2, MapPin, Smartphone, ShieldCheck, Trash2, Pencil, Plus, Save, Radio, Lock,
  MessageSquareText, Filter, CircleSlash2, RotateCcw, Award, ExternalLink, Info, TimerReset, Activity, ShieldX,
} from 'lucide-react';
import {
  api, fmtTime, fmtDate, fmtNum, useOrgs, OrgSelectOptions, roleLabel, LOGIN_RESULT_LABEL, MODALITY_LABEL,
} from './platformCommon.jsx';
import { useAsync } from './OrgPages.jsx';
import {
  PageHeader, StatCard, Badge, Button, Modal, Field, Input, Textarea, Select, SearchBox, EmptyState, Loading,
  DataTable, useToast, useConfirm, StatusBadge, Switch, Tabs,
} from '../components.jsx';

const WORK_STATUS = { draft: ['草稿', 'gray'], published: ['已发布', 'green'], taken_down: ['已下架', 'red'], reviewing: ['审核中', 'amber'], rejected: ['已驳回', 'red'] };
const WORK_KIND = { web: '网页', game: '游戏', python: 'Python', app: '应用', other: '其他' };
const SUB_STATUS = { pending: ['待审核', 'amber'], approved: ['已通过', 'green'], rejected: ['已驳回', 'red'] };
const INBOX_KIND = { system: ['系统通知', 'blue'], reward: ['奖励通知', 'amber'], course: ['课程提醒', 'purple'], hackathon: ['黑客松', 'pink'] };

function LoadingBlock({ q, children }) {
  if (q.loading && !q.data) return <Loading text="正在加载数据…" />;
  if (q.error && !q.data) return <EmptyState icon={AlertTriangle} title="加载失败" desc={q.error.message} action={<Button onClick={() => q.reload().catch(() => {})}>重试</Button>} />;
  return children;
}

/* ============================================================
   作品库（全平台作品 + 下架 / 恢复）
============================================================ */
export function SuperWorks() {
  const {user}=useAuth(); const review=can(user,'work.review');
  const toast = useToast(); const confirm = useConfirm();
  const q = useAsync(async () => {
    const [w, u] = await Promise.all([api('/admin/works?page_size=200'), api('/admin/users?page_size=200')]);
    return { works: w.data || [], users: u.data || [] };
  }, []);
  const { orgs, orgMap } = useOrgs();
  const [status, setStatus] = useState(''); const [org, setOrg] = useState(''); const [kind, setKind] = useState(''); const [search, setSearch] = useState('');
  const [detail, setDetail] = useState(null); const [takedown, setTakedown] = useState(null); const [reason, setReason] = useState(''); const [busy, setBusy] = useState(false);
  const works = q.data?.works || [];
  const userMap = useMemo(() => Object.fromEntries((q.data?.users || []).map((u) => [Number(u.id), u])), [q.data]);
  const stats = useMemo(() => works.reduce((m, w) => { m.total += 1; m.views += Number(w.views || 0); if (w.status === 'published') m.published += 1; if (w.status === 'taken_down') m.taken += 1; if (w.status === 'draft') m.draft += 1; return m; }, { total: 0, published: 0, taken: 0, draft: 0, views: 0 }), [works]);
  const rows = useMemo(() => works.filter((w) => {
    if (status && w.status !== status) return false; if (org && String(w.org_id) !== String(org)) return false; if (kind && w.kind !== kind) return false;
    if (search.trim()) { const k = search.trim().toLowerCase(); return `${w.title || ''}${w.description || ''}${w.project_id || ''}${w.author_name || ''}${userMap[Number(w.user_id)]?.name || ''}`.toLowerCase().includes(k); }
    return true;
  }), [works, status, org, kind, search, userMap]);

  const doRestore = async (w) => {
    if(!review)return;
    const ok = await confirm({ title: '恢复上架', okText: '恢复为已发布', message: `确定恢复作品《${w.title}》吗？恢复后作品会重新出现在机构作品社区中。` }); if (!ok) return;
    try { await api(`/admin/works/${w.id}/restore`, { method: 'POST', body: {} }); toast.success('作品已恢复为已发布'); setDetail(null); await q.reload(true); } catch (e) { toast.error(e); }
  };
  const submitTakedown = async () => {
    if(!review)return;
    if (!reason.trim()) { toast.error('请填写下架原因'); return; }
    setBusy(true);
    try { await api(`/admin/works/${takedown.id}/takedown`, { method: 'POST', body: { reason: reason.trim() } }); toast.success('作品已下架，原因已记录'); setTakedown(null); setReason(''); setDetail(null); await q.reload(true); } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  return (
    <>
      <PageHeader title="平台作品库" icon={FolderKanban} sub="查看全平台机构学员发布的作品，对不符合规范的作品执行下架并记录原因，也可恢复误下架的作品。" actions={<Button variant="outline" icon={RefreshCw} onClick={() => q.reload().catch(() => {})}>刷新</Button>} />
      <div className="grid g4 mb16">
        <StatCard label="作品总数" value={fmtNum(stats.total)} icon={FolderKanban} tone="purple" hint={`已发布 ${stats.published} · 草稿 ${stats.draft}`} />
        <StatCard label="已发布作品" value={fmtNum(stats.published)} icon={CheckCircle2} tone="green" hint="在机构作品社区公开展示" />
        <StatCard label="已下架作品" value={fmtNum(stats.taken)} icon={EyeOff} tone="red" hint="被平台审核下架，可在详情中恢复" />
        <StatCard label="累计浏览" value={fmtNum(stats.views)} icon={Eye} tone="blue" hint="全部作品访问次数合计" />
      </div>
      <div className="card pad-0">
        <div className="filter-bar" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', padding: '14px 16px' }}>
          <SearchBox value={search} onChange={setSearch} placeholder="搜索作品名称、作者、简介…" width={240} />
          <Select value={status} onChange={(e) => setStatus(e.target.value)} placeholder="全部状态" options={Object.entries(WORK_STATUS).map(([value, [label]]) => ({ value, label }))} style={{ width: 'auto', minWidth: 110 }} />
          <Select value={kind} onChange={(e) => setKind(e.target.value)} placeholder="全部类型" options={Object.entries(WORK_KIND).map(([value, label]) => ({ value, label }))} style={{ width: 'auto', minWidth: 110 }} />
          <Select value={org} onChange={(e) => setOrg(e.target.value)} placeholder="全部机构" options={OrgSelectOptions(orgs)} style={{ width: 'auto', minWidth: 150 }} />
          <div className="spacer" /><span className="small muted">共 {rows.length} / {works.length} 件作品</span>
        </div>
        <LoadingBlock q={q}>
          <div style={{ padding: '0 12px 14px' }}>
            <DataTable rows={rows} emptyText={works.length === 0 ? '还没有学员发布作品' : '没有符合条件的作品'} emptyDesc={works.length === 0 ? '学员在作品社区发布作品后会出现在这里。' : '调整筛选条件后再试。'} columns={[
              { key: 'title', title: '作品', render: (w) => <div><b style={{ fontSize: 13.5 }}>{w.title}</b><div className="small muted" style={{ marginTop: 3, maxWidth: 300, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{w.description || '暂无简介'}</div><div className="small muted mono" style={{ marginTop: 2 }}>{w.project_id || `work-${w.id}`}</div></div> },
              { key: 'author', title: '作者', render: (w) => { const u = userMap[Number(w.user_id)]; return <div><div className="small">{w.author_name || u?.name || `用户 #${w.user_id}`}</div><div className="small muted">{roleLabel(u?.role || 'student')}</div></div>; } },
              { key: 'org', title: '所属机构', render: (w) => <span className="small">{orgMap?.[Number(w.org_id)]?.name || `机构 #${w.org_id}`}</span> },
              { key: 'kind', title: '类型', render: (w) => <Badge tone="blue">{WORK_KIND[w.kind] || w.kind || '其他'}</Badge> },
              { key: 'views', title: '浏览', align: 'right', render: (w) => <span className="mono small">{fmtNum(w.views || 0)}</span> },
              { key: 'status', title: '状态', render: (w) => { const [label, tone] = WORK_STATUS[w.status] || [w.status, 'gray']; return <div><Badge tone={tone} dot>{label}</Badge>{w.status === 'taken_down' && w.takedown_reason ? <div className="small muted" style={{ marginTop: 4, maxWidth: 150 }}>原因：{w.takedown_reason}</div> : null}</div>; } },
              { key: 'updated_at', title: '更新时间', render: (w) => <span className="small muted" style={{ whiteSpace: 'nowrap' }}>{fmtTime(w.updated_at || w.created_at)}</span> },
              { key: '__ops', title: '操作', width: 1, render: (w) => <div className="actions">
                <Button size="sm" variant="ghost" icon={Eye} onClick={() => setDetail(w)}>详情</Button>
                {review && w.status === 'published' ? <Button size="sm" variant="ghost-danger" icon={EyeOff} onClick={() => { setReason(''); setTakedown(w); }}>下架</Button> : null}
                {review && w.status === 'taken_down' ? <Button size="sm" variant="ghost" icon={RotateCcw} onClick={() => doRestore(w)}>恢复</Button> : null}
              </div> },
            ]} />
          </div>
        </LoadingBlock>
      </div>

      <Modal open={!!detail} title={detail ? `作品详情 · ${detail.title}` : ''} onClose={() => setDetail(null)} width={620}
        footer={detail ? <><Button variant="outline" onClick={() => setDetail(null)}>关闭</Button>{review && detail.status === 'published' ? <Button variant="danger" icon={EyeOff} onClick={() => { setReason(''); setTakedown(detail); }}>下架该作品</Button> : null}{review && detail.status === 'taken_down' ? <Button icon={RotateCcw} onClick={() => doRestore(detail)}>恢复上架</Button> : null}</> : null}>
        {detail ? (
          <div className="stack" style={{ gap: 12 }}>
            <div className="row wrap" style={{ gap: 8 }}><Badge tone={WORK_STATUS[detail.status]?.[1] || 'gray'} dot>{WORK_STATUS[detail.status]?.[0] || detail.status}</Badge><Badge tone="blue">{WORK_KIND[detail.kind] || detail.kind}</Badge><span className="small muted">版本：{detail.current_revision_id || '—'} / 发布：{detail.published_revision_id || '—'}</span></div>
            <div className="card" style={{ padding: 12, borderRadius: 12, background: '#f8f9fd' }}><div className="small muted" style={{ marginBottom: 6 }}>作品简介</div><div style={{ fontSize: 13.5, lineHeight: 1.7 }}>{detail.description || '作者没有填写简介。'}</div></div>
            <div className="form-grid">
              <div><div className="small muted">作者</div><div style={{ marginTop: 2 }}>{detail.author_name || userMap[Number(detail.user_id)]?.name || `用户 #${detail.user_id}`}</div></div>
              <div><div className="small muted">所属机构</div><div style={{ marginTop: 2 }}>{orgMap?.[Number(detail.org_id)]?.name || `机构 #${detail.org_id}`}</div></div>
              <div><div className="small muted">项目 ID</div><div className="mono small" style={{ marginTop: 2 }}>{detail.project_id || '—'}</div></div>
              <div><div className="small muted">班级 ID</div><div className="mono small" style={{ marginTop: 2 }}>{detail.class_id ?? '—'}</div></div>
              <div><div className="small muted">创建时间</div><div className="small" style={{ marginTop: 2 }}>{fmtTime(detail.created_at)}</div></div>
              <div><div className="small muted">最近更新</div><div className="small" style={{ marginTop: 2 }}>{fmtTime(detail.updated_at)}</div></div>
              <div><div className="small muted">首次发布</div><div className="small" style={{ marginTop: 2 }}>{fmtTime(detail.published_at)}</div></div>
              <div><div className="small muted">浏览次数</div><div className="small" style={{ marginTop: 2 }}>{fmtNum(detail.views || 0)} 次</div></div>
            </div>
            {detail.status === 'taken_down' ? <div className="notice danger"><ShieldAlert size={15} /><span>该作品已被平台下架，原因：<b>{detail.takedown_reason || '平台审核下架'}</b></span></div> : null}
          </div>
        ) : null}
      </Modal>
      <Modal open={review&&!!takedown} title="下架作品" onClose={() => setTakedown(null)} width={480}
        footer={<><Button variant="outline" onClick={() => setTakedown(null)}>取消</Button><Button variant="danger" icon={EyeOff} loading={busy} onClick={submitTakedown}>确认下架</Button></>}>
        {takedown ? <div className="stack" style={{ gap: 12 }}><div className="notice warning" style={{ marginBottom: 0 }}><AlertTriangle size={15} /><span>即将下架《<b>{takedown.title}</b>》。下架后作品会从机构作品社区隐藏，学员端不可再访问；记录会保留，可随时恢复。</span></div><Field label="下架原因" required><Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="例如：作品包含不适宜公开的内容 / 涉嫌侵权 / 作者申请下架" /></Field></div> : null}
      </Modal>
    </>
  );
}

/* ============================================================
   黑客松审核
============================================================ */
export function SuperHackathon() {
  const toast = useToast();
  const q = useAsync(async () => {
    const [s, u, w, settings] = await Promise.all([api('/admin/hackathon-submissions?page_size=200'), api('/admin/users?page_size=200'), api('/admin/works?page_size=200'), api('/admin/hackathon-settings?page_size=100')]);
    return { subs: s.data || [], users: u.data || [], works: w.data || [], settings: settings.data || [] };
  }, []);
  const { orgs, orgMap } = useOrgs();
  const [status, setStatus] = useState('pending'); const [org, setOrg] = useState(''); const [search, setSearch] = useState('');
  const [review, setReview] = useState(null); const [note, setNote] = useState(''); const [points, setPoints] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState(null);
  const subs = q.data?.subs || [];
  const userMap = useMemo(() => Object.fromEntries((q.data?.users || []).map((u) => [Number(u.id), u])), [q.data]);
  const workMap = useMemo(() => Object.fromEntries((q.data?.works || []).map((w) => [Number(w.id), w])), [q.data]);
  const stats = useMemo(() => subs.reduce((m, s) => { m.total += 1; if (s.status === 'pending') m.pending += 1; if (s.status === 'approved') { m.approved += 1; m.points += Number(s.points_awarded || 0); } if (s.status === 'rejected') m.rejected += 1; return m; }, { total: 0, pending: 0, approved: 0, rejected: 0, points: 0 }), [subs]);
  const rows = useMemo(() => subs.filter((s) => {
    if (status && s.status !== status) return false; if (org && String(s.org_id) !== String(org)) return false;
    if (search.trim()) { const k = search.trim().toLowerCase(); return `${s.title || ''}${userMap[Number(s.user_id)]?.name || ''}`.toLowerCase().includes(k); }
    return true;
  }), [subs, status, org, search, userMap]);
  const openReview = (s, action) => {
    setErr(''); setReview({ sub: s, action }); setNote('');
    const def = q.data?.settings?.find((x) => Number(x.org_id) === Number(s.org_id));
    setPoints(String(def?.reward_points ?? 100));
  };
  const submitReview = async () => {
    setErr(''); setBusy(true);
    try {
      const body = { action: review.action === 'approve' ? 'approve' : 'reject', note: note.trim() };
      if (review.action === 'approve') { const p = Number(points); if (!Number.isFinite(p) || p < 0) { setErr('奖励积分必须是不小于 0 的数字'); setBusy(false); return; } body.points_awarded = Math.round(p); }
      await api(`/admin/hackathon-submissions/${review.sub.id}/review`, { method: 'POST', body });
      toast.success(review.action === 'approve' ? '已通过审核，奖励积分已发放' : '已驳回该提交'); setReview(null); await q.reload(true);
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <>
      <PageHeader title="黑客松审核" icon={Trophy} sub="审核各机构学员提交的黑客松作品：通过后可发放机构奖励积分，驳回需填写原因。" actions={<Button variant="outline" icon={RefreshCw} onClick={() => q.reload().catch(() => {})}>刷新</Button>} />
      <div className="grid g4 mb16">
        <StatCard label="提交总数" value={fmtNum(stats.total)} icon={Trophy} tone="purple" hint="全平台学员提交记录" />
        <StatCard label="待审核" value={fmtNum(stats.pending)} icon={Clock} tone="amber" hint="等待平台管理员处理" />
        <StatCard label="已通过" value={fmtNum(stats.approved)} icon={Award} tone="green" hint={`累计发放 ${fmtNum(stats.points)} 奖励积分`} />
        <StatCard label="已驳回" value={fmtNum(stats.rejected)} icon={XCircle} tone="red" hint="驳回记录保留在库中" />
      </div>
      <div className="card pad-0">
        <div className="filter-bar" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', padding: '14px 16px' }}>
          <SearchBox value={search} onChange={setSearch} placeholder="搜索提交标题、作者…" width={230} />
          <Select value={status} onChange={(e) => setStatus(e.target.value)} placeholder="全部状态" options={Object.entries(SUB_STATUS).map(([value, [label]]) => ({ value, label }))} style={{ width: 'auto', minWidth: 110 }} />
          <Select value={org} onChange={(e) => setOrg(e.target.value)} placeholder="全部机构" options={OrgSelectOptions(orgs)} style={{ width: 'auto', minWidth: 150 }} />
          <div className="spacer" /><span className="small muted">共 {rows.length} 条提交</span>
        </div>
        <LoadingBlock q={q}>
          <div style={{ padding: '0 12px 14px' }}>
            <DataTable rows={rows} emptyText={subs.length === 0 ? '还没有黑客松提交' : '没有符合条件的提交'} emptyDesc={subs.length === 0 ? '机构端学员在黑客松活动页提交作品后，会出现在待审核列表中。' : '调整筛选条件后再试。'} columns={[
              { key: 'title', title: '提交作品', render: (s) => <div><b style={{ fontSize: 13.5 }}>{s.title || workMap[Number(s.work_id)]?.title || '未命名作品'}</b><div className="small muted" style={{ marginTop: 3 }}>{s.work_id ? `作品 #${s.work_id}` : '未关联作品'}</div></div> },
              { key: 'author', title: '提交学员', render: (s) => { const u = userMap[Number(s.user_id)]; return <div><div className="small">{u?.name || `用户 #${s.user_id}`}</div><div className="small muted">{u?.phone || ''}</div></div>; } },
              { key: 'org', title: '所属机构', render: (s) => <span className="small">{orgMap?.[Number(s.org_id)]?.name || `机构 #${s.org_id}`}</span> },
              { key: 'status', title: '审核状态', render: (s) => { const [label, tone] = SUB_STATUS[s.status] || [s.status, 'gray']; return <Badge tone={tone} dot>{label}</Badge>; } },
              { key: 'points', title: '奖励积分', align: 'right', render: (s) => s.status === 'approved' ? <b className="mono" style={{ color: 'var(--orange)' }}>+{fmtNum(s.points_awarded || 0)}</b> : <span className="small muted">—</span> },
              { key: 'created_at', title: '提交时间', render: (s) => <span className="small muted" style={{ whiteSpace: 'nowrap' }}>{fmtTime(s.created_at)}</span> },
              { key: 'review', title: '审核信息', render: (s) => s.status === 'pending' ? <span className="small muted">待审核</span> : <div className="small"><div>{s.reviewed_at ? fmtTime(s.reviewed_at) : '—'}</div>{s.review_note ? <div className="muted" style={{ maxWidth: 150, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={s.review_note}>备注：{s.review_note}</div> : null}</div> },
              { key: '__ops', title: '操作', width: 1, render: (s) => s.status === 'pending' ? <div className="actions"><Button size="sm" variant="ghost" icon={Eye} onClick={() => setDetail(s)}>详情</Button><Button size="sm" icon={CheckCircle2} onClick={() => openReview(s, 'approve')}>通过</Button><Button size="sm" variant="ghost-danger" icon={XCircle} onClick={() => openReview(s, 'reject')}>驳回</Button></div> : <Button size="sm" variant="ghost" icon={Eye} onClick={() => setDetail(s)}>详情</Button> },
            ]} />
          </div>
        </LoadingBlock>
      </div>

      <Modal open={!!detail} title={detail ? `提交详情 · ${detail.title}` : ''} onClose={() => setDetail(null)} width={540}
        footer={detail && detail.status === 'pending' ? <><Button variant="outline" onClick={() => setDetail(null)}>关闭</Button><Button variant="danger" icon={XCircle} onClick={() => { const s = detail; setDetail(null); openReview(s, 'reject'); }}>驳回</Button><Button icon={CheckCircle2} onClick={() => { const s = detail; setDetail(null); openReview(s, 'approve'); }}>通过审核</Button></> : <Button variant="outline" onClick={() => setDetail(null)}>关闭</Button>}>
        {detail ? <div className="stack" style={{ gap: 12 }}>
          <div className="row wrap" style={{ gap: 8 }}><Badge tone={SUB_STATUS[detail.status]?.[1] || 'gray'} dot>{SUB_STATUS[detail.status]?.[0] || detail.status}</Badge>{detail.status === 'approved' ? <Badge tone="amber">奖励 +{fmtNum(detail.points_awarded || 0)} 积分</Badge> : null}</div>
          <div className="form-grid">
            <div><div className="small muted">提交学员</div><div>{userMap[Number(detail.user_id)]?.name || `用户 #${detail.user_id}`}</div></div>
            <div><div className="small muted">所属机构</div><div>{orgMap?.[Number(detail.org_id)]?.name || `机构 #${detail.org_id}`}</div></div>
            <div><div className="small muted">关联作品</div><div>{workMap[Number(detail.work_id)] ? `《${workMap[Number(detail.work_id)].title}》 (#${detail.work_id})` : detail.work_id ? `作品 #${detail.work_id}` : '未关联'}</div></div>
            <div><div className="small muted">提交时间</div><div className="small">{fmtTime(detail.created_at)}</div></div>
            <div><div className="small muted">审核时间</div><div className="small">{detail.reviewed_at ? fmtTime(detail.reviewed_at) : '尚未审核'}</div></div>
            <div><div className="small muted">审核备注</div><div className="small">{detail.review_note || '—'}</div></div>
          </div>
          {workMap[Number(detail.work_id)] ? <div className="card" style={{ padding: 12, borderRadius: 12, background: '#f8f9fd' }}><div className="small muted" style={{ marginBottom: 4 }}>作品简介</div><div style={{ fontSize: 13.5, lineHeight: 1.7 }}>{workMap[Number(detail.work_id)].description || '作者没有填写简介。'}</div></div> : null}
          <div className="notice info" style={{ marginBottom: 0 }}><Info size={15} /><span>通过审核时，系统会按该机构黑客松设置中的奖励积分（可人工调整）为提交学员发放积分，并写入积分台账与站内信。</span></div>
        </div> : null}
      </Modal>

      <Modal open={!!review} title={review?.action === 'approve' ? '通过黑客松提交' : '驳回黑客松提交'} onClose={() => setReview(null)} width={480}
        footer={<><Button variant="outline" onClick={() => setReview(null)}>取消</Button><Button variant={review?.action === 'approve' ? 'primary' : 'danger'} icon={review?.action === 'approve' ? CheckCircle2 : XCircle} loading={busy} onClick={submitReview}>{review?.action === 'approve' ? '确认通过并发放积分' : '确认驳回'}</Button></>}>
        {review ? <div className="stack" style={{ gap: 12 }}>
          {err ? <div className="login-err">{err}</div> : null}
          <div className="small">即将{review.action === 'approve' ? '通过' : '驳回'}学员 <b>{userMap[Number(review.sub.user_id)]?.name || `#${review.sub.user_id}`}</b> 的提交《<b>{review.sub.title}</b>》。{review.action === 'approve' ? '通过后该状态不可再修改，并立即发放奖励积分。' : '驳回后学员可以在机构端修改后重新参与。'}</div>
          {review.action === 'approve' ? <Field label="发放奖励积分" hint="默认为该机构黑客松设置中的奖励积分，可按作品质量调整"><Input type="number" min={0} value={points} onChange={(e) => setPoints(e.target.value)} /></Field> : null}
          <Field label={review.action === 'approve' ? '审核备注（选填）' : '驳回原因（建议填写）'}><Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder={review.action === 'approve' ? '例如：创意出色，界面完整' : '例如：作品尚未完成，请完善后重新提交'} /></Field>
        </div> : null}
      </Modal>
    </>
  );
}

/* ============================================================
   站内信广播
============================================================ */
export function SuperInbox() {
  const toast = useToast();
  const q = useAsync(async () => { const [m, u] = await Promise.all([api('/admin/inbox-messages?page_size=200'), api('/admin/users?page_size=200')]); return { messages: m.data || [], users: u.data || [] }; }, []);
  const { orgs, orgMap } = useOrgs();
  const [tab, setTab] = useState('compose');
  const [title, setTitle] = useState(''); const [body, setBody] = useState(''); const [kind, setKind] = useState('system'); const [targets, setTargets] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState(''); const [orgFilter, setOrgFilter] = useState('');
  const messages = q.data?.messages || [];
  const userMap = useMemo(() => Object.fromEntries((q.data?.users || []).map((u) => [Number(u.id), u])), [q.data]);
  const toggleOrg = (id) => setTargets((t) => t === String(id) ? '' : String(id));
  const send = async () => {
    setErr('');
    if (!title.trim()) { setErr('请填写站内信标题'); return; }
    if (!body.trim()) { setErr('请填写站内信正文'); return; }
    setBusy(true);
    try {
      const res = await api('/admin/inbox/broadcast', { method: 'POST', body: { org_ids: targets ? [Number(targets)] : [], title: title.trim(), body: body.trim(), kind } });
      toast.success(targets ? `站内信已发送给「${orgMap?.[Number(targets)]?.name || '所选机构'}」的管理员（共 ${res.inserted} 人）` : `站内信已广播给全部机构的 ${res.inserted} 位管理员`);
      setTitle(''); setBody(''); setKind('system'); setTargets(''); await q.reload(true); setTab('history');
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const rows = useMemo(() => messages.filter((m) => {
    if (orgFilter && String(m.org_id) !== String(orgFilter)) return false;
    if (search.trim()) { const k = search.trim().toLowerCase(); return `${m.title || ''}${m.body || ''}`.toLowerCase().includes(k); }
    return true;
  }), [messages, orgFilter, search]);
  return (
    <>
      <PageHeader title="站内信" icon={Inbox} sub="向机构管理员发布平台通知 / 广播，并查看全平台的站内信投递记录。" actions={<Button variant="outline" icon={RefreshCw} onClick={() => q.reload().catch(() => {})}>刷新</Button>} />
      <div className="card pad-0">
        <div style={{ padding: '8px 14px 0' }}><Tabs value={tab} onChange={setTab} tabs={[{ key: 'compose', label: '发布站内信', icon: Send }, { key: 'history', label: '投递记录', icon: ScrollText, count: messages.length }]} /></div>
        {tab === 'compose' ? (
          <div style={{ padding: '14px 18px 18px' }}>
            <div className="notice info" style={{ marginBottom: 14 }}><Info size={15} /><span>平台广播只发送给机构管理员账号（org_admin），会出现在机构端的「阿飞提醒 / 站内信」列表中；本地版本不会发送真实短信或微信消息。</span></div>
            {err ? <div className="login-err">{err}</div> : null}
            <div className="form-grid">
              <Field label="站内信标题" required className="span2"><Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} placeholder="例如：12 月版本更新说明 / 寒假黑客松活动通知" showCount /></Field>
              <Field label="消息类型"><Select value={kind} onChange={(e) => setKind(e.target.value)} options={Object.entries(INBOX_KIND).map(([value, [label]]) => ({ value, label }))} /></Field>
              <Field label="发送范围" hint="不选则广播给全部正常状态的机构管理员；也可以只发给某一个机构"><div className="row wrap" style={{ gap: 6 }}>
                <button type="button" className={`chip ${targets === '' ? 'active' : ''}`} onClick={() => setTargets('')}><Radio size={12} style={{ verticalAlign: -2 }} /> 全部机构</button>
                {orgs.map((o) => <button type="button" key={o.id} className={`chip ${targets === String(o.id) ? 'active' : ''}`} onClick={() => toggleOrg(o.id)}>{o.name}</button>)}
              </div></Field>
              <Field label="站内信正文" required className="span2"><Textarea rows={5} value={body} onChange={(e) => setBody(e.target.value)} placeholder="请输入要通知给机构管理员的内容…" showCount maxLength={500} /></Field>
            </div>
            <div className="row wrap" style={{ gap: 10, marginTop: 14 }}>
              <Button icon={Send} loading={busy} onClick={send}>发送站内信</Button>
              <span className="small muted">{targets ? `发送对象：${orgMap?.[Number(targets)]?.name || '所选机构'} 的管理员` : `发送对象：全部正常机构的 ${orgs.filter((o) => o.status === 'active').length} 个机构的每位管理员`}</span>
            </div>
          </div>
        ) : (
          <div>
            <div className="filter-bar" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, padding: '12px 16px' }}>
              <SearchBox value={search} onChange={setSearch} placeholder="搜索标题或正文…" width={240} />
              <Select value={orgFilter} onChange={(e) => setOrgFilter(e.target.value)} placeholder="全部机构" options={OrgSelectOptions(orgs)} style={{ width: 'auto', minWidth: 160 }} />
              <div className="spacer" /><span className="small muted">最近 {rows.length} / {messages.length} 条用户收件记录</span>
            </div>
            <LoadingBlock q={q}>
              <div style={{ padding: '0 12px 14px' }}>
                <DataTable rows={rows} emptyText={messages.length === 0 ? '还没有发送过站内信' : '没有符合条件的站内信'} emptyDesc={messages.length === 0 ? '切换到“发布站内信”撰写第一条平台广播。' : '调整筛选条件后再试。'} columns={[
                  { key: 'title', title: '标题 / 正文', render: (m) => <div><div className="row" style={{ gap: 6 }}><b style={{ fontSize: 13.5 }}>{m.title}</b><Badge tone={INBOX_KIND[m.kind]?.[1] || 'gray'}>{INBOX_KIND[m.kind]?.[0] || m.kind || '通知'}</Badge></div><div className="small muted" style={{ marginTop: 4, maxWidth: 380, lineHeight: 1.55 }}>{m.body}</div></div> },
                  { key: 'recipient', title: '收件管理员', render: (m) => { const u = userMap[Number(m.user_id)]; return <div><div className="small">{u?.name || `用户 #${m.user_id}`}</div><div className="small muted">{u?.phone || ''}</div></div>; } },
                  { key: 'org', title: '所属机构', render: (m) => <span className="small">{orgMap?.[Number(m.org_id)]?.name || `机构 #${m.org_id}`}</span> },
                  { key: 'read_at', title: '阅读状态', render: (m) => m.read_at ? <Badge tone="green" dot>已读</Badge> : <Badge tone="gray" dot>未读</Badge> },
                  { key: 'created_at', title: '发送时间', render: (m) => <span className="small muted" style={{ whiteSpace: 'nowrap' }}>{fmtTime(m.created_at)}</span> },
                ]} />
              </div>
            </LoadingBlock>
          </div>
        )}
      </div>
    </>
  );
}

/* ============================================================
   登录日志
============================================================ */
export function SuperLoginLogs() {
  const q = useAsync(() => api('/admin/login-logs?page_size=200'), []);
  const { orgMap } = useOrgs();
  const [result, setResult] = useState(''); const [search, setSearch] = useState('');
  const logs = q.data || [];
  const stats = useMemo(() => logs.reduce((m, l) => { if (l.result === 'success' || l.result === 'ok') m.success += 1; else m.fail += 1; m.total += 1; return m; }, { total: 0, success: 0, fail: 0 }), [logs]);
  const rows = useMemo(() => logs.filter((l) => {
    if (result === 'success' && !(l.result === 'success' || l.result === 'ok')) return false;
    if (result === 'fail' && (l.result === 'success' || l.result === 'ok')) return false;
    if (search.trim()) { const k = search.trim().toLowerCase(); return `${l.phone || ''}${l.ip || ''}${l.ua || ''}${l.reason || ''}`.toLowerCase().includes(k); }
    return true;
  }), [logs, result, search]);
  const roleName = (r) => ({ platform_admin: '平台管理员', org_admin: '机构管理员', teacher: '教师', student: '学员', super_admin: '平台管理员' }[r] || roleLabel(r) || r || '—');
  return (
    <>
      <PageHeader title="登录日志" icon={ScrollText} sub="记录每一次平台管理端、机构端与学员端的登录尝试，便于排查异常登录与账号安全事件。" actions={<Button variant="outline" icon={RefreshCw} onClick={() => q.reload().catch(() => {})}>刷新</Button>} />
      <div className="grid g3 mb16">
        <StatCard label="日志总数" value={fmtNum(stats.total)} icon={ScrollText} tone="purple" hint="最近 200 条登录尝试" />
        <StatCard label="登录成功" value={fmtNum(stats.success)} icon={CheckCircle2} tone="green" hint="账号与密码校验通过" />
        <StatCard label="登录失败" value={fmtNum(stats.fail)} icon={ShieldX} tone="red" hint="密码错误、账号被禁用或不存在" />
      </div>
      <div className="card pad-0">
        <div className="filter-bar" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', padding: '14px 16px' }}>
          <SearchBox value={search} onChange={setSearch} placeholder="搜索手机号、IP、UA、原因…" width={260} />
          <Select value={result} onChange={(e) => setResult(e.target.value)} placeholder="全部结果" options={[{ value: 'success', label: '登录成功' }, { value: 'fail', label: '登录失败' }]} style={{ width: 'auto', minWidth: 120 }} />
          <div className="spacer" /><span className="small muted">共 {rows.length} 条记录</span>
        </div>
        <LoadingBlock q={q}>
          <div style={{ padding: '0 12px 14px' }}>
            <DataTable rows={rows} emptyText="还没有登录日志" emptyDesc="用户登录平台后，这里会自动记录登录结果、时间与设备信息。" columns={[
              { key: 'created_at', title: '时间', render: (l) => <span className="small muted" style={{ whiteSpace: 'nowrap' }}>{fmtTime(l.created_at)}</span> },
              { key: 'phone', title: '手机号', render: (l) => <div><span className="mono small" style={{ fontWeight: 600 }}>{l.phone || '—'}</span>{l.user_id ? <div className="small muted">用户 #{l.user_id}</div> : null}</div> },
              { key: 'role', title: '登录身份', render: (l) => <div><Badge tone={l.role === 'platform_admin' || l.role === 'super_admin' ? 'purple' : l.role === 'org_admin' ? 'blue' : l.role === 'teacher' ? 'green' : 'gray'}>{roleName(l.role)}</Badge>{l.org_id ? <div className="small muted" style={{ marginTop: 3 }}>{orgMap?.[Number(l.org_id)]?.name || `机构 #${l.org_id}`}</div> : null}</div> },
              { key: 'result', title: '结果', render: (l) => { const ok = l.result === 'success' || l.result === 'ok'; return <Badge tone={ok ? 'green' : 'red'} dot>{ok ? '成功' : '失败'}</Badge>; } },
              { key: 'reason', title: '失败原因 / 说明', render: (l) => <span className="small muted">{l.reason || '—'}</span> },
              { key: 'ip', title: 'IP 地址', render: (l) => <span className="mono small">{l.ip || '—'}</span> },
              { key: 'ua', title: '终端 / UA', render: (l) => <span className="small muted" style={{ display: 'inline-block', maxWidth: 210, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', verticalAlign: 'bottom' }} title={l.ua || ''}>{l.ua || '—'}</span> },
            ]} />
          </div>
        </LoadingBlock>
      </div>
      <div className="notice info mt16"><Info size={15} /><span>若短时间内出现同一账号或同一 IP 的大量失败记录，建议在「粉丝风控」中禁用可疑账号（禁用后该账号已签发的登录会话会立即失效）。</span></div>
    </>
  );
}

/* ============================================================
   微信访客
============================================================ */
export function SuperMp() {
  const q = useAsync(() => api('/admin/mp-visitors?page_size=200'), []);
  const [search, setSearch] = useState(''); const [city, setCity] = useState('');
  const list = q.data || [];
  const cities = useMemo(() => Array.from(new Set(list.map((v) => v.city).filter(Boolean))), [list]);
  const stats = useMemo(() => ({ total: list.length, cities: cities.length, today: list.filter((v) => String(v.visited_at || v.created_at || '').slice(0, 10) === new Date().toISOString().slice(0, 10)).length }), [list, cities]);
  const rows = useMemo(() => list.filter((v) => {
    if (city && v.city !== city) return false;
    if (search.trim()) { const k = search.trim().toLowerCase(); return `${v.nickname || ''}${v.openid || ''}${v.city || ''}`.toLowerCase().includes(k); }
    return true;
  }), [list, city, search]);
  return (
    <>
      <PageHeader title="历史访客登记（未核验）" icon={QrCode} sub="仅查看既有历史或演示登记；当前微信通道未连接，无法核验真实微信访客，记录不代表任何真实授权、绑定或送达。" actions={<Button variant="outline" icon={RefreshCw} onClick={() => q.reload().catch(() => {})}>刷新</Button>} />
      <div className="grid g3 mb16">
        <StatCard label="访客记录总数" value={fmtNum(stats.total)} icon={Users} tone="green" hint="记录去重后的访问条目" />
        <StatCard label="覆盖城市" value={fmtNum(stats.cities)} icon={MapPin} tone="blue" hint="历史或演示登记的城市字段（未核验）" />
        <StatCard label="今日访问" value={fmtNum(stats.today)} icon={Smartphone} tone="purple" hint="最近一次访问发生在今天的访客" />
      </div>
      <div className="card pad-0">
        <div className="filter-bar" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', padding: '14px 16px' }}>
          <SearchBox value={search} onChange={setSearch} placeholder="搜索昵称、OpenID、城市…" width={250} />
          <Select value={city} onChange={(e) => setCity(e.target.value)} placeholder="全部城市" options={cities.map((c) => ({ value: c, label: c }))} style={{ width: 'auto', minWidth: 120 }} />
          <div className="spacer" /><span className="small muted">共 {rows.length} 位访客</span>
        </div>
        <LoadingBlock q={q}>
          <div style={{ padding: '0 12px 14px' }}>
            <DataTable rows={rows} emptyText={list.length === 0 ? '还没有微信访客记录' : '没有符合条件的访客'} emptyDesc={list.length === 0 ? '暂无历史或演示登记，不产生真实微信访客。' : '调整筛选条件后再试。'} columns={[
              { key: 'nickname', title: '微信访客', render: (v) => <div className="row" style={{ gap: 9 }}><div style={{ width: 34, height: 34, borderRadius: 10, background: 'linear-gradient(135deg,#22c55e,#16a36a)', color: '#fff', display: 'grid', placeItems: 'center', flex: '0 0 auto' }}><Users size={16} /></div><div><div style={{ fontWeight: 600, fontSize: 13.5 }}>{v.nickname || '微信用户'}</div><div className="mono small muted">{(v.openid || '').slice(0, 18)}{(v.openid || '').length > 18 ? '…' : ''}</div></div></div> },
              { key: 'city', title: '城市', render: (v) => v.city ? <span className="row" style={{ gap: 4 }}><MapPin size={13} className="muted" />{v.city}</span> : <span className="small muted">未知</span> },
              { key: 'visited_at', title: '最近访问时间', render: (v) => <span className="small">{fmtTime(v.visited_at || v.created_at)}</span> },
              { key: 'created_at', title: '首次记录时间', render: (v) => <span className="small muted">{fmtTime(v.created_at)}</span> },
            ]} />
          </div>
        </LoadingBlock>
      </div>
      <div className="notice info mt16"><Info size={15} /><span>历史记录不代表已验证的微信访客或家长授权；系统当前不连接微信、不获取微信用户信息，也不会产生真实小程序码或发送消息。</span></div>
    </>
  );
}

/* ============================================================
   风控禁用（账号封禁 / 解封）
============================================================ */
export function SuperRisk() {
  const toast = useToast(); const confirm = useConfirm();
  const q = useAsync(async () => { const r = await api('/admin/users?page_size=200'); return r.data || []; }, []);
  const { orgMap } = useOrgs();
  const [search, setSearch] = useState(''); const [scope, setScope] = useState('disabled'); const [busyId, setBusyId] = useState(null);
  const users = q.data || [];
  const labels = { platform_admin: '平台管理员', org_admin: '机构管理员', teacher: '教师', student: '学员' };
  const rows = useMemo(() => users.filter((u) => {
    if (scope === 'disabled' && u.status !== 'disabled') return false;
    if (scope === 'all' ? false : scope === 'teachers' && u.role !== 'teacher') return false;
    if (scope === 'students' && u.role !== 'student') return false;
    if (search.trim()) { const k = search.trim().toLowerCase(); return `${u.name || ''}${u.phone || ''}${orgMap?.[Number(u.org_id)]?.name || ''}`.toLowerCase().includes(k); }
    return true;
  }), [users, scope, search, orgMap]);
  const toggle = async (u) => {
    const disabling = u.status !== 'disabled';
    if (disabling) {
      const ok = await confirm({ title: '禁用账号', danger: true, okText: '确认禁用', message: `确定禁用账号「${u.name}」（${u.phone || '无手机号'}）吗？禁用后该账号立即无法登录，已登录的会话也会失效，其名下的作品与数据会保留。` }); if (!ok) return;
    }
    setBusyId(u.id);
    try { await api(`/admin/users/${u.id}`, { method: 'PUT', body: { status: disabling ? 'disabled' : 'active' } }); toast.success(disabling ? `已禁用「${u.name}」` : `已恢复「${u.name}」为正常状态`); await q.reload(true); } catch (e) { toast.error(e); } finally { setBusyId(null); }
  };
  const disabledCnt = users.filter((u) => u.status === 'disabled').length;
  return (
    <>
      <PageHeader title="风控禁用" icon={ShieldAlert} sub="风控处置：查看并恢复被禁用的风险账号。禁用账号会立即使其登录会话失效，同时保留全部数据以便审计与恢复。" actions={<Button variant="outline" icon={RefreshCw} onClick={() => q.reload().catch(() => {})}>刷新</Button>} />
      <div className="grid g3 mb16">
        <StatCard label="当前禁用账号" value={fmtNum(disabledCnt)} icon={CircleSlash2} tone="red" hint="处于禁用状态、无法登录的账号" />
        <StatCard label="正常账号" value={fmtNum(users.filter((u) => u.status === 'active').length)} icon={ShieldCheck} tone="green" hint="状态正常，可正常登录" />
        <StatCard label="账号总数" value={fmtNum(users.length)} icon={Users} tone="purple" hint="含平台管理员 / 机构管理员 / 教师 / 学员" />
      </div>
      <div className="card pad-0">
        <div style={{ padding: '8px 14px 0' }}><Tabs value={scope} onChange={setScope} tabs={[{ key: 'disabled', label: '已禁用账号', count: disabledCnt }, { key: 'all', label: '全部账号', count: users.length }, { key: 'teachers', label: '教师账号' }, { key: 'students', label: '学员账号' }]} /></div>
        <div className="filter-bar" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', padding: '10px 16px' }}>
          <SearchBox value={search} onChange={setSearch} placeholder="搜索姓名、手机号、机构…" width={240} />
          <div className="spacer" /><span className="small muted">共 {rows.length} 个账号</span>
        </div>
        <LoadingBlock q={q}>
          <div style={{ padding: '0 12px 14px' }}>
            <DataTable rows={rows} emptyText={scope === 'disabled' ? '目前没有已禁用的账号' : '没有符合条件的账号'} emptyDesc={scope === 'disabled' ? '当前所有账号状态均正常。如发现风险账号，可在“全部账号”中将其禁用。' : '调整筛选条件后再试。'} columns={[
              { key: 'name', title: '账号', render: (u) => <div className="row" style={{ gap: 9 }}><div style={{ width: 34, height: 34, borderRadius: 10, background: u.status === 'disabled' ? '#fde8e8' : 'var(--primary-soft)', color: u.status === 'disabled' ? 'var(--red)' : 'var(--primary)', display: 'grid', placeItems: 'center', fontWeight: 700, flex: '0 0 auto' }}>{(u.name || '?').slice(0, 1)}</div><div><div style={{ fontWeight: 600, fontSize: 13.5 }}>{u.name || '未填写姓名'}</div><div className="mono small muted">{u.phone || '未绑定手机号'}</div></div></div> },
              { key: 'role', title: '身份', render: (u) => <Badge tone={u.role === 'platform_admin' ? 'purple' : u.role === 'org_admin' ? 'blue' : u.role === 'teacher' ? 'green' : 'gray'}>{labels[u.role] || u.role}</Badge> },
              { key: 'org', title: '所属机构', render: (u) => <span className="small">{u.org_id ? (orgMap?.[Number(u.org_id)]?.name || `机构 #${u.org_id}`) : '平台级账号'}</span> },
              { key: 'status', title: '账号状态', render: (u) => u.status === 'disabled' ? <Badge tone="red" dot>已禁用</Badge> : <Badge tone="green" dot>正常</Badge> },
              { key: 'updated_at', title: '最近更新', render: (u) => <span className="small muted" style={{ whiteSpace: 'nowrap' }}>{fmtTime(u.updated_at || u.created_at)}</span> },
              { key: '__ops', title: '操作', width: 1, render: (u) => u.role === 'platform_admin' && u.status !== 'disabled' ? <span className="small muted">平台管理员请在「平台管理员」页管理</span> : u.status === 'disabled' ? <Button size="sm" icon={RotateCcw} loading={busyId === u.id} onClick={() => toggle(u)}>恢复账号</Button> : <Button size="sm" variant="ghost-danger" icon={CircleSlash2} loading={busyId === u.id} onClick={() => toggle(u)}>禁用</Button> },
            ]} />
          </div>
        </LoadingBlock>
      </div>
      <div className="notice warning mt16"><AlertTriangle size={15} /><span>风控提示：禁用账号属于平台级最高处置手段，会同时作废其全部登录令牌；请确认处置依据充分。对于机构内的一般违规，建议优先由机构管理员在「账号管理」中处理。</span></div>
    </>
  );
}

/* ============================================================
   访问限流（课程访问频率控制）
============================================================ */
export function SuperRateLimits() {
  const toast=useToast(),confirm=useConfirm(),{orgs,orgMap}=useOrgs();
  const q=useAsync(async()=>{
    const [r,p]=await Promise.all([api('/admin/rate-limits?page_size=100'),api('/admin/rate-limits/policy')]);
    return {rules:Array.isArray(r.data)?r.data:[],policy:verifiedRatePolicy(p.data)};
  },[]);
  const [selectedOrg,setSelectedOrg]=useState(''),[editing,setEditing]=useState(null),[f,setF]=useState({org_id:'',scope:'course_access',max_per_minute:'',enabled:true});
  const [err,setErr]=useState(''),[busy,setBusy]=useState(false),[toggling,setToggling]=useState(null);
  useEffect(()=>{if(!selectedOrg&&orgs.length)setSelectedOrg(String(orgs[0].id));},[orgs,selectedOrg]);
  const effective=useAsync(()=>selectedOrg?api('/admin/rate-limits/effective?org_id='+encodeURIComponent(selectedOrg)):Promise.resolve({data:null}),[selectedOrg]);
  const current=verifiedEffectiveRate(effective.data,selectedOrg);
  const rules=q.data?.rules||[],policy=q.data?.policy||null,def=policy?.defaults?.course_access;
  const enabled=rules.filter(r=>r.rule_valid===true&&enabledRule(r)&&r.scope_canonical);
  const stats={total:rules.length,enabled:enabled.length,orgs:new Set(enabled.map(r=>r.org_id)).size,legacy:rules.filter(r=>r.legacy===true||r.rule_valid!==true).length};
  const reload=async()=>{await Promise.allSettled([q.reload(true),effective.reload(true)]);};
  const open=rule=>{
    setErr('');
    if(rule){setEditing(rule);setF({org_id:String(rule.org_id??''),scope:rule.scope_canonical||'',max_per_minute:String(rule.max_per_minute??''),enabled:enabledRule(rule)});}
    else{setEditing({});setF({org_id:selectedOrg||String(orgs[0]?.id||''),scope:'course_access',max_per_minute:def===undefined?'':String(def),enabled:true});}
  };
  const save=async()=>{
    if(busy||!editing)return;setErr('');
    let body;try{body=rateRulePatch(f,editing.id?editing:null);}catch(e){setErr(e.message);return;}
    if(!orgs.some(o=>String(o.id)===f.org_id)&&!editing.id){setErr('请选择实际存在的机构。');return;}
    setBusy(true);
    try{
      if(editing.id)await api('/admin/rate-limits/'+editing.id,{method:'PUT',body});else await api('/admin/rate-limits',{method:'POST',body});
      toast.success(editing.id?'限流规则已保存':'限流规则已新增');setEditing(null);await reload();
    }catch(e){setErr(e.message);}finally{setBusy(false);}
  };
  const toggle=async r=>{
    if(toggling!==null||r.rule_valid!==true||!r.scope_canonical)return;
    const was=enabledRule(r);setToggling(r.id);
    try{
      const ok=await confirm({title:was?'停用限流规则':'启用限流规则',okText:was?'确认停用':'确认启用',message:was?'停用该独立规则并不取消限流，会继承其余有效启用规则中的最小值；没有其它有效规则时继承平台默认。':'启用后由服务器实时核验，同范围有效规则取最小上限。确定启用吗？'});
      if(!ok)return;
      await api('/admin/rate-limits/'+r.id,{method:'PUT',body:{enabled:was?0:1}});toast.success(was?'已停用独立规则，仍按其它适用规则限流。':'已启用该限流规则');await reload();
    }catch(e){toast.error(e);}finally{setToggling(null);}
  };
  const remove=async r=>{
    if(toggling!==null)return;setToggling(r.id);
    try{
      const ok=await confirm({title:'删除限流规则',danger:true,okText:'确认删除',message:'确定删除该规则吗？删除只移除这条规则，不取消限流；其余有效启用规则取最小值，无其它有效规则时继承平台默认。'});
      if(!ok)return;
      await api('/admin/rate-limits/'+r.id,{method:'DELETE'});toast.success('独立规则已删除，请查看实际生效上限。');await reload();
    }catch(e){toast.error(e);}finally{setToggling(null);}
  };
  return <>
    <PageHeader title="访问限流" icon={Gauge} sub="配置机构每分钟实际课程访问、AI 请求和作品发布的频率上限。超出有效上限时服务端返回 429 及等待时间，该请求不会继续执行业务。"
      actions={<Button variant="outline" icon={RefreshCw} onClick={reload}>刷新实际策略</Button>}/>
    <div className="grid g4 mb16">
      <StatCard label="已列出规则" value={fmtNum(stats.total)} icon={TimerReset} tone="purple" hint={`合规启用 ${stats.enabled} 条`}/>
      <StatCard label="有合规启用规则的机构" value={fmtNum(stats.orgs)} icon={Building2} tone="blue" hint="仅统计当前已加载规则"/>
      <StatCard label="平台默认阈值" value={def===undefined?'—':`${fmtNum(def)} 次/分`} icon={Gauge} tone="amber" hint={policy?(policy.default_valid?'没有有效启用的机构规则时继承':'原默认配置异常，当前采用安全默认'):'默认策略未核对'}/>
      <StatCard label="旧记录 / 待核对" value={fmtNum(stats.legacy)} icon={Lock} tone="red" hint="历史范围映射、重复和异常需人工核对"/>
    </div>
    <div className="notice info mb16"><Info size={15}/><span>{RATE_PRECEDENCE} 规则范围仅限课程访问、AI 请求与作品发布；本机离线演示和既有作品读取不在新付费操作限额内。</span></div>
    <div className="card mb16" data-testid="rate-limits-effective">
      <div className="row between wrap"><h3>机构当前实际限流</h3><Select aria-label="核对机构实际限流" value={selectedOrg} onChange={e=>setSelectedOrg(e.target.value)} options={OrgSelectOptions(orgs)} placeholder="选择机构" style={{width:'auto',minWidth:180}}/></div>
      {effective.loading?<Loading text="正在核对实际生效规则…"/>:effective.error?<div className="notice warn mt12"><AlertTriangle size={15}/><span>{effective.error.message}</span></div>:current?<div className="grid g3 mt12">
        {current.scopes.map(row=><div key={row.scope} style={{padding:13,border:'1px solid var(--line)',borderRadius:12}}>
          <b>{rateScopeLabel(row.scope)}</b><div style={{fontSize:20,fontWeight:800,margin:'6px 0'}}>{row.max_per_minute} 次/分钟</div>
          <Badge tone={row.source==='override'?'blue':'gray'}>{row.source==='override'?'机构有效启用规则':'继承平台默认'}</Badge>
          {row.legacy_conflicts?<div className="small" style={{marginTop:6}}>多个有效规则（按服务端最小上限）</div>:null}
          {row.invalid_rule_ids.length?<div className="small muted">另有 {row.invalid_rule_ids.length} 条异常记录待修复</div>:null}
        </div>)}
      </div>:<div className="small muted mt12">实际策略尚未核对，不据列表自行推算。</div>}
    </div>
    <div className="card pad-0">
      <div className="row between" style={{padding:'14px 16px 6px',flexWrap:'wrap',gap:8}}>
        <div><h3 style={{fontSize:15}}>机构限流规则</h3><div className="small muted" style={{marginTop:3}}>旧范围仅按服务器规范解释；未知范围不生效，可人工修复或删除。</div></div>
        <Button icon={Plus} disabled={!policy} onClick={()=>open(null)}>新增规则</Button>
      </div>
      <LoadingBlock q={q}><div style={{padding:'8px 12px 14px'}}>
        <DataTable rows={rules} emptyText="还没有配置限流规则" emptyDesc="没有有效启用的独立规则时适用平台默认。" columns={[
          {key:'org',title:'机构',render:r=><div><b>{orgMap?.[Number(r.org_id)]?.name||'机构 #'+r.org_id}</b><div className="small muted">机构 ID #{r.org_id}</div></div>},
          {key:'scope',title:'限流范围',render:r=><div><Badge tone={r.scope_canonical?'purple':'gray'}>{rateScopeLabel(r.scope_canonical)}</Badge>{r.scope_canonical?<div className="small mono muted">{r.scope_canonical}</div>:null}{r.legacy?<div className="small muted">旧范围「{String(r.scope??'未设置')}」</div>:null}</div>},
          {key:'max',title:'每分钟上限',align:'right',render:r=>r.rule_valid===true?<b className="mono">{r.max_per_minute} 次 / 分钟</b>:<span className="small muted">待核对：{String(r.max_per_minute??'未设置')}</span>},
          {key:'enabled',title:'独立规则状态',render:r=><div className="stack" style={{gap:5}}><span><button type="button" role="switch" aria-checked={enabledRule(r)} aria-label="启用独立规则" className={`switch ${enabledRule(r)?'on':''}`} disabled={toggling!==null||r.rule_valid!==true||!r.scope_canonical} onClick={()=>toggle(r)}/></span><span className="small muted">{r.rule_valid!==true?'不生效 / 待修复':enabledRule(r)?'已启用':'已停用 · 继承其它适用规则'}</span></div>},
          {key:'updated_at',title:'最近更新',render:r=><span className="small muted">{fmtTime(r.updated_at||r.created_at)}</span>},
          {key:'ops',title:'操作',width:1,render:r=><div className="actions"><Button size="sm" variant="ghost" icon={Pencil} disabled={toggling!==null} onClick={()=>open(r)}>编辑</Button><Button size="sm" variant="ghost-danger" icon={Trash2} disabled={toggling!==null} onClick={()=>remove(r)}>删除</Button></div>},
        ]}/>
      </div></LoadingBlock>
    </div>
    <div className="notice info mt16"><Info size={15}/><span>平台默认值可在「计费与模型 → 平台运营设置」调整。这里仅展示真实保存的规则及服务端计算的有效上限，不据阈值推算异常请求。</span></div>
    <Modal open={!!editing} title={editing?.id?'编辑限流规则':'新增限流规则'} onClose={()=>{if(!busy)setEditing(null);}} width={500}
      footer={<><Button variant="outline" disabled={busy} onClick={()=>setEditing(null)}>取消</Button><Button icon={Save} loading={busy} onClick={save}>{editing?.id?'保存修改':'新增规则'}</Button></>}>
      <div className="stack" style={{gap:12}}>
        {err?<div className="login-err" role="alert">{err}</div>:null}
        <Field label="所属机构" required><Select aria-label="所属机构" value={f.org_id} onChange={e=>setF(x=>({...x,org_id:e.target.value}))} options={OrgSelectOptions(orgs)} placeholder="请选择机构" disabled={Boolean(editing?.id)}/></Field>
        {editing?.legacy?<div className="notice info"><Info size={15}/><span>历史范围「{String(editing.scope??'未设置')}」：{editing.scope_canonical?rateScopeLabel(editing.scope_canonical)+'（服务器映射）':'未知范围，需明确选择有效范围或删除。'}</span></div>:null}
        <Field label="限流范围" required><Select aria-label="限流范围" value={f.scope} options={RATE_SCOPES} placeholder="请选择明确的范围" onChange={e=>setF(x=>({...x,scope:e.target.value}))}/></Field>
        <Field label="每分钟上限（次）" required hint="1–10000 整数；不会取整或将 0 解释为无限"><Input aria-label="每分钟上限" inputMode="numeric" value={f.max_per_minute} onChange={e=>setF(x=>({...x,max_per_minute:e.target.value}))}/></Field>
        <label className="row" style={{gap:8}}><Switch checked={f.enabled} onChange={v=>setF(x=>({...x,enabled:v}))}/><span>启用此独立规则（停用仍继承其它适用规则）</span></label>
      </div>
    </Modal>
  </>;
}
