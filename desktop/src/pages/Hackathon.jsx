import React, { useEffect, useState } from 'react';
import { Icon } from '../components/Icons.jsx';
import { cloudRequest, timeAgo } from '../cloud.js';

const SUB_STATUS = { pending: ['待老师评审', 'pending'], approved: ['已获奖', 'approved'], rejected: ['未入选', 'rejected'] };

export default function Hackathon({ notify, session, access, onGoWorkspace }) {
  const [settings, setSettings] = useState(null);
  const [subs, setSubs] = useState([]);
  const [works, setWorks] = useState([]);
  const role=session?.user?.role||'';
  const [workId, setWorkId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function load() {
    setError('');
    try {
      if(!access?.hackathon)return;
      const [s, list] = await Promise.all([
        cloudRequest('/api/org/hackathon/settings'),
        cloudRequest('/api/org/hackathon/submissions'),
      ]);
      setSettings(s.data || null);
      setSubs(Array.isArray(list.data) ? list.data : []);
      if (access?.submitHackathon) {
        const w = await cloudRequest('/api/org/works?status=published&page_size=100');
        const arr = Array.isArray(w.data) ? w.data.filter(x=>Number(x.user_id)===Number(session.user.id)&&x.status==='published') : [];
        setWorks(arr);
        setWorkId(prev=>arr.some(x=>String(x.id)===prev)?prev:String(arr[0]?.id||''));
      }else{setWorks([]);setWorkId('');}
    } catch (e) { setError(e.message || '黑客松信息加载失败'); }
    finally { setLoading(false); }
  }
  useEffect(() => { load(); }, [session?.user?.id,access?.hackathon,access?.submitHackathon]);

  async function submit() {
    if(!studentCan){notify('当前账号没有参赛投稿权限，或赛季未开放。','error');return;}
    if (!workId) { notify('先选一个已经发布的作品吧', 'info'); return; }
    setSubmitting(true);
    try {
      await cloudRequest('/api/org/hackathon/submissions', { method: 'POST', body: { work_id: Number(workId) } });
      notify('作品已经提交给老师评审啦 🚀', 'success');
      await load();
    } catch (e) { notify('提交失败：' + e.message, 'error'); }
    finally { setSubmitting(false); }
  }

  const active = settings?.status === 'active';
  const studentCan = access?.submitHackathon && active && Number(settings?.student_entry_enabled) === 1;
  const mine = role === 'student' ? subs : subs.slice(0, 50);

  return (
    <div className="km-simple-page">
      <div className="km-hack-hero">
        <div><div className="km-kicker">KAKA HACKATHON · 创意黑客松</div><h1>{settings?.season || '创意黑客松'}</h1><p>把你在创意工坊里做出来的小作品带来这里：发布到机构作品社区，再交给老师评审，就有机会赢得创意积分。</p></div>
        <div className="km-hack-trophy"><span>🏆</span><small>赛季进行中</small></div>
      </div>
      {loading ? <div className="km-center-state"><span className="km-spin big" /><h3>正在加载赛季信息…</h3></div> : error ? <div className="km-center-state"><Icon name="alert" size={28} /><h3>暂时没能加载黑客松</h3><p>{error}</p><button type="button" className="km-btn" onClick={load}>重试</button></div> : (
        <>
          <div className="km-hack-stats">
            <div><span className="ico amber"><Icon name="rocket" size={18} /></span><div><small>赛季状态</small><b>{active ? '进行中' : '已结束'}</b></div></div>
            <div><span className="ico violet"><Icon name="star" size={18} /></span><div><small>获奖奖励</small><b>{settings?.reward_points || 0} 积分</b></div></div>
            <div><span className="ico mint"><Icon name="sparkles" size={18} /></span><div><small>学员自主投稿</small><b>{Number(settings?.student_entry_enabled) === 1 ? '已开放' : '未开放'}</b></div></div>
            <div><span className="ico sky"><Icon name="users" size={18} /></span><div><small>{role === 'student' ? '我的投稿' : role==='teacher'?'任教班级投稿':'机构投稿'}</small><b>{mine.length} 件</b></div></div>
          </div>
          {studentCan && (
            <div className="km-hack-card km-hack-submit">
              <div><h3><Icon name="send" size={17} />用我的已发布作品参赛</h3><p>只能选择已经发布到机构作品社区的作品；同一件作品在待审核或已获奖时不能重复投稿。</p></div>
              {works.length > 0 ? (
                <div className="km-hack-form"><select value={workId} onChange={(e) => setWorkId(e.target.value)} aria-label="选择参赛作品">{works.map((w) => <option key={w.id} value={w.id}>{w.title} · {w.kind || 'web'}</option>)}</select><button type="button" className="km-btn" disabled={submitting} onClick={submit}>{submitting ? '提交中…' : '提交参赛'}</button></div>
              ) : <div className="km-hack-empty-inline"><Icon name="info" size={14} />还没有已发布的作品。先到创意工坊完成一个作品，然后在右侧点「同步到云端」→「发布到社区」。</div>}
            </div>
          )}
          {active && !studentCan && role === 'student' && <div className="km-hack-card km-hack-note"><Icon name="info" size={15} />当前赛季没有开放学员自主投稿，可以直接联系老师了解参与方式。</div>}
          <div className="km-hack-list-head"><h2>作品投稿 <span>{mine.length}</span></h2><button type="button" className="km-mini-btn" onClick={load}><Icon name="refresh" size={13} />刷新</button></div>
          {mine.length === 0 ? (
            <div className="km-hack-empty"><div className="km-hack-empty-art">🎨</div><h3>还没有作品投稿</h3><p>{role === 'student' ? '做一个让自己骄傲的小作品，发布到社区后再来参加吧。' : '学员把已发布的作品提交参赛后，会显示在这里等待评审。'}</p>{role==='student'&&onGoWorkspace&&<button type="button" className="km-btn" onClick={onGoWorkspace}>去创意工坊做一个</button>}</div>
          ) : (
            <div className="km-hack-grid">{mine.map((s) => { const st = SUB_STATUS[s.status] || [s.status, 'pending']; return (
              <div className="km-hack-card km-hack-entry" key={s.id}>
                <div className="km-hack-cover">{s.cover ? <img src={s.cover} alt="" /> : <span>✨</span>}</div>
                <div className="km-hack-entry-main"><div className="km-hack-entry-title"><h3>{s.title || s.work_title || '未命名作品'}</h3><span className={`km-hack-status ${st[1]}`}>{st[0]}</span></div><p>{s.description || s.user_name ? `${s.user_name ? `作者：${s.user_name} · ` : ''}${s.description || '来自咔咔创客的作品投稿'}` : '来自咔咔创客的作品投稿'}</p><div className="km-hack-entry-meta"><span><Icon name="clock" size={12} />{timeAgo(s.created_at)}</span>{Number(s.points_awarded) > 0 && <span className="reward"><Icon name="star" size={12} />+{s.points_awarded} 积分</span>}{s.review_note && <span>老师点评：{s.review_note}</span>}</div></div>
              </div>
            ); })}</div>
          )}
        </>
      )}
    </div>
  );
}
