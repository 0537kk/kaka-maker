// 机构端 · 作品社区 & 作品数据
import React, { useMemo, useState } from 'react';
import {
  FolderKanban, Sparkles, Heart, Eye, Users, GraduationCap, CalendarDays, Search, RefreshCw, BarChart3, TrendingUp,
  FileText, Code2, Image as ImageIcon, Video, Music, Gamepad2, Globe, Cpu, Award, ExternalLink, AlertTriangle,
  ListChecks, Layers, ChevronRight, X, Clock, BookOpen, Rocket, Crown,
} from 'lucide-react';
import { can } from '../permissions.js';
import { api, useAuth, fmtTime, fmtDate, fmtNum, parseJsonField, STATUS_LABEL } from '../api.js';
import { PageHeader, StatCard, Badge, Button, Modal, SearchBox, Select, EmptyState, Loading, Avatar, StatusBadge, useToast } from '../components.jsx';
import { useAsync } from './OrgPages.jsx';

const KIND_META = {
  web: { label: '创意网页', icon: Globe, tone: 'blue', c1: '#2f7cf6', c2: '#7db4ff' },
  game: { label: '小游戏', icon: Gamepad2, tone: 'purple', c1: '#6c5ce7', c2: '#a29bfe' },
  python: { label: 'Python', icon: Code2, tone: 'green', c1: '#16a36a', c2: '#67d5a8' },
  cpp: { label: 'C++', icon: Code2, tone: 'amber', c1: '#d97706', c2: '#fbbf24' },
  arduino: { label: 'Arduino', icon: Cpu, tone: 'pink', c1: '#e8508f', c2: '#ff9bc2' },
  microbit: { label: 'micro:bit', icon: Cpu, tone: 'orange', c1: '#ff8a4c', c2: '#ffc074' },
  image: { label: 'AI 绘画', icon: ImageIcon, tone: 'pink', c1: '#db2777', c2: '#f9a8d4' },
  video: { label: 'AI 视频', icon: Video, tone: 'blue', c1: '#0ea5b7', c2: '#7dd3fc' },
  audio: { label: 'AI 音乐', icon: Music, tone: 'purple', c1: '#7c3aed', c2: '#c4b5fd' },
  doc: { label: '文档', icon: FileText, tone: 'gray', c1: '#64748b', c2: '#94a3b8' },
};
const kindMeta = (k) => KIND_META[k] || { label: k || '其他', icon: Sparkles, tone: 'gray', c1: '#6c5ce7', c2: '#a29bfe' };
const BAR_COLORS = ['#6c5ce7', '#2f7cf6', '#16a36a', '#ff8a4c', '#e8508f', '#0ea5b7', '#7c3aed', '#d97706', '#db2777', '#64748b'];

function WorkCover({ work, height = 150 }) {
  const meta = kindMeta(work.kind); const [bad, setBad] = useState(false);
  const cover = work.cover && !bad && (String(work.cover).startsWith('data:') || String(work.cover).startsWith('/') || /^https?:\/\//.test(work.cover));
  return (
    <div style={{ height, background: `linear-gradient(135deg, ${meta.c1}, ${meta.c2})`, position: 'relative', overflow: 'hidden' }}>
      {cover ? <img src={work.cover} alt="" onError={() => setBad(true)} style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : null}
      {!cover ? (
        <>
          <div style={{ position: 'absolute', right: -26, top: -26, width: 120, height: 120, borderRadius: '50%', background: 'rgba(255,255,255,.14)' }} />
          <div style={{ position: 'absolute', right: 24, bottom: -34, width: 96, height: 96, borderRadius: 24, background: 'rgba(255,255,255,.11)', transform: 'rotate(18deg)' }} />
          <div style={{ position: 'absolute', left: 16, top: 14, display: 'flex', alignItems: 'center', gap: 6, color: '#fff', fontSize: 11, letterSpacing: 1.5, opacity: .9 }}><meta.icon size={13} />{meta.label}</div>
          <div style={{ position: 'absolute', left: 16, right: 16, bottom: 14, color: '#fff' }}>
            <div style={{ fontSize: 17, fontWeight: 800, lineHeight: 1.35, textShadow: '0 2px 10px rgba(0,0,0,.14)', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{work.title || '未命名作品'}</div>
          </div>
        </>
      ) : null}
    </div>
  );
}

/* 作品详情弹窗（社区与数据页共用） */
function WorkModal({ work, onClose }) {
  if (!work) return null;
  const meta = kindMeta(work.kind); const content = work.content || work.code || ''; const tags = parseJsonField(work.tags, []);
  return (
    <Modal open={!!work} title="作品详情" onClose={onClose} width={640}
      footer={<Button variant="outline" onClick={onClose}>关闭</Button>}>
      <div style={{ borderRadius: 16, overflow: 'hidden', marginBottom: 14 }}><WorkCover work={work} height={200} /></div>
      <div className="row wrap" style={{ gap: 6 }}><Badge tone={meta.tone}><meta.icon size={12} />{meta.label}</Badge><StatusBadge status={work.status} />{tags.slice(0, 4).map((t) => <span key={t} className="tag-chip">#{t}</span>)}</div>
      <h2 style={{ fontSize: 20, margin: '10px 0 6px' }}>{work.title || '未命名作品'}</h2>
      <div className="row wrap small muted" style={{ gap: 14 }}>
        <span><Users size={13} style={{ verticalAlign: -2 }} /> {work.author_name || work.user_name || work.student_name || '学员'}</span>
        {work.class_name ? <span><GraduationCap size={13} style={{ verticalAlign: -2 }} /> {work.class_name}</span> : null}
        <span><Eye size={13} style={{ verticalAlign: -2 }} /> {fmtNum(work.views || 0)} 次浏览</span>
        {work.likes !== undefined ? <span><Heart size={13} style={{ verticalAlign: -2 }} /> {fmtNum(work.likes || 0)} 个赞</span> : null}
        <span><CalendarDays size={13} style={{ verticalAlign: -2 }} /> {work.published_at ? fmtTime(work.published_at) : fmtTime(work.created_at)}</span>
      </div>
      {work.description ? <div className="divider" /> : null}
      {work.description ? <div className="small" style={{ lineHeight: 1.85, color: 'var(--ink-2)', whiteSpace: 'pre-wrap' }}>{work.description}</div> : null}
      {content ? (
        <>
          <div className="divider" />
          <div className="small" style={{ fontWeight: 600, marginBottom: 6 }}><Code2 size={13} style={{ verticalAlign: -2 }} /> 作品内容 / 源码</div>
          <pre className="code-box" style={{ maxHeight: 260, overflow: 'auto', whiteSpace: 'pre-wrap', margin: 0 }}>{content}</pre>
        </>
      ) : null}
      {!work.description && !content ? <div className="notice info mt12"><Sparkles size={15} /><span>这件作品没有附带文字描述或源码，画面就是它最直接的表达。</span></div> : null}
    </Modal>
  );
}

export function OrgWorks({ tab = 'community' }) {
  if (tab === 'data') return <OrgWorksData />;
  return <OrgWorksCommunity />;
}

function OrgWorksCommunity() {
  const { user } = useAuth(); const toast = useToast();
  const [q, setQ] = useState(''); const [kind, setKind] = useState(''); const [status, setStatus] = useState('');
  const [cur, setCur] = useState(null); const [limit, setLimit] = useState(24);
  const list = useAsync(() => api('/org/works'), []);
  const rows = list.data || [];
  const kinds = useMemo(() => [...new Set(rows.map((w) => w.kind).filter(Boolean))], [rows]);
  const filtered = rows.filter((w) => {
    if (kind && w.kind !== kind) return false;
    if (status && w.status !== status) return false;
    if (q.trim()) { const k = q.trim().toLowerCase(); return `${w.title || ''}${w.description || ''}${w.author_name || w.user_name || ''}${w.class_name || ''}`.toLowerCase().includes(k); }
    return true;
  });
  const visible = filtered.slice(0, limit);
  const published = rows.filter((w) => w.status === 'published');
  const totalViews = rows.reduce((s, w) => s + Number(w.views || 0), 0);
  const totalLikes = rows.reduce((s, w) => s + Number(w.likes || 0), 0);
  const canSeeData = can(user,'report.read');
  return (
    <>
      <PageHeader title="作品社区" icon={FolderKanban} sub="这里展示学员在课堂上用 AI 创作并发布的作品：网页、小游戏、AI 绘画、硬件创意……每一件都是孩子把想法变成现实的一次尝试。" />
      <div className="grid g4 mb16">
        <StatCard label="已发布作品" value={fmtNum(published.length)} icon={FolderKanban} tone="purple" hint="学员主动发布到社区" />
        <StatCard label="参与创作学员" value={fmtNum(new Set(published.map((w) => w.user_id).filter(Boolean)).size)} icon={Users} tone="blue" hint="至少发布过一件作品" />
        <StatCard label="累计浏览" value={fmtNum(totalViews)} icon={Eye} tone="green" hint="所有作品的浏览总数" />
        <StatCard label="作品类型" value={fmtNum(kinds.length)} icon={Layers} tone="orange" hint={kinds.slice(0, 3).map((k) => kindMeta(k).label).join(' · ') || '暂无'} />
      </div>
      <div className="card pad-0">
        <div style={{ padding: '14px 16px' }} className="row wrap between">
          <div className="row wrap" style={{ gap: 8 }}>
            <SearchBox value={q} onChange={(v) => { setQ(v); setLimit(24); }} placeholder="搜索作品、作者或班级…" />
            <Select value={kind} onChange={(e) => { setKind(e.target.value); setLimit(24); }} placeholder="全部类型" options={kinds.map((k) => ({ value: k, label: kindMeta(k).label }))} style={{ width: 'auto', minWidth: 130 }} />
            <Select value={status} onChange={(e) => { setStatus(e.target.value); setLimit(24); }} placeholder="全部状态" options={[{ value: 'published', label: '已发布' }, { value: 'draft', label: '草稿' }, { value: 'taken_down', label: '已下架' }]} style={{ width: 'auto', minWidth: 120 }} />
          </div>
          <div className="row"><span className="small muted">共 {filtered.length} 件作品</span><button type="button" className="icon-btn" title="刷新" onClick={() => list.reload().catch(() => {})}><RefreshCw size={15} /></button></div>
        </div>
        <div style={{ padding: '0 16px 20px' }}>
          {list.loading && !list.data ? <Loading text="正在加载作品…" /> : list.error && !list.data ? <EmptyState icon={AlertTriangle} title="加载作品失败" desc={list.error.message} action={<Button onClick={() => list.reload().catch(() => {})}>重试</Button>} /> : filtered.length === 0 ? (
            <EmptyState icon={FolderKanban} title={rows.length === 0 ? '还没有学员发布作品' : '没有符合条件的作品'} desc={rows.length === 0 ? '学员在桌面端完成创作并点击「发布作品」后，就会出现在这里。' : '换一个关键词，或清空筛选条件看看全部作品。'} action={rows.length === 0 ? undefined : <Button variant="outline" onClick={() => { setQ(''); setKind(''); setStatus(''); }}>清空筛选</Button>} />
          ) : (
            <>
              <div className="works-grid">
                {visible.map((w) => { const meta = kindMeta(w.kind); return (
                  <div key={w.id} className="work-card" onClick={() => setCur(w)}>
                    <div className="work-cover"><WorkCover work={w} height={150} /><div className="work-cover-badge"><Badge style={{ background: 'rgba(255,255,255,.24)', color: '#fff' }}><meta.icon size={12} />{meta.label}</Badge></div></div>
                    <div className="work-body">
                      <div className="row between" style={{ gap: 6 }}><b className="ellipsis" style={{ fontSize: 14.5 }}>{w.title || '未命名作品'}</b><StatusBadge status={w.status} /></div>
                      <div className="small muted ellipsis" style={{ marginTop: 3, minHeight: 18 }}>{w.description || '这位小创作者没有留下文字介绍。'}</div>
                      <div className="row between" style={{ marginTop: 10 }}>
                        <div className="row" style={{ gap: 7 }}><Avatar name={w.author_name || w.user_name || w.student_name || '学'} size="sm" tone="c3" /><div style={{ lineHeight: 1.3 }}><div className="small" style={{ fontWeight: 600 }}>{w.author_name || w.user_name || w.student_name || '学员'}</div><div className="small muted" style={{ fontSize: 11 }}>{w.class_name || '未分班'}</div></div></div>
                        <div className="small muted" style={{ textAlign: 'right', lineHeight: 1.5 }}><div><Eye size={12} style={{ verticalAlign: -1 }} /> {fmtNum(w.views || 0)}</div><div>{w.published_at ? fmtDate(w.published_at) : '未发布'}</div></div>
                      </div>
                    </div>
                  </div>
                ); })}
              </div>
              {filtered.length > visible.length ? <div className="row mt16" style={{ justifyContent: 'center' }}><Button variant="outline" onClick={() => setLimit((n) => n + 24)}>加载更多（还有 {filtered.length - visible.length} 件）</Button></div> : null}
            </>
          )}
        </div>
      </div>
      <WorkModal work={cur} onClose={() => setCur(null)} />
      {canSeeData ? <div className="notice purple mt16"><BarChart3 size={15} /><span>想了解各类型与各班级的作品发布情况？请点击左侧菜单「作品数据」。</span></div> : null}
    </>
  );
}

function OrgWorksData() {
  const a = useAsync(() => api('/org/works/analytics'), []);
  const d = a.data; const totals = d?.totals || {}; const byKind = d?.by_kind || []; const byClass = d?.by_class || []; const top = d?.top || [];
  if (a.loading && !d) return <Loading text="正在统计作品数据…" />;
  if (a.error && !d) return <EmptyState icon={AlertTriangle} title="加载作品数据失败" desc={a.error.message} action={<Button onClick={() => a.reload().catch(() => {})}>重试</Button>} />;
  const maxKind = Math.max(1, ...byKind.map((x) => Number(x.total || 0)), ...byKind.map((x) => Number(x.published || 0)));
  const maxClass = Math.max(1, ...byClass.map((x) => Number(x.total || 0)), ...byClass.map((x) => Number(x.published || 0)));
  const rate = totals.total ? Math.round((Number(totals.published || 0) / Number(totals.total)) * 100) : 0;
  const maxViews = Math.max(1, ...top.map((x) => Number(x.views || 0)));
  return (
    <>
      <PageHeader title="作品数据" icon={BarChart3} sub="从类型、班级与作品三个维度，了解机构学员的创作发布情况。数据来自学员在桌面端作品库中的真实状态（已发布、草稿、已下架）与浏览计数。"
        actions={<Button variant="outline" icon={RefreshCw} onClick={() => a.reload().catch(() => {})}>刷新统计</Button>} />
      <div className="grid g5 mb16">
        <StatCard label="作品总数" value={fmtNum(totals.total)} icon={FolderKanban} tone="purple" hint="所有状态的作品" />
        <StatCard label="已发布" value={fmtNum(totals.published)} icon={Rocket} tone="green" hint={`发布率 ${rate}%`} />
        <StatCard label="草稿" value={fmtNum(totals.draft)} icon={FileText} tone="blue" hint="还在打磨中的作品" />
        <StatCard label="已下架" value={fmtNum(totals.taken_down)} icon={AlertTriangle} tone="pink" hint="被平台或老师下架" />
        <StatCard label="累计浏览" value={fmtNum(totals.views)} icon={Eye} tone="orange" hint="已发布与已下架作品的浏览数" />
      </div>

      <div className="split-2 mb16" style={{ alignItems: 'start' }}>
        <div className="card">
          <div className="card-head"><h3><Layers size={16} color="var(--primary)" />按作品类型分布</h3><span className="small muted">总数 / 已发布</span></div>
          {byKind.length === 0 ? <EmptyState icon={Layers} title="暂无类型数据" desc="发布第一件作品后，这里会展示不同类型的创作分布。" /> : (
            <div className="stack" style={{ gap: 14 }}>
              {[...byKind].sort((x, y) => Number(y.total || 0) - Number(x.total || 0)).map((k, i) => { const m = kindMeta(k.kind); const color = BAR_COLORS[i % BAR_COLORS.length]; return (
                <div key={k.kind || i}>
                  <div className="row between" style={{ marginBottom: 6 }}>
                    <div className="row" style={{ gap: 8 }}><div style={{ width: 28, height: 28, borderRadius: 8, background: `${color}1a`, color, display: 'flex', alignItems: 'center', justifyContent: 'center' }}><m.icon size={15} /></div><b className="small">{m.label}</b></div>
                    <div className="small muted"><b style={{ color: 'var(--ink)' }}>{fmtNum(k.total)}</b> 件 · 已发布 <b style={{ color: 'var(--green)' }}>{fmtNum(k.published)}</b> · 浏览 {fmtNum(k.views || 0)}</div>
                  </div>
                  <div style={{ height: 10, borderRadius: 6, background: '#eef1f8', overflow: 'hidden', position: 'relative' }}>
                    <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${(Number(k.total || 0) / maxKind) * 100}%`, background: color, opacity: .25, borderRadius: 6 }} />
                    <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${(Number(k.published || 0) / maxKind) * 100}%`, background: color, borderRadius: 6 }} />
                  </div>
                </div>
              ); })}
            </div>
          )}
          <div className="small muted mt12">浅色为全部作品总数，深色为已发布部分。</div>
        </div>

        <div className="card">
          <div className="card-head"><h3><GraduationCap size={16} color="var(--blue)" />按班级分布</h3><span className="small muted">总数 / 已发布</span></div>
          {byClass.length === 0 ? <EmptyState icon={GraduationCap} title="暂无班级数据" desc="学员发布作品并归属班级后，这里会出现班级对比。" /> : (
            <div className="stack" style={{ gap: 14 }}>
              {[...byClass].sort((x, y) => Number(y.total || 0) - Number(x.total || 0)).map((k, i) => { const color = BAR_COLORS[(i + 1) % BAR_COLORS.length]; return (
                <div key={k.class_id ?? `none-${i}`}>
                  <div className="row between" style={{ marginBottom: 6 }}>
                    <div className="row" style={{ gap: 8 }}><div style={{ width: 28, height: 28, borderRadius: 8, background: `${color}1a`, color, display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Users size={15} /></div><b className="small">{k.class_name || '未分班 / 已退出班级'}</b></div>
                    <div className="small muted"><b style={{ color: 'var(--ink)' }}>{fmtNum(k.total)}</b> 件 · 已发布 <b style={{ color: 'var(--green)' }}>{fmtNum(k.published)}</b> · 浏览 {fmtNum(k.views || 0)}</div>
                  </div>
                  <div style={{ height: 10, borderRadius: 6, background: '#eef1f8', overflow: 'hidden', position: 'relative' }}>
                    <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${(Number(k.total || 0) / maxClass) * 100}%`, background: color, opacity: .25, borderRadius: 6 }} />
                    <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${(Number(k.published || 0) / maxClass) * 100}%`, background: color, borderRadius: 6 }} />
                  </div>
                </div>
              ); })}
            </div>
          )}
          <div className="small muted mt12">「未分班」包含没有班级归属或已离开本机构的学员作品。</div>
        </div>
      </div>

      <div className="card pad-0">
        <div className="row between" style={{ padding: '14px 16px' }}><div><h3 style={{ fontSize: 15 }}><TrendingUp size={16} style={{ verticalAlign: -2, color: 'var(--orange)' }} /> 最受欢迎的作品</h3><div className="small muted" style={{ marginTop: 3 }}>按已发布（或曾发布）作品的浏览数排序，最多展示 10 件</div></div></div>
        {top.length === 0 ? <EmptyState icon={FolderKanban} title="还没有已发布的作品" desc="等第一位小创作者发布作品后，这里会出现人气排行榜。" /> : (
          <div style={{ padding: '0 16px 16px' }} className="stack">
            {top.map((w, i) => { const meta = kindMeta(w.kind); return (
              <div key={w.id} className="row between" style={{ gap: 12, padding: '10px 12px', border: '1px solid var(--line)', borderRadius: 14, background: i < 3 ? '#fbfaff' : '#fff' }}>
                <div className="row" style={{ gap: 12, minWidth: 0 }}>
                  <div style={{ width: 34, height: 34, borderRadius: 11, background: i === 0 ? 'linear-gradient(135deg,#f59e0b,#fbbf24)' : i === 1 ? 'linear-gradient(135deg,#94a3b8,#cbd5e1)' : i === 2 ? 'linear-gradient(135deg,#c2703d,#e0a370)' : 'var(--primary-l)', color: i < 3 ? '#fff' : 'var(--primary-d)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: 14, flex: '0 0 auto' }}>{i < 3 ? <Crown size={17} /> : i + 1}</div>
                  <div style={{ minWidth: 0 }}>
                    <div className="row wrap" style={{ gap: 6 }}><b style={{ fontSize: 14 }}>{w.title || '未命名作品'}</b><Badge tone={meta.tone}>{meta.label}</Badge></div>
                    <div className="row wrap small muted" style={{ gap: 10, marginTop: 3 }}><span><Eye size={12} style={{ verticalAlign: -1 }} /> {fmtNum(w.views || 0)} 次浏览</span>{w.published_at ? <span>发布于 {fmtDate(w.published_at)}</span> : null}</div>
                  </div>
                </div>
                <div style={{ width: 160, flex: '0 0 auto', maxWidth: '30%' }}>
                  <div style={{ height: 8, borderRadius: 5, background: '#eef1f8', overflow: 'hidden' }}><div style={{ height: '100%', width: `${(Number(w.views || 0) / maxViews) * 100}%`, background: `linear-gradient(90deg, ${meta.c1}, ${meta.c2})`, borderRadius: 5 }} /></div>
                  <div className="small muted" style={{ textAlign: 'right', marginTop: 3 }}>{maxViews ? Math.round((Number(w.views || 0) / maxViews) * 100) : 0}%</div>
                </div>
              </div>
            ); })}
          </div>
        )}
      </div>
    </>
  );
}
