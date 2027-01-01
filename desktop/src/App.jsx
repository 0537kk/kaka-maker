import {brand,brandText,applyBrandTheme,isDefaultBrand} from './brand.mjs';
import StudentProtectionStatus from './components/StudentProtectionStatus.jsx';
import React, { useEffect, useRef, useState } from 'react';
import { BrandMark, Icon } from './components/Icons.jsx';
import Mascot from './components/Mascot.jsx';
import { k, ROLE_LABEL } from './cloud.js';
import { normalizeSession, desktopAccess, sessionFailure, firstPage, accountSessionMessage } from './session-access.mjs';
import LoginScreen from './pages/LoginScreen.jsx';
import AccountSecurityForm from './pages/AccountSecurityForm.jsx';
import Workspace from './pages/Workspace.jsx';
import Community from './pages/Community.jsx';
import Courses from './pages/Courses.jsx';
import Hackathon from './pages/Hackathon.jsx';
import TeacherPrep from './pages/TeacherPrep.jsx';
import TeacherClassroom from './pages/TeacherClassroom.jsx';
import Academic from './pages/Academic.jsx';
import StudentClassroom from './pages/StudentClassroom.jsx';
import TeacherAssignments from './pages/TeacherAssignments.jsx';
import StudentAssignments from './pages/StudentAssignments.jsx';
import SafetyReports from './pages/SafetyReports.jsx';
import StudentPrivacy from './pages/StudentPrivacy.jsx';
import SignedUpdatePanel from './components/SignedUpdatePanel.jsx';

const NAV = [
  { key:'academic',label:'教务与课时',icon:'clock' },
  { key: 'studentClassroom', label: '我的课堂', icon: 'book' },
  { key: 'studentAssignments', label: '我的作业', icon: 'file' },
  { key: 'teacherAssignments', label: '作业管理', icon: 'file' },
  { key: 'teacherPrep', label: '教师工作台', icon: 'users' },
  { key: 'teacherClassroom', label: '课堂管理', icon: 'clock' },
  { key: 'community', label: '作品社区', icon: 'community' },
  { key: 'hackathon', label: '黑客松', icon: 'rocket' },
  { key: 'courses', label: '课程中心', icon: 'book' },
];
const PAGE_META = { academic:'教务与课时',privacyRequests:'个人隐私与数据', safetyReports:'安全反馈',studentAssignments:'我的作业',teacherAssignments:'作业管理',studentClassroom:'我的课堂', teacherPrep: '教师工作台', teacherClassroom: '课堂管理', workspace: '创意工坊', community: '作品社区', hackathon: '黑客松', courses: '课程中心' };
const PROVIDER_LABELS = { deepseek: 'DeepSeek', doubao: '豆包' };
const isCloudModel = (engine) => ['deepseek', 'doubao'].includes(engine?.mode) && engine?.demo !== true;
const providerLabel = (engine) => PROVIDER_LABELS[engine?.provider || engine?.mode] || '云端';

function formatMb(bytes) {
  const n = Number(bytes) || 0;
  return `${(n / 1048576).toFixed(1)} MB`;
}

// 首次启动与运行环境损坏时，主进程会从咔咔镜像自动下载/补全 Hermes 运行时。
// 这里显示真实的检查、下载、校验、解压与网关启动进度；准备完成前不进入工坊。
function RuntimeSplash({ engine, onRetry, onSafetyReport }) {
  if (!engine || engine.ready || engine.modelUnavailable) return null;
  const state = engine.state || 'starting';
  if (state === 'idle' || state === 'stopping') return null;
  const b = engine.bootstrap || null;
  const failed = state === 'error';
  const pct = failed ? 0 : (b?.progress != null ? b.progress : (state === 'starting' ? 8 : 0));
  const stage = failed
    ? (engine.error || b?.error || '本机运行环境暂时不可用')
    : (b?.stage && b.state !== 'ready' ? b.stage : (engine.stage || '正在启动 Hermes Agent…'));
  const hasTransfer = b && Number(b.total) > 0 && ['downloading', 'verifying', 'extracting', 'installing'].includes(b.state);
  return (
    <div className="km-runtime-splash" role="dialog" aria-modal="true" aria-label="正在准备本机运行环境">
      <div className={`km-runtime-card ${failed ? 'is-error' : ''}`}>
        <div className="km-runtime-glow" />
        <div className="km-runtime-mascot"><Mascot size={96} /></div>
        <div className="km-runtime-kicker">KAKA LOCAL RUNTIME</div>
        {onSafetyReport&&<button type="button" className="km-btn safety-entry" onClick={onSafetyReport}>安全反馈（无需 AI）</button>}
        <h2>{failed ? '本机运行环境没有准备好' : '正在准备本机创作环境'}</h2>
        {failed ? (
          <>
            <p className="km-runtime-desc">别担心，你的作品都还在本机。检查网络或云端服务后可以立即重试，{brand.short_name}会重新检查并补全缺失的运行环境。</p>
            <div className="km-runtime-error" role="alert"><Icon name="alert" size={16} /><span>{stage}</span></div>
            <div className="km-runtime-actions">
              <button type="button" className="km-btn primary km-runtime-retry" onClick={onRetry}><Icon name="refresh" size={15} />重新检测并修复</button>
            </div>
            <p className="km-runtime-hint">本机运行环境由{brand.product_name}自有镜像提供并校验 SHA-256，不依赖上游安装器。</p>
          </>
        ) : (
          <>
            <p className="km-runtime-desc">
              {b ? '首次启动会自动下载并校验 Hermes Agent 运行环境；之后每次启动都会检查完整性，缺失时会自动补全。' : 'Hermes Agent 正在唤醒本机创意工坊，很快就好。'}
            </p>
            <div className="km-runtime-stage" aria-live="polite"><span className="km-spin tiny" /><span>{stage}</span></div>
            <div className="km-runtime-progress" role="progressbar" aria-label="本机运行环境准备进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow={pct}>
              <span style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
            </div>
            <div className="km-runtime-meta">
              <span className="km-runtime-pct">{pct}%</span>
              {hasTransfer && <span>{formatMb(b.received)} / {formatMb(b.total)}</span>}
              {b?.attempt > 1 && <span>备用镜像 {b.attempt}</span>}
            </div>
            {b?.rootDir && <div className="km-runtime-path" title="安装位置"><Icon name="folder" size={13} /><span>本机运行环境 · {b.rootDir}</span></div>}
            {!b && <p className="km-runtime-hint">上游 hermes-agent 网关 · {isCloudModel(engine) ? `${providerLabel(engine)} ${engine.upstreamModel || ''} · 云端代理` : '本地演示模型 kaka-local'}</p>}
          </>
        )}
      </div>
    </div>
  );
}

export default function App() {
  const [booting, setBooting] = useState(true);
  const [fatal, setFatal] = useState('');
  const [info, setInfo] = useState(null);
  const [session, setSession] = useState(null);
  const [authNotice,setAuthNotice]=useState('');
  const sessionRef=useRef(null),refreshSessionRef=useRef(null);
  const access=desktopAccess(session);
  const [page, setPage] = useState('workspace');
  const [classroomSelection,setClassroomSelection]=useState(null);
  const [toast, setToast] = useState(null);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [accountSecurityOpen,setAccountSecurityOpen]=useState(false);
  const [projects, setProjects] = useState([]);
  const [currentId, setCurrentId] = useState(null);
  const [newSessionNonce, setNewSessionNonce] = useState(0);
  const [openRequest, setOpenRequest] = useState(null);
  const [engine, setEngine] = useState(null);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const toastTimer = useRef(null);
  function resetSession(message='') {
    sessionRef.current=null;setSession(null);setAuthNotice(message);setInfo(old=>old?{...old,paths:{...old.paths,projects:null}}:old);setPage('workspace');setClassroomSelection(null);setProjects([]);setCurrentId(null);setOpenRequest(null);setNewSessionNonce(0);setUserMenuOpen(false);setAboutOpen(false);setAccountSecurityOpen(false);setToast(null);
  }
  function adoptSession(reply,{login=false}={}) {
    const next=normalizeSession(reply);
    if(!next)return false;
    const previous=sessionRef.current;if(previous&&(previous.epoch!==next.epoch||previous.user?.id!==next.user?.id||previous.org?.id!==next.org?.id)){setAboutOpen(false);setAccountSecurityOpen(false);}
    sessionRef.current=next;setSession(next);setAuthNotice('');
    if(reply.storage)setInfo(old=>old?{...old,paths:{...old.paths,projects:reply.storage.projects||null},legacy_projects_pending:Boolean(reply.storage.legacy_projects_pending)}:old);
    if(login){setClassroomSelection(null);setPage(firstPage(desktopAccess(next)));}
    else setPage(old=>desktopAccess(next)[old]===true?old:firstPage(desktopAccess(next)));
    return true;
  }

  useEffect(() => {
    applyBrandTheme();
    let alive = true;
    (async () => {
      try {
        if (!k) { setFatal(brandText('请通过咔咔创客桌面应用打开（没有检测到本机桥接）。')); return; }
        const inf = await k.app.info();
        if((inf?.brand&&(inf.brand.product_id!==brand.product_id||inf.brand.slug!==brand.slug))||(!inf?.brand&&!isDefaultBrand))throw Error('桌面品牌配置与运行身份不一致，未读取账号。');
        if (alive) { setInfo(inf); setEngine(inf.engine || null); }
        const me = await k.auth.me();
        if(alive&&me?.ok){if(!adoptSession(me,{login:true}))resetSession('账号或机构状态未获服务器确认，请重新登录。');}
        else if(alive&&me?.error?.code!=='unauthorized')setAuthNotice(accountSessionMessage(me?.error,''));
      } catch (e) { if (alive) setFatal(e.message || brandText('启动时遇到了一点问题，请重新打开咔咔创客。')); }
      finally { if (alive) setBooting(false); }
    })();
    return () => { alive = false; };
  }, []);

  // 主进程 HTTP 401 / 身份失效 403 事件立即撤销页面；普通功能 403 只在该功能提示。
  useEffect(()=>{
    if(!k?.auth?.onInvalidated)return undefined;
    return k.auth.onInvalidated(result=>resetSession(accountSessionMessage(result?.error,'登录已失效，请重新登录。')));
  },[]);
  const sessionId=session?.user?.id,sessionEpoch=session?.epoch;
  useEffect(()=>{
    if(!sessionId||!k)return undefined;
    let alive=true,busy=false;
    const refresh=async()=>{
      if(busy||!alive)return;
      busy=true;
      try {
        const me=await k.auth.me();
        if(!alive||sessionRef.current?.user?.id!==sessionId||sessionRef.current?.epoch!==sessionEpoch)return;
        if(me?.ok){
          if(!adoptSession(me))resetSession('账号或机构状态已失效，请重新登录。');
        }else if(sessionFailure(me,'/api/auth/me'))resetSession(accountSessionMessage(me?.error,'登录已失效，请重新登录。'));
      }catch{/* 瞬时网络错误不伪装为权限撤销 */}
      finally{busy=false;}
    };
    refreshSessionRef.current=refresh;
    const timer=setInterval(refresh,15000);
    window.addEventListener('focus',refresh);
    return()=>{alive=false;if(refreshSessionRef.current===refresh)refreshSessionRef.current=null;clearInterval(timer);window.removeEventListener('focus',refresh);};
  },[sessionId,sessionEpoch]);

  // 网关状态轮询：底部状态栏与关于弹窗显示真实 Hermes Agent 状态
  useEffect(() => {
    if (!sessionId || !access.ai || !k) return undefined;
    let alive = true;
    const tick = async () => { try { const s = await k.engine.status(); if (alive) setEngine(s); } catch { /* 主进程重启中 */ } };
    tick();
    const timer = setInterval(tick, 1500);
    return () => { alive = false; clearInterval(timer); };
  }, [sessionId,access.ai]);

  // 运行环境/网关实时事件：进度条来自主进程真实下载与校验事件，而不是前端假进度。
  useEffect(() => {
    if (!k?.engine?.onEvent) return undefined;
    return k.engine.onEvent((evt) => {
      if (!evt) return;
      if (evt.type === 'bootstrap') {
        setEngine((prev) => {
          if (evt.state === 'ready') {
            // 运行环境就绪后紧接着是 Hermes 网关启动；若当前已是 ready 则保持 ready。
            if (prev?.ready && prev?.state === 'ready') return { ...prev, bootstrap: evt };
            return { ...(prev || {}), state: 'starting', stage: '正在启动 Hermes Agent…', ready: false, error: null, bootstrap: evt };
          }
          return { ...(prev || {}), state: evt.state === 'error' ? 'error' : 'starting', stage: evt.stage, error: evt.error || null, bootstrap: evt };
        });
      } else if (evt.type === 'gateway') {
        const { type: _gatewayType, ...payload } = evt;
        setEngine((prev) => ({
          ...(prev || {}), ...payload, state: evt.state, stage: evt.stage, error: evt.error || null,
          version: evt.version || prev?.version || '0.18.21', model: evt.model || prev?.model || 'kaka-local',
          ready: evt.state === 'ready', bootstrap: prev?.bootstrap || null,
        }));
      }
    });
  }, []);

  useEffect(() => {
    if (!sessionId || !access.workspace) return undefined;
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'n') { e.preventDefault(); setPage('workspace'); setNewSessionNonce((v) => v + 1); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sessionId,access.workspace]);

  function notify(message, type = 'info') {
    setToast({ message, type, id: Date.now() });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4200);
  }

  async function createClassroomWork({meetingId,draft,title}={}) {
    const before=sessionRef.current;
    const a=desktopAccess(before);
    if(!a.studentClassroom||!a.workspace)throw new Error('当前账号没有课堂创作权限。');
    const id=Number(meetingId);
    if(!Number.isSafeInteger(id)||id<1)throw new Error('课堂编号无效，请重新加入。');
    const created=await k.projects.create({title,meetingId:id,expectedEpoch:before.epoch??undefined});
    const after=sessionRef.current;
    if(!after||after.user?.id!==before.user?.id||after.org?.id!==before.org?.id||after.epoch!==before.epoch)throw new Error('登录会话已变更，已停止课堂创作。');
    if(!created?.meta?.id)throw new Error('未能创建课堂作品，请刷新课堂状态。');
    setOpenRequest({id:created.meta.id,nonce:Date.now(),draft:typeof draft==='string'?draft:''});
    setPage('workspace');
    return created;
  }

  async function logout() {
    if (!window.confirm('退出当前账号吗？本机上的作品不会丢失，下次登录还能继续。')) return;
    resetSession();
    await k.auth.logout().catch(() => {});
  }

  function openAbout() {setAboutOpen(true);setUserMenuOpen(false);}
  async function restartEngine() {
    try { await k.engine.restart(); setEngine({ state: 'starting', stage: '正在重新启动' }); notify('正在重新启动 Hermes Agent…', 'info'); } catch (e) { notify('重启失败：' + e.message, 'error'); }
  }

  if (booting) return <div className="boot-screen"><div className="boot-glow" /><BrandMark size={64} /><h1>{brand.product_name}</h1><p><span className="spinner" /> 正在唤醒 Hermes Agent 与你的创意工作台…</p></div>;
  if (fatal) return <div className="boot-screen"><div className="boot-emoji">🛠️</div><h1>启动没有成功</h1><p>{fatal}</p></div>;
  if (!session) return <><LoginScreen info={info} notice={authNotice} onLogged={async (r) => { if(!adoptSession(r,{login:true})){resetSession('未能确认当前账号权限，请重新登录。');return;} if(desktopAccess(sessionRef.current).ai){try { const s=await k.engine.status();if(s)setEngine(s); }catch{/* tick will refresh */}} }} />{!authNotice&&<RuntimeSplash engine={engine} onRetry={restartEngine} />}</>;

  const user = session.user || {};
  if(access.platform || firstPage(access)==='unavailable') return <div className="boot-screen"><div className="boot-glow"/><BrandMark size={64}/><h1>{access.platform?'请使用平台管理后台':'当前账号暂未开通桌面功能'}</h1><p>{access.platform?'平台管理员负责机构及平台管理，不使用机构账号的创作空间。请在浏览器打开管理后台。':'请联系机构管理员确认账号权限。'}</p>{access.platform&&<p className="mono">{(info?.apiBase||'').replace(/\/$/,'')}/admin/</p>}<button type="button" className="km-btn primary" onClick={logout}>退出登录</button></div>;
  const roleLabel = ROLE_LABEL[user.role] || '创客';
  const engineState = engine?.state || (info?.engineOnline ? 'ready' : 'starting');
  const modelUnavailable=engine?.modelUnavailable===true;
  const engineText = modelUnavailable?'所选模型不可用':engineState === 'ready' ? '网关就绪' : engineState === 'error' ? '网关未就绪' : engineState === 'stopping' ? '网关停止中' : '网关启动中…';
  const engineVersion = engine?.version || '—';
  const modelLabel = modelUnavailable?(engine?.modelLabel||'所选模型（不可用）'):isCloudModel(engine) ? `${providerLabel(engine)} · ${engine.upstreamModel || engine.model || ''}` : 'kaka-local（本地演示模型）';
  const modeLabel = modelUnavailable?'未启动替代模型，需主动重新选择':isCloudModel(engine) ? `本机 Hermes Agent · ${providerLabel(engine)} 云端网关` : '本机 Hermes Agent · 离线演示';
  const recent = access.workspace && Array.isArray(projects) ? projects.slice(0, 6) : [];
  const activePage=access[page]===true?page:firstPage(access);

  return (
    <div className="km-app">
      <div className="km-mainrow">
        <aside className="km-sidebar">
          <div className="km-brand">
            <div className="km-brand-mascot"><Mascot size={58} /></div>
            <div className="km-brand-copy"><div className="km-brand-name">{brand.product_name}</div><div className="km-brand-slogan">跟{brand.persona}一起做出游戏和动画</div></div>
          </div>
          <div className="km-sidebar-scroll">
            <div className="km-hi">Hi，{user.name || '小创客'}！一起创作吧！</div>
            {access.privacyRequests&&<button type="button" data-testid="privacy-request-entry" className={'km-side-link'+(activePage==='privacyRequests'?' active':'')} onClick={()=>{setPage('privacyRequests');setUserMenuOpen(false);}}><Icon name="lock" size={17}/><span>个人隐私与数据</span></button>}
            {access.safetyReports&&<button type="button" className={'km-side-link safety-entry'+(activePage==='safetyReports'?' active':'')} data-testid="safety-report-entry" onClick={()=>{setPage('safetyReports');setUserMenuOpen(false);}}><Icon name="lock" size={17}/><span>{user.role==='teacher'?'教学反馈处理':'安全反馈'}</span></button>}
            {user.role==='student'&&<StudentProtectionStatus session={session} onRefresh={()=>refreshSessionRef.current?.()}/>}
            {info?.legacy_projects_pending&&access.workspace&&<div role="status" className="km-hi" title="历史共同目录保留，需获得明确授权后才可迁移到账号">历史本机作品待授权迁移，原文件未动。</div>}

            <nav className="km-sidenav" aria-label="主导航">
              {access.workspace&&<button type="button" className="km-side-new" onClick={() => { setPage('workspace'); setNewSessionNonce((v) => v + 1); setUserMenuOpen(false); }} title="新建会话（⌘N）">
                <span className="km-side-new-label"><Icon name="edit" size={17} />新建会话</span>
                <span className="km-shortcut"><kbd>⌘</kbd><kbd>N</kbd></span>
              </button>}
              {NAV.filter(n=>access[n.key]).map((n) => (
                <button type="button" key={n.key} className={`km-side-link ${activePage === n.key ? 'active' : ''}`} onClick={() => { setPage(n.key); setUserMenuOpen(false); }}>
                  <Icon name={n.icon} size={18} /><span>{n.label}</span>
                </button>
              ))}
            </nav>

            {recent.length > 0 && (
              <div className="km-recent">
                <div className="km-recent-title">最近创作 <span>{recent.length}</span></div>
                <div className="km-recent-list">
                  {recent.map((p) => {
                    const m = p.meta || p;
                    const active = activePage === 'workspace' && currentId === m.id;
                    return (
                      <button type="button" key={m.id} className={`km-recent-item ${active ? 'active' : ''}`} title={m.title} onClick={() => { setPage('workspace'); setOpenRequest({ id: m.id, nonce: Date.now() }); setUserMenuOpen(false); }}>
                        <span className={`km-recent-dot ${m.cloudStatus || 'local'}`} /><span className="km-recent-name">{m.title || '新会话'}</span>{m.cloudWorkId ? <Icon name="cloud" size={12} /> : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <div className="km-side-spacer" />

          <div className="km-userbar">
            <div className="km-user-avatar">{(user.name || brand.short_name).slice(0, 1)}</div>
            <div className="km-user-copy"><b>{user.name || '小创客'}</b><small>{roleLabel}{session.org?.name ? ` · ${session.org.name}` : ''}</small></div>
            <button type="button" className={`km-more-btn ${userMenuOpen ? 'open' : ''}`} title="账号与设置" aria-label="账号与设置" onClick={() => setUserMenuOpen((v) => !v)}><Icon name="dots" size={18} /></button>
            {userMenuOpen && (
              <div className="km-user-menu">
                {!access.classroomOnly&&<button type="button" onClick={()=>{setUserMenuOpen(false);setAccountSecurityOpen(true);}}><Icon name="lock" size={15}/>账号安全</button>}
                <button type="button" onClick={openAbout}><Icon name="info" size={15} />关于与更新</button>
                <button type="button" onClick={logout}><Icon name="logout" size={15} />退出登录</button>
              </div>
            )}
          </div>
        </aside>

        <main className="km-body">
          {access.workspace&&<div className="km-workspace-holder" style={{display:activePage==='workspace'?'flex':'none'}}>
            <Workspace key={String(sessionId)+':'+String(sessionEpoch)} platform={info?.platform||null} session={session} access={access} user={user} notify={notify} engine={engine} onModelChange={setEngine} onOpenCommunity={access.community?()=>setPage('community'):null} onProjectsChange={(list,cid)=>{setProjects(list);setCurrentId(cid);}} newSessionNonce={newSessionNonce} openRequest={openRequest}/>
          </div>}
          {activePage==='privacyRequests'&&access.privacyRequests&&<div className="km-legacy-page"><StudentPrivacy key={`${sessionId}:${sessionEpoch}`} session={session} notify={notify}/></div>}
          {access.safetyReports&&<div className="km-legacy-page" style={{display:activePage==='safetyReports'?'flex':'none'}}><SafetyReports key={`${sessionId}:${sessionEpoch}:${user.role}:${access.classroomOnly}`} session={session} visible={activePage==='safetyReports'} notify={notify}/></div>}
          {activePage==='teacherAssignments'&&access.teacherAssignments&&<div className="km-legacy-page"><TeacherAssignments key={`${sessionId}:${sessionEpoch}`} session={session} notify={notify}/></div>}
          {activePage==='studentAssignments'&&access.studentAssignments&&<div className="km-legacy-page"><StudentAssignments key={`${sessionId}:${sessionEpoch}`} session={session} notify={notify} onGoWorkspace={access.workspace?()=>setPage('workspace'):null}/></div>}
          {activePage==='academic'&&access.academic&&<div className="km-legacy-page"><Academic key={`${sessionId}:${sessionEpoch}`} session={session} notify={notify}/></div>}
          {activePage==='studentClassroom'&&access.studentClassroom&&<div className="km-legacy-page"><StudentClassroom key={`${sessionId}:${sessionEpoch}`} session={session} notify={notify} onCreateClassroomWork={access.workspace?createClassroomWork:null}/></div>}
          {activePage==='teacherPrep'&&access.teacherPrep&&<div className="km-legacy-page"><TeacherPrep key={`${sessionId}:${sessionEpoch}`} session={session} notify={notify} onOpenClassroom={access.teacherClassroom?(selection)=>{setClassroomSelection({...selection,nonce:Date.now()});setPage('teacherClassroom');}:null}/></div>}
          {activePage==='teacherClassroom'&&access.teacherClassroom&&<div className="km-legacy-page"><TeacherClassroom key={`${sessionId}:${sessionEpoch}:${classroomSelection?.nonce||0}`} session={session} notify={notify} initialSelection={classroomSelection}/></div>}
          {activePage==='community'&&access.community&&<div className="km-legacy-page"><Community notify={notify} canCreate={access.workspace}/></div>}
          {activePage==='hackathon'&&access.hackathon&&<div className="km-legacy-page"><Hackathon notify={notify} session={session} access={access} onGoWorkspace={access.workspace?()=>setPage('workspace'):null}/></div>}
          {activePage==='courses'&&access.courses&&<div className="km-legacy-page"><Courses session={session} onGoWorkspace={access.workspace?()=>setPage('workspace'):null}/></div>}
        </main>
      </div>

      <footer className="km-statusbar">
        <div className="km-status-left">
          {access.ai?<button type="button" className={`km-gateway ${engineState}`} onClick={() => { if (engineState === 'error') restartEngine(); }} title={engine?.error || engine?.stage || 'Hermes Agent 网关状态'}>
            {modelUnavailable?<Icon name="alert" size={12}/>:engineState === 'ready' ? <span className="km-pulse-ready" /> : engineState === 'error' ? <Icon name="alert" size={12} /> : <span className="km-spin tiny" />}
            <span>{engineText}</span>
            {!modelUnavailable&&engineState === 'error' && <small>点此重试</small>}
          </button>:<span className="km-status-item"><Icon name="lock" size={13}/>AI 创作未开通</span>}
          <span className="km-status-item"><Icon name="shield" size={13} />代理</span>
          <span className="km-status-item"><Icon name="clock" size={13} />排程</span>
          {access.ai && engineState === 'starting' && engine?.stage && <span className="km-status-stage">{engine.stage}…</span>}
          {access.ai && engineState === 'ready' && <span className={`km-status-item km-status-model ${isCloudModel(engine) ? 'is-real' : ''}`}><Icon name="cpu" size={13} />{isCloudModel(engine) ? `${providerLabel(engine)} · ${engine.upstreamModel || engine.model || ''}` : 'kaka-local 演示'}</span>}
        </div>
        <div className="km-status-right">
          <span>#{PAGE_META[activePage] || '创意工坊'}</span>
          <span>v{info?.version || '1.4.0'}</span>
          <span className="km-engine-version">AI引擎 v{engineVersion} <em>({info?.engineCommit || '73ebbb3'})</em></span>
        </div>
      </footer>

      {toast && (
        <div className={`toast ${toast.type}`} key={toast.id} role="status">
          <span className="toast-icon"><Icon name={toast.type === 'error' ? 'alert' : toast.type === 'success' ? 'check' : 'sparkles'} size={16} /></span>
          <span>{toast.message}</span>
        </div>
      )}

      {accountSecurityOpen&&<div className="modal-overlay"><div className="about-modal" role="dialog" aria-modal="true" aria-label="账号安全"><h3>账号安全</h3><AccountSecurityForm key={session.epoch+':'+session.user.id} session={session} onCancel={()=>setAccountSecurityOpen(false)} onResult={res=>{if(res.requires_relogin)resetSession('安全操作已完成，请重新登录。');}}/></div></div>}
      {aboutOpen && (
        <div className="modal-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setAboutOpen(false); }}>
          <div className="about-modal" role="dialog" aria-modal="true" aria-label={'关于'+brand.product_name}>
            <div className="about-head">
              <BrandMark size={46} />
              <div><h3>{brand.product_name} <small>{brand.name_en}</small></h3><p>孩子们的 AI 创意工作台 · 把点子变成会跑的作品</p></div>
              <button type="button" className="icon-btn round" onClick={() => setAboutOpen(false)} aria-label="关闭"><span style={{ fontSize: 18, lineHeight: 1 }}>×</span></button>
            </div>
            <div className="about-grid">
              <div><small>桌面应用版本</small><b>v{info?.version || '1.4.0'}</b></div>
              <div><small>AI 引擎</small><b>Hermes Agent v{engineVersion} <span className="mono">({info?.engineCommit || '73ebbb3'})</span></b></div>
              <div><small>智能体运行时</small><b>上游 hermes-agent · {modelUnavailable?'所选模型不可用':engineState === 'ready' ? '网关就绪' : engineState === 'error' ? '未就绪' : '启动中'}</b></div>
              <div><small>当前模型</small><b>{modelLabel}</b></div>
              <div><small>运行模式</small><b>{modeLabel}</b></div>
              <div><small>云端服务地址</small><b className="mono">{info?.apiBase}</b></div>
              <div className="span2"><small>当前账号</small><b>{user.name} · {roleLabel}{session.org?.name ? ` · ${session.org.name}` : ''}</b></div>
              <div className="span2"><small>当前账号专属本机作品目录</small><b className="mono path">{info?.paths?.projects || '—'}</b>{info?.legacy_projects_pending&&<small>历史共同目录已原样保留，须经授权确认归属后另行迁移。</small>}</div>
            </div>
            <div className="about-engine-note">
              <b><Icon name="cpu" size={14} /> 本机引擎如何工作</b>
              <p>每次启动时，Electron 主进程先检查本机运行环境，缺失或损坏会自动从{brand.short_name}镜像下载并校验；随后启动上游 <span className="mono">hermes-agent</span> WebSocket 网关，通过 JSON-RPC 创建会话、提交提示词、接收流式事件。模型决策与文件写入由 Hermes Agent 的运行时和工具执行。{modelUnavailable?<>所选模型暂不可用。不会切换到其他模型，请在工坊主动重新选择可用模型。</>:isCloudModel(engine) ? <>当前经{brand.short_name}云端网关调用 {providerLabel(engine)} 的 <span className="mono">{engine.upstreamModel || engine.model}</span>，API Key 只保存在云端，不会下发到本机页面或写入 Hermes 配置。</> : <>当前尚未启用真实模型，接的是 <span className="mono">kaka-local</span> 本地演示模型（不是在线大模型，不联网）。平台管理员可在管理后台填写云模型 API Key 后启用。</>}</p>
            </div>
            <SignedUpdatePanel key={String(sessionId)+':'+String(sessionEpoch)}/>
            <div className="about-foot">
              {access.workspace&&<button type="button" className="ghost-btn" onClick={async()=>{try{const r=await k.app.openProjectsDir();notify(r?.ok?'已打开当前账号专属作品文件夹':(r?.error||'无法打开作品文件夹'),r?.ok?'info':'error');}catch(e){notify(e.message||'无法打开作品文件夹','error');}}}><Icon name="folder" size={15}/>打开作品文件夹</button>}
              <span>仅站内社区 · 不提供对外分享站 · © 2026 {brand.name_en}</span>
            </div>
          </div>
        </div>
      )}

      {access.ai && !aboutOpen && activePage!=='safetyReports' && activePage!=='privacyRequests' && <RuntimeSplash engine={engine} onRetry={restartEngine} onSafetyReport={access.safetyReports?()=>setPage('safetyReports'):undefined} />}
    </div>
  );
}
