import React, { useEffect, useRef, useState } from 'react';
import { Icon } from '../components/Icons.jsx';
import { cloudRequest, timeAgo } from '../cloud.js';
import {ORG_RATE_CODE,rateWaitSeconds} from '../org-rate-limit.mjs';
import CourseAssetFiles from './CourseAssetFiles.jsx';
import {hasCourseFile} from './course-assets.mjs';

const SOURCE_TABS = [
  { value: 'all', label: '全部课程', icon: 'sparkles' },
  { value: 'official', label: '官方课程', icon: 'star' },
  { value: 'school', label: '本校课包', icon: 'home' },
  { value: 'plaza', label: '课程广场', icon: 'globe' },
];
const COURSE_THEMES = ['violet', 'mint', 'peach', 'sky', 'berry'];
const COURSE_EMOJI = ['💡', '🖥️', '🤖', '🎵', '🚀', '🎨', '🧩', '🌟'];
const SOURCE_LABEL = { official: '官方精选', school: '本校课包', plaza: '课程广场' };
const DIFFICULTY = ['', '入门', '简单', '适中', '进阶', '挑战'];

function sourceTag(c, isOwn) {
  if (c.source === 'official') return { label: '官方精选', cls: 'official' };
  if (c.plaza_status === 'approved' && c.org_name && !isOwn) return { label: '课程广场', cls: 'plaza' };
  return { label: '本校课包', cls: 'school' };
}

export default function Courses({ onGoWorkspace, session }) {
  const [source, setSource] = useState('all');
  const [qInput, setQInput] = useState('');
  const [q, setQ] = useState('');
  const [courses, setCourses] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [openLesson, setOpenLesson] = useState(null);
  const [retryAt,setRetryAt]=useState(0),[detailRetryAt,setDetailRetryAt]=useState(0),[clock,setClock]=useState(Date.now());
  const detailRequest=useRef(0),detailBusy=useRef(false);
  const listCooling=retryAt>clock,detailCooling=detailRetryAt>clock;
  const closeDetail=()=>{detailRequest.current++;detailBusy.current=false;setDetail(null);setDetailError('');setDetailLoading(false);};
  useEffect(()=>{if(!listCooling&&!detailCooling)return undefined;const t=setInterval(()=>setClock(Date.now()),250);return()=>clearInterval(t);},[listCooling,detailCooling]);
  useEffect(()=>()=>{detailRequest.current++;},[]);

  useEffect(() => {
    let alive = true;
    setLoading(true); setError('');
    const params = new URLSearchParams({ source, page_size: '50' });
    if (q) params.set('q', q);
    cloudRequest(`/api/org/courses?${params.toString()}`)
      .then((r) => { if (alive) setCourses(r.data || []); })
      .catch(e=>{if(alive){setError(e.message||'课程加载失败');if(e.code===ORG_RATE_CODE&&rateWaitSeconds(e.retryAfter)){const now=Date.now();setClock(now);setRetryAt(now+e.retryAfter*1000);}}})
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [source, q, tick]);

  useEffect(() => {
    const onKey = (e) => { if(e.key==='Escape')closeDetail(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  async function openCourse(c) {
    if(detailBusy.current||detailRetryAt>Date.now()||retryAt>Date.now())return;
    const seq=++detailRequest.current;detailBusy.current=true;
    setDetail({...c,lessons:[],_loading:true});setDetailLoading(true);setDetailError('');setOpenLesson(null);
    try{
      const r=await cloudRequest('/api/org/courses/'+encodeURIComponent(c.id));
      if(seq!==detailRequest.current)return;
      setDetail(r.data);setOpenLesson(r.data.lessons?.[0]?.id??null);
    }catch(e){
      if(seq!==detailRequest.current)return;
      setDetail({...c,lessons:[],_loading:false});
      setDetailError(e.message||'课程详情加载失败');
      if(e.code===ORG_RATE_CODE&&rateWaitSeconds(e.retryAfter)){const now=Date.now();setClock(now);setDetailRetryAt(now+e.retryAfter*1000);setRetryAt(now+e.retryAfter*1000);}
    }finally{if(seq===detailRequest.current){detailBusy.current=false;setDetailLoading(false);}}
  }

  return (
    <div className="page-scroll">
      <div className="page-hero courses-hero">
        <div>
          <div className="eyebrow"><Icon name="book" size={13} /> KAKA CLASS · 课程中心</div>
          <h2>学一个小方法，做一个新作品 📚</h2>
          <p>官方精选、本校课包和课程广场的好课都在这里。挑一节感兴趣的课，看看老师准备了什么好玩的点子。</p>
        </div>
        <div className="hero-stats">
          <div className="hero-stat"><span>📖</span><div><b>{loading ? '—' : courses.length}</b><small>可以学习的课程</small></div></div>
          <div className="hero-stat"><span>🧭</span><div><b>边学边做</b><small>每个点子都能在创意工坊动手试试</small></div></div>
        </div>
      </div>

      <div className="filter-card">
        <div className="segmented">
          {SOURCE_TABS.map((t) => (
            <button type="button" key={t.value} className={source === t.value ? 'active' : ''} disabled={listCooling} onClick={()=>{if(retryAt<=Date.now())setSource(t.value);}}><Icon name={t.icon} size={14} /> {t.label}</button>
          ))}
        </div>
        <div className="filter-right">
          <form className="search-box" onSubmit={(e) => { e.preventDefault();if(retryAt<=Date.now())setQ(qInput.trim()); }}>
            <Icon name="eye" size={15} />
            <input value={qInput} onChange={(e) => setQInput(e.target.value)} placeholder="搜课程名称或简介…" aria-label="搜索课程" />
            <button type="submit" disabled={listCooling}>搜索</button>
          </form>
          <button type="button" className="icon-btn round" disabled={listCooling} onClick={()=>{if(retryAt<=Date.now())setTick(v=>v+1);}} title="刷新课程"><Icon name="refresh" size={16} /></button>
        </div>
      </div>

      {loading ? (
        <div className="course-grid">
          {[0, 1, 2, 3].map((i) => <div className="skeleton-card" key={i}><div className="skel skel-cover" /><div className="skel skel-line w70" /><div className="skel skel-line w45" /></div>)}
        </div>
      ) : error ? (
        <div className="state-box error-state"><div className="state-emoji">🙈</div><h3>课程暂时没能加载出来</h3><p>{error}</p><button className="primary-btn compact" disabled={listCooling} onClick={()=>{if(retryAt<=Date.now())setTick(v=>v+1);}}>{listCooling?"等待后重试":"再试一次"}</button></div>
      ) : !courses.length ? (
        <div className="state-box"><div className="state-emoji">📚</div><h3>{q ? '没有找到相关的课程' : '这个分类下暂时没有课程'}</h3><p>{q ? '换一个关键词试试，或者看看其他分类吧。' : '可以去「全部课程」里看看，或者请老师推荐一节。'}</p></div>
      ) : (
        <div className="course-grid">
          {courses.map((c, i) => {
            const tag = sourceTag(c, false);
            return (
              <article className="course-card" key={c.id} tabIndex={0} role="button" onClick={() => openCourse(c)} onKeyDown={(e) => { if (e.key === 'Enter') openCourse(c); }}>
                <div className={`course-cover ${COURSE_THEMES[i % COURSE_THEMES.length]}`}>
                  <div className="course-cover-deco d1" /><div className="course-cover-deco d2" />
                  <span className="course-emoji">{COURSE_EMOJI[i % COURSE_EMOJI.length]}</span>
                  <span className={`source-tag ${tag.cls}`}>{tag.label}</span>
                  <div className="course-cover-foot"><span>◆ {c.grade || '适合所有年级'}</span><span>{DIFFICULTY[Number(c.difficulty) || 3] || '适中'}</span></div>
                </div>
                <div className="course-card-body">
                  <h3>{c.title}</h3>
                  <p>{c.description || '这门课还没有写简介，点开来看看有哪些有意思的内容吧。'}</p>
                  <div className="course-tags">
                    {(c.tags || []).slice(0, 3).map((t) => <span key={t}>#{t}</span>)}
                    {!(c.tags || []).length && <span># 创意编程</span>}
                  </div>
                  <div className="course-card-foot">
                    <span className="lesson-count"><Icon name="book" size={14} /> {c.lesson_count ?? (c.lessons || []).length ?? 0} 节课</span>
                    <span className="course-link">查看课程 <Icon name="arrowRight" size={13} /></span>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {detail && (
        <div className="modal-overlay" onMouseDown={(e) => { if(e.target===e.currentTarget)closeDetail(); }}>
          <div className="course-modal" role="dialog" aria-modal="true" aria-label="课程详情">
            <div className="course-modal-side">
              <div className="side-cover"><span>{COURSE_EMOJI[(detail.id || 1) % COURSE_EMOJI.length]}</span><div className="side-cover-ring" /></div>
              <div className="side-source"><span className={`source-tag ${sourceTag(detail, false).cls}`}>{SOURCE_LABEL[detail.source] || '课程'}</span></div>
              <h3>{detail.title}</h3>
              <p className="side-desc">{detail.description || '这门课还没有写简介。'}</p>
              <div className="side-metrics">
                <div><b>{detail.lesson_count ?? (detail.lessons || []).length}</b><small>节课</small></div>
                <div><b>{detail.grade || '全年级'}</b><small>适合</small></div>
                <div><b>{DIFFICULTY[Number(detail.difficulty) || 3] || '适中'}</b><small>难度</small></div>
              </div>
              <div className="side-tags">{(detail.tags || []).map((t) => <span key={t}>#{t}</span>)}</div>
              <div className="side-foot">
                {onGoWorkspace&&<button type="button" className="primary-btn wide" onClick={()=>{closeDetail();onGoWorkspace();}}><Icon name="wand" size={16}/> 去创意工坊动手做</button>}
                <p><Icon name="info" size={12} /> 课程内容由老师准备，这里供学习浏览，不能修改哦。</p>
              </div>
            </div>

            <div className="course-modal-main">
              <div className="course-modal-head">
                <div><h4>课程目录</h4><p>共 {detail.lessons?.length || 0} 节课 · 点击任意一节展开课件</p></div>
                <button type="button" className="icon-btn round" onClick={closeDetail} title="关闭" aria-label="关闭"><span style={{ fontSize: 18, lineHeight: 1 }}>×</span></button>
              </div>
              {detailLoading || detail._loading ? (
                <div className="modal-loading"><span className="spinner" /> 正在加载课程…</div>
              ) : detailError ? (
                <div className="modal-loading error"><p>{detailError}</p><button type="button" className="primary-btn compact" disabled={detailCooling} onClick={()=>openCourse(detail)}>{detailCooling?"等待后重试":"重试课程详情"}</button></div>
              ) : !(detail.lessons || []).length ? (
                <div className="state-box compact"><div className="state-emoji">🌱</div><p>老师还在准备这门课的课件，敬请期待。</p></div>
              ) : (
                <div className="lesson-list">
                  {detail.lessons.map((l, i) => {
                    const isOpen = openLesson === l.id;
                    return (
                      <div className={`lesson-item ${isOpen ? 'open' : ''}`} key={l.id}>
                        <button type="button" className="lesson-head" onClick={() => setOpenLesson(isOpen ? null : l.id)}>
                          <span className="lesson-no">{String(i + 1).padStart(2, '0')}</span>
                          <span className="lesson-title-wrap"><b>{l.title}</b>{l.summary && <small>{l.summary}</small>}</span>
                          <span className="lesson-meta"><span><Icon name="clock" size={13} /> {l.minutes || 40} 分钟</span><span className="lesson-points">+{l.points_estimate ?? 100} 积分</span></span>
                          <span className={`chevron ${isOpen ? 'open' : ''}`}>⌄</span>
                        </button>
                        {isOpen && (
                          <div className="lesson-body">
                            {l.summary && <p className="lesson-summary">{l.summary}</p>}
                            {(l.assets || []).length ? (l.assets || []).map((a) => (
                              <div className="asset-block" key={a.id}>
                                <div className="asset-title"><span className="asset-dot" /> {a.title || '课件内容'} <small>{a.group || '课件'}</small></div>
                                {hasCourseFile(a)?<CourseAssetFiles asset={a} session={session}/>:a.kind === 'html' ? (
                                  <iframe className="asset-html" title={a.title || '课件'} srcDoc={a.content || ''} sandbox="" />
                                ) : (a.kind === 'text' || !a.kind) ? (
                                  <div className="asset-text">{a.content || ''}</div>
                                ) : (
                                  <div className="asset-other"><Icon name="folder" size={15} /> 课件资源：{a.title || '未命名资源'}（{a.kind}）</div>
                                )}
                              </div>
                            )) : (
                              <div className="lesson-no-assets"><span>✦</span> 这节课的详细内容由老师在课堂上带着大家一起完成，认真听讲、大胆提问吧！</div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
