import {brand} from '../brand.mjs';
import React, { useEffect, useRef, useState } from 'react';
import { Icon } from '../components/Icons.jsx';
import { cloudRequest, escapeHtml, formatDate, KIND_LABEL } from '../cloud.js';

const KIND_OPTIONS = [
  { value: 'all', label: '全部类型' },
  { value: 'game', label: '游戏' },
  { value: 'web', label: '网页' },
  { value: 'python', label: 'Python' },
  { value: 'arduino', label: '硬件' },
  { value: 'image', label: '图像' },
];

const COVER_THEMES = ['cosmic', 'sunset', 'forest', 'ocean', 'candy', 'aurora'];
const KIND_EMOJI = { game: '🎮', web: '🌐', python: '🐍', arduino: '🔌', image: '🖼️', video: '🎬', audio: '🎵', cpp: '⚙️', doc: '📄' };

function htmlFromFiles(files) {
  const file = (files || []).find((f) => f.path === 'index.html') || (files || []).find((f) => /\.html?$/.test(f.path));
  if (!file) return '<!doctype html><meta charset="utf-8"><body style="font-family:system-ui;display:grid;place-items:center;height:100vh;color:#6b7290">这个作品没有可预览的网页文件</body>';
  if (file.encoding === 'base64' || file.encoding === 'binary') {
    try {
      const bin = atob(file.content || '');
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder('utf-8').decode(bytes);
    } catch { return ''; }
  }
  return String(file.content || '');
}

export default function Community({ notify, canCreate }) {
  const [works, setWorks] = useState([]);
  const [total, setTotal] = useState(0);
  const [scope, setScope] = useState('school');
  const [kind, setKind] = useState('all');
  const [qInput, setQInput] = useState('');
  const [q, setQ] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  const [selected, setSelected] = useState(null);
  const [closing, setClosing] = useState(false);
  const openSeq = useRef(0);

  useEffect(() => {
    let alive = true;
    setLoading(true); setError('');
    const params = new URLSearchParams({ scope, kind, page_size: '48' });
    if (q) params.set('q', q);
    cloudRequest(`/api/org/works/community?${params.toString()}`)
      .then((r) => { if (!alive) return; setWorks(r.data || []); setTotal(r.total || 0); })
      .catch((e) => { if (alive) setError(e.message || '社区加载失败'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [scope, kind, q, tick]);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') closeDetail(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  async function openWork(w) {
    const seq = ++openSeq.current;
    setSelected({ loading: true, work: w });
    try {
      const detailRes = await cloudRequest(`/api/org/works/community/${w.id}`);
      const detail = detailRes.data;
      cloudRequest(`/api/org/works/${w.id}/view`, { method: 'POST', body: {} }).then((r) => {
        setWorks((list) => list.map((x) => (x.id === w.id ? { ...x, views: r.data.views } : x)));
        setSelected((s) => (s && s.work.id === w.id ? { ...s, views: r.data.views } : s));
      }).catch(() => {});
      if (seq !== openSeq.current) return;
      setSelected({ loading: false, work: w, detail, html: htmlFromFiles(detail.files), views: w.views });
    } catch (e) {
      if (seq !== openSeq.current) return;
      setSelected({ loading: false, work: w, error: e.message || '作品打开失败' });
      notify(e.message || '作品打开失败', 'error');
    }
  }

  function closeDetail() {
    openSeq.current += 1;
    setSelected(null);
  }

  function submitSearch(e) { e.preventDefault(); setQ(qInput.trim()); }

  return (
    <div className="page-scroll">
      <div className="page-hero community-hero">
        <div>
          <div className="eyebrow"><Icon name="community" size={13} /> KAKA SHOWCASE · 创意作品社区</div>
          <h2>看看小伙伴们都做了什么 ✨</h2>
          <p>这里展示机构里已经发布的作品。每个作品都由小创客亲手完成，给他们点个赞吧——点开就能直接试玩。</p>
        </div>
        <div className="hero-stats">
          <div className="hero-stat"><span>🏆</span><div><b>{loading ? '—' : total}</b><small>已发布作品</small></div></div>
          <div className="hero-stat"><span>🔒</span><div><b>仅站内</b><small>不提供对外分享链接</small></div></div>
        </div>
      </div>

      <div className="filter-card">
        <div className="segmented">
          <button type="button" className={scope === 'school' ? 'active' : ''} onClick={() => setScope('school')}><Icon name="home" size={14} /> 本机构作品</button>
          <button type="button" className={scope === 'all' ? 'active' : ''} onClick={() => setScope('all')}><Icon name="globe" size={14} /> 全部机构</button>
        </div>
        <div className="filter-right">
          <div className="kind-chips">
            {KIND_OPTIONS.map((k) => (
              <button type="button" key={k.value} className={kind === k.value ? 'active' : ''} onClick={() => setKind(k.value)}>{k.label}</button>
            ))}
          </div>
          <form className="search-box" onSubmit={submitSearch}>
            <Icon name="eye" size={15} />
            <input value={qInput} onChange={(e) => setQInput(e.target.value)} placeholder="搜作品名、作者或简介…" aria-label="搜索社区作品" />
            <button type="submit">搜索</button>
          </form>
          <button type="button" className="icon-btn round" onClick={() => setTick((v) => v + 1)} title="刷新社区"><Icon name="refresh" size={16} /></button>
        </div>
      </div>

      {loading ? (
        <div className="state-grid">
          {[0, 1, 2, 3, 4, 5].map((i) => <div className="skeleton-card" key={i}><div className="skel skel-cover" /><div className="skel skel-line w70" /><div className="skel skel-line w45" /></div>)}
        </div>
      ) : error ? (
        <div className="state-box error-state"><div className="state-emoji">🙈</div><h3>社区暂时没能加载出来</h3><p>{error}</p><button className="primary-btn compact" onClick={() => setTick((v) => v + 1)}>再试一次</button></div>
      ) : !works.length ? (
        <div className="state-box"><div className="state-emoji">🌱</div><h3>{q ? '没有找到匹配的作品' : '还没有人发布作品哦'}</h3><p>{q?'换个关键词试试，或者看看全部类型。':canCreate?'成为第一个把自己的作品发布到社区的小创客吧！在创意工坊完成作品后，点「发布到社区」即可。':'目前暂无已发布的作品。'}</p>{q && <button className="ghost-btn" onClick={() => { setQ(''); setQInput(''); }}>清空搜索</button>}</div>
      ) : (
        <>
          <div className="works-meta-line"><span>共找到 <b>{total}</b> 个作品</span><span className="meta-note"><Icon name="shield" size={13} /> 展示的是已发布的版本；草稿和未发布的新版本不会出现</span></div>
          <div className="community-grid">
            {works.map((w, i) => (
              <article className="work-card" key={w.id} tabIndex={0} role="button" onClick={() => openWork(w)} onKeyDown={(e) => { if (e.key === 'Enter') openWork(w); }}>
                <div className={`work-cover ${COVER_THEMES[i % COVER_THEMES.length]}`}>
                  {w.cover && /^(data:|https?:|blob:)/.test(w.cover) ? <img src={w.cover} alt="" /> : (
                    <>
                      <div className="cover-orbit o1" /><div className="cover-orbit o2" />
                      <span className="cover-kind-emoji">{KIND_EMOJI[w.kind] || '✨'}</span>
                      <span className="cover-title">{w.title}</span>
                      <span className="cover-sub">{KIND_LABEL[w.kind] || w.kind} · by {w.user_name || '小小创客'}</span>
                      <span className="cover-dots">● ● ●</span>
                    </>
                  )}
                  <span className="kind-tag">{KIND_LABEL[w.kind] || w.kind}</span>
                  <span className="play-overlay"><Icon name="play" size={14} fill="currentColor" /> 点开试玩</span>
                </div>
                <div className="work-card-body">
                  <h4>{w.title}</h4>
                  <p>{w.description || '这个小创客还没有写简介，点开来看看作品吧～'}</p>
                  <div className="work-card-foot">
                    <div className="author-chip"><span className="author-avatar">{(w.user_name || '创').slice(0, 1)}</span><div><b>{w.user_name || '小小创客'}</b><small>{w.class_name || w.org_name || '创客学员'}</small></div></div>
                    <div className="work-metrics"><span><Icon name="eye" size={13} /> {w.views ?? 0}</span><span>{formatDate(w.published_at)}</span></div>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </>
      )}

      {selected && (
        <div className="modal-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) closeDetail(); }}>
          <div className="work-modal" role="dialog" aria-modal="true" aria-label="作品预览">
            <div className="work-modal-head">
              <div className="work-modal-title">
                <span className={`kind-pill ${selected.work.kind}`}>{KIND_LABEL[selected.work.kind] || selected.work.kind}</span>
                <div><h3>{selected.work.title}</h3><p>by {selected.work.user_name || '小小创客'} · {selected.work.class_name || selected.work.org_name || brand.product_name} · 发布于 {formatDate(selected.work.published_at)}</p></div>
              </div>
              <div className="work-modal-actions">
                <span className="views-pill"><Icon name="eye" size={14} /> {selected.views ?? selected.work.views ?? 0} 次浏览</span>
                <button type="button" className="icon-btn round" onClick={closeDetail} title="关闭" aria-label="关闭"><span style={{ fontSize: 18, lineHeight: 1 }}>×</span></button>
              </div>
            </div>
            <div className="work-modal-stage">
              {selected.loading ? (
                <div className="modal-loading"><span className="spinner" /> 正在打开作品…</div>
              ) : selected.error ? (
                <div className="modal-loading error"><Icon name="alert" size={22} /><p>{selected.error}</p><button className="ghost-btn" onClick={() => openWork(selected.work)}>重试</button></div>
              ) : (
                <iframe className="modal-frame" title={`${selected.work.title} 预览`} srcDoc={selected.html} sandbox="allow-scripts allow-modals allow-forms allow-popups" />
              )}
            </div>
            <div className="work-modal-foot">
              <div className="work-desc"><b>作品简介</b><p>{selected.work.description || '这个小创客还没有写简介。'}</p></div>
              <div className="work-modal-note"><Icon name="shield" size={14} /> 仅在{brand.product_name}社区内展示，不生成站外分享链接。</div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
