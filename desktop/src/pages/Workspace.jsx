import React, { useEffect, useRef, useState } from 'react';
import { Icon } from '../components/Icons.jsx';
import Mascot from '../components/Mascot.jsx';
import { cloudRequest, k } from '../cloud.js';

const GREETING_PROMPTS = [
  { text: '帮我做一个贪吃蛇', prompt: '做一个贪吃蛇大冒险游戏，名字叫「贪吃蛇大冒险」' },
  { text: '让屏幕上飘雪花', prompt: '让屏幕上飘雪花，名字叫「冬日雪花秀」' },
  { text: '画一只彩色小猫', prompt: '画一只彩色小猫，名字叫「彩色小猫」' },
];
const QUICK = [
  { icon: '🐍', title: '贪吃蛇大冒险', prompt: '做一个贪吃蛇大冒险游戏，名字叫「贪吃蛇大冒险」' },
  { icon: '🌟', title: '接星星小游戏', prompt: '做一个接星星的小游戏，名字叫「星星收集小游戏」' },
  { icon: '🎨', title: '我的像素画板', prompt: '做一个可以在上面画画的像素画板，名字叫「我的像素画板」' },
  { icon: '🎆', title: '烟花许愿夜', prompt: '做一个浪漫的烟花许愿夜，名字叫「烟花许愿夜」' },
  { icon: '❄️', title: '冬日雪花秀', prompt: '让屏幕上飘雪花，名字叫「冬日雪花秀」' },
  { icon: '🐱', title: '彩色小猫', prompt: '画一只彩色小猫，名字叫「彩色小猫」' },
];
const DEFAULT_TITLES = ['我的第一个创意作品', '我的新创意', '新会话', '未命名作品'];
const STATUS_META = { local: 'local', synced: 'synced', published: 'published', taken_down: 'taken', unknown_error: 'taken' };

export default function Workspace({ user, notify, engine, onModelChange, onOpenCommunity, onProjectsChange, newSessionNonce = 0, openRequest = null }) {
  const [projects, setProjects] = useState([]);
  const [currentId, setCurrentId] = useState(null);
  const [project, setProject] = useState(null);
  const [loading, setLoading] = useState(true);
  const [opening, setOpening] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [draft, setDraft] = useState('');
  const [running, setRunning] = useState(null);
  const [statusText, setStatusText] = useState('');
  const [toolInfo, setToolInfo] = useState(null);
  const [liveText, setLiveText] = useState('');
  const [stage, setStage] = useState('chat');
  const [code, setCode] = useState('');
  const [codeDirty, setCodeDirty] = useState(false);
  const [codeStale, setCodeStale] = useState(false);
  const [codeError, setCodeError] = useState('');
  const [savingCode, setSavingCode] = useState(false);
  const [previewVersion, setPreviewVersion] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [selectedFile, setSelectedFile] = useState(null);
  const [plusOpen, setPlusOpen] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const [switchingModel, setSwitchingModel] = useState(false);
  const [materialsOpen, setMaterialsOpen] = useState(false);

  const projectRef = useRef(null);
  const currentIdRef = useRef(null);
  const runningRef = useRef(null);
  const liveRef = useRef('');
  const codeDirtyRef = useRef(false);
  const handleEventRef = useRef(null);
  const openSeqRef = useRef(0);
  const endRef = useRef(null);
  const textareaRef = useRef(null);
  const rightScrollRef = useRef(null);
  const prevNewNonce = useRef(newSessionNonce);
  const prevOpenNonce = useRef(0);
  const mountedRef = useRef(true);
  const modelOptions = Array.isArray(engine?.models) && engine.models.length ? engine.models : [{ id: 'kaka-local', label: 'kaka-local · 本地离线演示', provider: 'local', demo: true, description: '本地离线规则演示模型：不联网、不调用 DeepSeek、不消耗外部 API' }];
  const activeModelId = engine?.model || 'kaka-local';
  const activeModel = modelOptions.find((m) => m.id === activeModelId) || modelOptions[0];
  const activeIsDemo = activeModel.demo || activeModel.provider === 'local';
  const modelShort = activeIsDemo ? 'kaka-local' : (activeModel.upstream_model || activeModelId);
  const modelFooter = activeIsDemo ? 'kaka-local 本地演示模型 · 不联网，不调用外部 API' : `${modelShort} · 经咔咔云端网关调用，按 token 结算机构积分`;

  function setCurrentProject(next) { projectRef.current = next; setProject(next); }
  function setLiveAssistantText(text) { liveRef.current = text; setLiveText(text); }

  useEffect(() => {
    const off = k.engine.onEvent((evt) => { if (handleEventRef.current) handleEventRef.current(evt); });
    return off;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const run = runningRef.current;
      runningRef.current = null;
      k.engine.cancel({ taskId: run?.taskId }).catch(() => {});
    };
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        let list = await k.projects.list();
        if (!list.length) { await k.projects.create({ title: '新会话' }); list = await k.projects.list(); }
        if (!alive) return;
        setProjects(list);
        await openProject(list[0].id, true);
      } catch (e) { if (alive) setLoadError(e.message || '本地工作区加载失败'); }
      finally { if (alive) setLoading(false); }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    onProjectsChange?.(projects, currentId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projects, currentId]);

  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }); }, [project?.messages?.length, liveText, statusText, running?.projectId, stage]);

  useEffect(() => {
    if (stage !== 'code' || !project) return undefined;
    if (codeDirty) return undefined;
    let alive = true;
    const pid = project.meta.id;
    k.projects.read({ id: pid, path: 'index.html' })
      .then((r) => { if (alive && projectRef.current?.meta.id === pid) { setCode(r.content || ''); codeDirtyRef.current = false; setCodeDirty(false); setCodeStale(false); setCodeError(''); } })
      .catch(() => { if (alive) { setCode(''); setCodeError('还没有 index.html，先告诉阿飞你想做什么吧。'); } });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, project?.meta.id, previewVersion]);

  // 左侧“新建会话（⌘N）”
  useEffect(() => {
    if (newSessionNonce && newSessionNonce !== prevNewNonce.current) { prevNewNonce.current = newSessionNonce; createNew(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newSessionNonce]);

  // 左侧“最近创作”切换项目
  useEffect(() => {
    if (openRequest?.nonce && openRequest.nonce !== prevOpenNonce.current) {
      prevOpenNonce.current = openRequest.nonce;
      if (openRequest.id && openRequest.id !== currentIdRef.current) openProject(openRequest.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequest?.nonce]);

  async function refreshProjectList() { const list = await k.projects.list(); if (mountedRef.current) setProjects(list); return list; }

  function commitAssistant(projectId, content, extra = {}) {
    const msg = { role: 'assistant', content, at: new Date().toISOString(), ...extra };
    const cur = projectRef.current;
    if (cur && cur.meta.id === projectId) {
      const next = { ...cur, messages: [...cur.messages, msg] };
      setCurrentProject(next);
      k.projects.saveMessages({ id: projectId, messages: next.messages }).catch(() => {});
    } else {
      k.projects.get({ id: projectId }).then((p) => k.projects.saveMessages({ id: projectId, messages: [...(p.messages || []), msg] })).catch(() => {});
    }
    return msg;
  }

  async function persistCloud(pid, patch) {
    const updatedMeta = await k.projects.setCloud({ id: pid, ...patch });
    const cur = projectRef.current;
    if (cur && cur.meta.id === pid) setCurrentProject({ ...cur, meta: { ...cur.meta, ...updatedMeta } });
    await refreshProjectList();
    return updatedMeta;
  }

  async function reconcileCloud(meta, pid) {
    try {
      const r = await cloudRequest(`/api/org/cloud/works/${meta.cloudWorkId}`);
      const w = r.data || {};
      if (!w.id) return;
      const statusMap = { draft: 'synced', published: 'published', taken_down: 'taken_down' };
      await persistCloud(pid, {
        cloudWorkId: w.id, cloudRevision: w.current_revision?.number ?? meta.cloudRevision ?? 0,
        cloudPublishedRevision: w.published_revision?.number ?? null, cloudStatus: statusMap[w.status] || 'synced',
      });
    } catch (e) {
      if (e.status === 404) await persistCloud(pid, { cloudWorkId: null, cloudRevision: 0, cloudPublishedRevision: null, cloudStatus: 'local' }).catch(() => {});
    }
  }

  async function stopActive(silent = false) {
    const run = runningRef.current;
    if (!run) return;
    const partial = liveRef.current.trim();
    runningRef.current = null;
    setRunning(null); setStatusText(''); setToolInfo(null); setLiveAssistantText('');
    k.engine.cancel({ taskId: run.taskId }).catch(() => {});
    if (partial) commitAssistant(run.projectId, partial, { interrupted: true, modelLabel: run.modelLabel || modelShort });
    if (!silent) notify('已让阿飞停下来啦，想继续时再告诉我就好', 'info');
  }

  async function switchModel(modelId) {
    if (modelId === activeModelId || switchingModel) { setModelOpen(false); return; }
    if (runningRef.current) { notify('阿飞正在创作作品，请等它完成或先停止，再切换模型。', 'info'); return; }
    setSwitchingModel(true);
    try {
      const res = await k.engine.setModel({ modelId });
      if (!res?.ok) { notify(res?.error || '切换模型失败，请稍后重试。', 'error'); return; }
      setModelOpen(false);
      notify(`已切换到 ${res.modelLabel || modelId}，Hermes 正在重新连接…`, 'success');
      try { const s = await k.engine.status(); if (s) onModelChange?.(s); } catch { /* 状态轮询会继续更新 */ }
    } catch (e) { notify('切换模型失败：' + (e.message || '本机引擎没有响应'), 'error'); }
    finally { setSwitchingModel(false); }
  }

  async function refreshFiles(pid) {
    const files = await k.projects.files({ id: pid });
    const cur = projectRef.current;
    if (cur && cur.meta.id === pid) setCurrentProject({ ...cur, files });
    return files;
  }

  async function refreshAfterEngineFile(pid, path, showToast = false) {
    try {
      await refreshFiles(pid);
      if (pid === currentIdRef.current) {
        setPreviewVersion((v) => v + 1);
        if (path === 'index.html') { setSelectedFile('index.html'); if (codeDirtyRef.current) setCodeStale(true); }
      }
      if (showToast) notify(`阿飞刚刚写入了 ${path}`, 'success');
    } catch { /* ignore */ }
  }

  async function openProject(id, initial = false) {
    if (runningRef.current) await stopActive(true);
    const seq = ++openSeqRef.current;
    currentIdRef.current = id;
    setCurrentId(id); setOpening(true); setLoadError('');
    try {
      const data = await k.projects.get({ id });
      if (seq !== openSeqRef.current) return;
      if (!data.meta) throw new Error('项目不存在');
      data.messages = Array.isArray(data.messages) ? data.messages : [];
      data.files = Array.isArray(data.files) ? data.files : [];
      setCurrentProject(data);
      setStage('chat'); setDraft(''); setSelectedFile(data.files.some((f) => f.path === 'index.html') ? 'index.html' : (data.files[0]?.path || null));
      setCode(''); setCodeDirty(false); codeDirtyRef.current = false; setCodeStale(false); setCodeError(''); setPreviewVersion((v) => v + 1);
      setPlusOpen(false); setModelOpen(false);
      if (data.meta.cloudWorkId) reconcileCloud(data.meta, id);
    } catch (e) {
      if (seq === openSeqRef.current) { setLoadError(e.message || '项目加载失败'); setCurrentProject(null); }
    } finally { if (seq === openSeqRef.current) setOpening(false); if (initial) setLoading(false); }
  }

  handleEventRef.current = (evt) => {
    const run = runningRef.current;
    if (!evt || !run || evt.projectId !== run.projectId) return;
    if (evt.task && run.taskId && evt.task !== run.taskId) return;
    if (evt.task && !run.taskId) { run.taskId = evt.task; if (evt.sessionId) run.sessionId = evt.sessionId; setRunning({ projectId: run.projectId, taskId: run.taskId }); }
    if (evt.type === 'started') { return; }
    if (evt.type === 'status') { setStatusText(evt.text || ''); return; }
    if (evt.type === 'tool') { setToolInfo({ phase: evt.phase || '', name: evt.name || 'tool', path: evt.path || null, context: evt.context || '' }); return; }
    if (evt.type === 'chunk') { setLiveAssistantText(liveRef.current + (evt.text || '')); return; }
    if (evt.type === 'file') { setSelectedFile(evt.path || 'index.html'); refreshAfterEngineFile(run.projectId, evt.path || 'index.html').catch(() => {}); return; }
    if (evt.type === 'done') {
      const pid = run.projectId;
      const finalText = String(evt.reply || liveRef.current || '').trim() || '做好啦，去右边看看效果吧！';
      runningRef.current = null;
      setRunning(null); setStatusText(''); setToolInfo(null); setLiveAssistantText('');
      commitAssistant(pid, finalText, { modelLabel: run.modelLabel || modelShort });
      notify('阿飞完成啦，快看看你的新作品吧 ✨', 'success');
      (async () => {
        try { await refreshAfterEngineFile(pid, 'index.html'); await refreshProjectList(); } catch { /* ignore */ }
        const latest = projectRef.current;
        if (latest && latest.meta.id === pid) {
          if (DEFAULT_TITLES.includes(latest.meta.title)) {
            const quoted = String(run.instruction || '').match(/[「“"《]([^」”"》]{1,24})[」”"》]/);
            const newTitle = quoted ? quoted[1].trim() : '';
            if (newTitle) {
              try {
                const newMeta = await k.projects.rename({ id: pid, title: newTitle });
                const after = projectRef.current;
                if (after && after.meta.id === pid) setCurrentProject({ ...after, meta: { ...after.meta, ...newMeta } });
                await refreshProjectList();
              } catch { /* ignore */ }
            }
          }
          if (pid === currentIdRef.current) {
            const hasHtml = (projectRef.current?.files || []).some((f) => f.path === 'index.html');
            if (hasHtml) { setPreviewVersion((v) => v + 1); if (stage !== 'code') setStage('preview'); }
          }
        }
      })();
      return;
    }
    if (evt.type === 'error') {
      const partial = liveRef.current.trim(); const msg = evt.message || '刚才卡了一下，再试一次吧。';
      runningRef.current = null; setRunning(null); setStatusText(''); setToolInfo(null); setLiveAssistantText('');
      commitAssistant(run.projectId, partial ? `${partial}\n\n⚠️ ${msg}` : `⚠️ ${msg}`, { error: true, modelLabel: run.modelLabel || modelShort });
      notify('这次没有完成，看看阿飞说了什么', 'error');
      refreshAfterEngineFile(run.projectId, 'index.html').catch(() => {});
      return;
    }
    if (evt.type === 'cancelled' && runningRef.current === run) {
      const partial = liveRef.current.trim(); runningRef.current = null; setRunning(null); setStatusText(''); setToolInfo(null); setLiveAssistantText('');
      if (partial) commitAssistant(run.projectId, partial, { interrupted: true, modelLabel: run.modelLabel || modelShort });
    }
  };

  async function send(instructionArg) {
    const text = (typeof instructionArg === 'string' ? instructionArg : draft).trim();
    if (!text) return;
    if (runningRef.current) { notify('阿飞正在认真创作中，可以点「停止」或者等一等哦', 'info'); return; }
    const cur = projectRef.current; if (!cur) return;
    const pid = cur.meta.id;
    const userMsg = { role: 'user', content: text, at: new Date().toISOString(), ...(typeof instructionArg === 'string' && text !== draft.trim() ? { suggested: true } : {}) };
    const withUser = { ...cur, messages: [...cur.messages, userMsg] };
    setCurrentProject(withUser);
    k.projects.saveMessages({ id: pid, messages: withUser.messages }).catch(() => {});
    if (typeof instructionArg !== 'string' || instructionArg === draft.trim()) setDraft('');
    const run = { projectId: pid, taskId: null, sessionId: null, instruction: text, modelLabel: modelShort };
    runningRef.current = run; setRunning({ projectId: pid, taskId: null });
    setStatusText('阿飞正在思考…'); setToolInfo(null); setLiveAssistantText(''); setStage('chat'); setPlusOpen(false); setModelOpen(false);
    let res;
    try { res = await k.engine.start({ projectId: pid, instruction: text }); }
    catch (e) { res = { ok: false, error: e.message || '本机 Hermes 引擎没有响应' }; }
    if (runningRef.current !== run) { if (res?.ok && res.taskId) k.engine.cancel({ taskId: res.taskId }).catch(() => {}); return; }
    if (!res || !res.ok) {
      const msg = res?.error || 'Hermes 引擎暂时不可用，请稍后再试。';
      runningRef.current = null; setRunning(null); setStatusText(''); setToolInfo(null);
      commitAssistant(pid, `⚠️ 哎呀，阿飞现在开不了工：${msg}`, { error: true, modelLabel: run.modelLabel || modelShort });
      notify('Hermes 引擎没有成功响应', 'error'); return;
    }
    run.taskId = res.taskId; run.sessionId = res.sessionId || null;
    run.modelLabel = res.mode === 'deepseek' ? `DeepSeek · ${res.upstreamModel || 'deepseek-chat'}` : 'kaka-local';
    setRunning({ projectId: pid, taskId: res.taskId, sessionId: run.sessionId });
  }

  async function createNew() {
    if (runningRef.current) await stopActive(true);
    try {
      const c = await k.projects.create({ title: '新会话' });
      await refreshProjectList();
      await openProject(c.meta.id);
      setStage('chat'); setDraft('');
      setTimeout(() => textareaRef.current?.focus(), 80);
    } catch (e) { notify('创建失败：' + (e.message || '未知错误'), 'error'); }
  }

  async function removeCurrent() {
    const cur = projectRef.current; if (!cur) return;
    const name = cur.meta.title;
    if (!window.confirm(`把《${name}》移到回收站吗？\n（本机项目会移走；已经同步到云端的版本不会被删除）`)) return;
    if (runningRef.current?.projectId === cur.meta.id) await stopActive(true);
    try {
      await k.projects.delete({ id: cur.meta.id });
      let list = await refreshProjectList();
      if (!list.length) { await k.projects.create({ title: '新会话' }); list = await refreshProjectList(); }
      notify(`《${name}》已移到回收站`, 'info');
      await openProject(list[0].id);
    } catch (e) { notify('删除失败：' + (e.message || '未知错误'), 'error'); }
  }

  async function syncToCloud() {
    if (syncing) return;
    const cur = projectRef.current; if (!cur) return;
    if (runningRef.current) { notify('等阿飞写完再同步吧，或者先点「停止」', 'info'); return; }
    if (cur.meta.cloudStatus === 'taken_down') { notify('这个作品已被平台下架，暂时不能同步', 'error'); return; }
    if (!(cur.files || []).some((f) => f.path === 'index.html')) { notify('还没有作品文件，先和阿飞一起做一个吧', 'info'); return; }
    setSyncing(true);
    try {
      const snapshot = await k.projects.readSnapshot({ id: cur.meta.id });
      if (!snapshot.some((f) => f.path === 'index.html')) throw new Error('没有找到 index.html');
      const title = cur.meta.title || '我的创意作品';
      const worksRes = await cloudRequest('/api/org/cloud/works', { method: 'POST', body: { project_id: cur.meta.id, title, kind: 'web', ...(cur.meta.cloudWorkId ? {} : { description: '在咔咔创客里和阿飞一起完成的创意网页作品。' }) } });
      const workId = worksRes.data.id;
      const revRes = await cloudRequest(`/api/org/cloud/works/${workId}/revisions`, { method: 'POST', body: { files: snapshot.map((f) => ({ path: f.path, content: f.content, encoding: 'utf8' })), note: `来自本机项目《${cur.meta.title}》` } });
      const number = revRes.revision?.number ?? revRes.data?.current_revision?.number ?? 0;
      const statusMap = { draft: 'synced', published: 'published', taken_down: 'taken_down' };
      await persistCloud(cur.meta.id, { cloudWorkId: workId, cloudRevision: number, cloudPublishedRevision: revRes.data?.published_revision?.number ?? null, cloudStatus: statusMap[revRes.data?.status] || 'synced' });
      notify(`已同步到云端：版本 r${number}（同步不等于发布哦）`, 'success');
    } catch (e) {
      if (e.code === 'work_taken_down') await persistCloud(cur.meta.id, { cloudStatus: 'taken_down' }).catch(() => {});
      notify(`同步失败：${e.message}`, 'error');
    } finally { setSyncing(false); }
  }

  async function publish() {
    const cur = projectRef.current; if (!cur || publishing) return;
    if (!cur.meta.cloudWorkId || !cur.meta.cloudRevision) { notify('先点「同步到云端」，再把云端版本发布到社区', 'info'); return; }
    if (runningRef.current) { notify('阿飞还在写，等完成后再发布吧', 'info'); return; }
    setPublishing(true);
    try {
      const r = await cloudRequest(`/api/org/cloud/works/${cur.meta.cloudWorkId}/publish`, { method: 'POST', body: {} });
      const pubNo = r.data?.published_revision?.number ?? cur.meta.cloudRevision;
      await persistCloud(cur.meta.id, { cloudStatus: 'published', cloudPublishedRevision: pubNo, cloudRevision: r.data?.current_revision?.number ?? cur.meta.cloudRevision });
      notify(`已发布到机构作品社区（r${pubNo}）🎉`, 'success');
    } catch (e) {
      if (e.code === 'work_taken_down') await persistCloud(cur.meta.id, { cloudStatus: 'taken_down' }).catch(() => {});
      notify(`发布失败：${e.message}`, 'error');
    } finally { setPublishing(false); }
  }

  async function unpublish() {
    const cur = projectRef.current; if (!cur || publishing) return;
    if (!window.confirm('把这个作品从社区收回来吗？\n收回后同学们就看不到了，云端保存的版本仍会保留。')) return;
    setPublishing(true);
    try {
      await cloudRequest(`/api/org/cloud/works/${cur.meta.cloudWorkId}/unpublish`, { method: 'POST', body: {} });
      await persistCloud(cur.meta.id, { cloudStatus: 'synced', cloudPublishedRevision: null });
      notify('已从社区撤回，现在只有云端草稿啦', 'success');
    } catch (e) { notify(`撤回失败：${e.message}`, 'error'); }
    finally { setPublishing(false); }
  }

  async function saveCode() {
    const cur = projectRef.current; if (!cur || savingCode) return;
    setSavingCode(true);
    try {
      await k.projects.write({ id: cur.meta.id, path: 'index.html', content: code });
      codeDirtyRef.current = false; setCodeDirty(false); setCodeStale(false); setCodeError('');
      setPreviewVersion((v) => v + 1); await refreshAfterEngineFile(cur.meta.id, 'index.html');
      notify('代码已保存，右边预览已刷新 ✨', 'success');
    } catch (e) { setCodeError(e.message || '保存失败'); notify('保存失败：' + (e.message || '未知错误'), 'error'); }
    finally { setSavingCode(false); }
  }

  async function newTextFile() {
    const cur = projectRef.current; if (!cur) return;
    try {
      let name = `随手记-${(cur.files || []).length + 1}.txt`; let i = 1;
      while ((cur.files || []).some((f) => f.path === name)) { i += 1; name = `随手记-${(cur.files || []).length + i}.txt`; }
      await k.projects.write({ id: cur.meta.id, path: name, content: '我的新想法：\n' });
      await refreshFiles(cur.meta.id); setSelectedFile(name); notify(`已创建 ${name}`, 'success');
    } catch (e) { notify('新建文件失败：' + e.message, 'error'); }
  }
  async function newFolder() {
    const cur = projectRef.current; if (!cur) return;
    try {
      const name = `素材-${Date.now().toString().slice(-4)}`;
      await k.projects.mkdir({ id: cur.meta.id, path: name });
      await refreshProjectList(); notify(`已创建文件夹「${name}」（空文件夹暂不在文件列表显示）`, 'success');
    } catch (e) { notify('新建文件夹失败：' + e.message, 'error'); }
  }

  async function refreshEverything(silent = false) {
    const pid = currentIdRef.current; if (!pid) return;
    try { await refreshAfterEngineFile(pid, 'index.html'); await refreshProjectList(); if (!silent) notify('工作区已刷新', 'info'); }
    catch (e) { if (!silent) notify('刷新失败：' + e.message, 'error'); }
  }

  const meta = project?.meta || {};
  const messages = project?.messages || [];
  const files = project?.files || [];
  const hasIndex = files.some((f) => f.path === 'index.html');
  const runningHere = Boolean(running && running.projectId === currentIdRef.current);
  const cloudStatus = meta.cloudStatus || 'local';
  const curRev = Number(meta.cloudRevision || 0);
  const pubRev = meta.cloudPublishedRevision ?? null;
  const isPublished = cloudStatus === 'published';
  const newerPublished = isPublished && curRev > (pubRev || 0);
  const canPublish = Boolean(meta.cloudWorkId && curRev) && cloudStatus !== 'taken_down' && cloudStatus !== 'unknown_error' && (!isPublished || newerPublished);
  let statusLabel = '仅保存在本机';
  if (cloudStatus === 'synced') statusLabel = curRev ? `已同步云端 · r${curRev}（未发布）` : '已同步云端（未发布）';
  if (isPublished) statusLabel = `已发布到社区 · r${pubRev ?? curRev}${newerPublished ? `（新版本 r${curRev} 待发布）` : ''}`;
  if (cloudStatus === 'taken_down') statusLabel = '平台已下架';
  if (cloudStatus === 'unknown_error') statusLabel = '云端状态异常';
  const workspaceTag = `U-${String(user?.id || '0000').padStart(4, '0')}`;
  const codeLines = code ? code.split('\n').length : 0;
  const toolBusy = toolInfo && ['preparing', 'start', 'progress'].includes(toolInfo.phase);
  const toolLabel = !toolInfo ? '' : toolInfo.phase === 'complete' ? `已写入 ${toolInfo.path || '作品文件'}` : toolInfo.phase === 'start' ? `正在写入 ${toolInfo.path || '作品文件'}…` : '正在准备作品文件…';

  async function copyWorkspaceId() {
    try { await navigator.clipboard.writeText(project?.meta?.id || workspaceTag); notify('工作区编号已复制', 'success'); }
    catch { notify('复制失败，请手动选择编号', 'error'); }
  }
  function scrollToCloud() { rightScrollRef.current?.querySelector('.km-cloud-card')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
  function openMaterials() { setMaterialsOpen(true); }

  return (
    <div className="km-workspace">
      <section className="km-center">
        <div className="km-docbar">
          <div className="km-doc-id">
            <span className="km-doc-name" title={meta.title}>{meta.title || '新会话'}</span>
            {(meta.cloudWorkId || cloudStatus !== 'local') && <span className={`km-cloud-pill ${STATUS_META[cloudStatus] || 'local'}`}><i />{statusLabel}</span>}
            {runningHere && <span className="km-working"><span className="km-spin" />阿飞正在创作</span>}
          </div>
          <div className="km-stage-tabs" role="tablist" aria-label="工作区视图">
            <button type="button" role="tab" aria-selected={stage === 'chat'} className={stage === 'chat' ? 'active' : ''} onClick={() => setStage('chat')}><Icon name="message" size={14} />对话</button>
            <button type="button" role="tab" aria-selected={stage === 'preview'} className={stage === 'preview' ? 'active' : ''} disabled={!hasIndex} onClick={() => setStage('preview')}><Icon name="play" size={13} />预览</button>
            <button type="button" role="tab" aria-selected={stage === 'code'} className={stage === 'code' ? 'active' : ''} disabled={!hasIndex} onClick={() => setStage('code')}><Icon name="code" size={14} />代码</button>
          </div>
        </div>

        <div className="km-stage-wrap">
          {loading ? (
            <div className="km-center-state"><span className="km-spin big" /><h3>正在整理你的创意工作台…</h3></div>
          ) : loadError ? (
            <div className="km-center-state"><Icon name="alert" size={28} /><h3>本地工作区加载失败</h3><p>{loadError}</p><button type="button" className="km-btn" onClick={() => window.location.reload()}>重新加载</button></div>
          ) : opening || !project ? (
            <div className="km-center-state"><span className="km-spin big" /><h3>正在打开作品…</h3></div>
          ) : stage === 'chat' ? (
            <div className="km-chat-stage">
              {messages.length === 0 && !runningHere ? (
                <div className="km-welcome">
                  <div className="km-welcome-glow" />
                  <Mascot size={168} mood="happy" />
                  <h1>准备好创作了吗？</h1>
                  <p className="km-welcome-tip">可以试试：{GREETING_PROMPTS.map((it, i) => (
                    <React.Fragment key={it.text}><button type="button" className="km-inline-suggest" onClick={() => send(it.prompt)}>{`「${it.text}」`}</button>{i < GREETING_PROMPTS.length - 1 ? '、' : '。'}</React.Fragment>
                  ))}</p>
                  <div className="km-welcome-badges"><span><i className="km-dot green" />Hermes Agent 已就绪</span><span>·</span><span>作品只保存在这台电脑</span></div>
                </div>
              ) : (
                <div className="km-chat-scroll" aria-label="与阿飞的对话">
                  <div className="km-chat-inner">
                    {messages.map((m, i) => m.role === 'user' ? (
                      <div className="km-msg user" key={`${m.at || i}-${i}`}><div className="km-bubble user-bubble">{m.content}</div></div>
                    ) : (
                      <div className="km-msg assistant" key={`${m.at || i}-${i}`}>
                        <div className="km-ai-avatar"><Mascot size={34} /></div>
                        <div className="km-ai-body"><div className="km-ai-name">阿飞 <small>{m.modelLabel ? `Hermes Agent · ${m.modelLabel}` : '咔咔创客的创意搭档'}</small></div><div className={`km-bubble ai-bubble ${m.error ? 'is-error' : ''}`}>{m.content}{m.interrupted && <span className="km-interrupted">已停止</span>}</div></div>
                      </div>
                    ))}
                    {runningHere && (
                      <div className="km-msg assistant">
                        <div className="km-ai-avatar"><Mascot size={34} /></div>
                        <div className="km-ai-body">
                          <div className="km-ai-name">阿飞 <small>Hermes Agent · {modelShort}</small></div>
                          {toolBusy && <div className="km-tool-chip"><span className="km-spin" /><Icon name="terminal" size={13} /><span>{toolLabel}</span></div>}
                          <div className="km-bubble ai-bubble streaming">{liveText || statusText || '阿飞正在思考…'}<span className="km-caret" /></div>
                        </div>
                      </div>
                    )}
                    <div ref={endRef} />
                  </div>
                </div>
              )}

              <div className="km-composer-wrap">
                <div className="km-quick-row" aria-label="创作工具">
                  {[['image', '生成图片', '图片'], ['video', '生成视频', '视频'], ['mic', '生成播客', '播客'], ['audio', '生成配音', '配音']].map(([icon, label, kind]) => (
                    <button type="button" key={label} className="km-tool-btn" onClick={() => notify(`当前还没有接入${kind}生成工具；试试让阿飞做网页小作品吧。`, 'info')}><Icon name={icon} size={15} />{label}</button>
                  ))}
                </div>
                <div className={`km-composer ${runningHere ? 'is-running' : ''}`}>
                  {plusOpen && (
                    <div className="km-pop km-plus-pop" role="menu" aria-label="灵感模板">
                      <div className="km-pop-title">想做点什么？选一个灵感</div>
                      {QUICK.map((q) => <button type="button" key={q.title} onClick={() => { setDraft(q.prompt); setPlusOpen(false); setTimeout(() => textareaRef.current?.focus(), 30); }}><span>{q.icon}</span><div><b>{q.title}</b><small>{q.prompt}</small></div></button>)}
                    </div>
                  )}
                  {modelOpen && (
                    <div className="km-pop km-model-pop" role="menu" aria-label="模型">
                      <div className="km-pop-title">Hermes Agent 模型路由</div>
                      {modelOptions.map((m) => {
                        const selected = m.id === activeModelId;
                        return <button type="button" key={m.id} className={selected ? 'active' : ''} disabled={runningHere || switchingModel} onClick={() => switchModel(m.id)}>
                          <span className="km-model-check">{selected && <Icon name="check" size={13} />}</span>
                          <div><b>{m.label || m.id}</b><small>{m.description || (m.demo ? '本地离线演示模型' : 'DeepSeek 真实模型 · 云端代理转发')}</small></div>
                        </button>;
                      })}
                      <div className="km-pop-note">{activeIsDemo ? '当前是离线演示：模型由 kaka-local 提供，Agent 循环、工具执行与会话上下文由真实 Hermes Agent 驱动，不联网。' : '当前由 Hermes Agent 经咔咔云端网关调用 DeepSeek；API Key 保存在云端，不会下发到本机。切换模型会重启本地网关。'}{engine?.modelCatalogError ? ` ${engine.modelCatalogError}` : ''}</div>
                    </div>
                  )}
                  <textarea ref={textareaRef} id="km-prompt" aria-label="跟阿飞说说你想做什么" rows={1} value={draft} placeholder="跟阿飞说说你想做什么" disabled={runningHere}
                    onChange={(e) => { setDraft(e.target.value); const el = e.target; el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, 120) + 'px'; }}
                    onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!runningRef.current) send(); } }}
                  />
                  <div className="km-composer-bar">
                    <button type="button" className="km-plus-btn" title="灵感模板" aria-label="灵感模板" onClick={() => { setPlusOpen((v) => !v); setModelOpen(false); }}><Icon name="plus" size={17} /></button>
                    <span className="km-input-hint">{runningHere ? '阿飞正在用 Hermes 处理…' : 'Enter 发送 · Shift + Enter 换行'}</span>
                    <div className="km-composer-right">
                      <button type="button" className="km-model-btn" aria-label="选择模型" disabled={runningHere || switchingModel} title={runningHere ? '创作进行中，暂时不能切换模型' : '选择 Hermes 使用的模型'} onClick={() => { setModelOpen((v) => !v); setPlusOpen(false); }}><span className={`km-model-dot ${activeIsDemo ? '' : 'is-real'}`} />{switchingModel ? '正在切换…' : modelShort}<Icon name="chevronDown" size={13} /></button>
                      <button type="button" className="km-tool-icon" title="语音输入（演示环境未接入）" aria-label="语音输入" onClick={() => notify('本地演示环境还没有接入语音识别，先用文字告诉我吧。', 'info')}><Icon name="mic" size={16} /></button>
                      {runningHere ? (
                        <button type="button" className="km-send-btn stop" title="停止生成" aria-label="停止生成" onClick={() => stopActive(false)}><Icon name="stop" size={12} fill="currentColor" /></button>
                      ) : (
                        <button type="button" className="km-send-btn" title="发送" aria-label="发送" disabled={!draft.trim()} onClick={() => send()}><Icon name="send" size={16} /></button>
                      )}
                    </div>
                  </div>
                </div>
                <div className="km-composer-foot"><span><i className="km-dot green" />由 Hermes Agent 驱动</span><span>·</span><span>{modelFooter}</span></div>
              </div>
            </div>
          ) : stage === 'preview' ? (
            <div className="km-preview-stage">
              <div className="km-browser-bar">
                <div className="km-traffic"><i /><i /><i /></div>
                <button type="button" className="km-icon-btn" title="刷新预览" aria-label="刷新预览" onClick={() => setPreviewVersion((v) => v + 1)}><Icon name="refresh" size={14} /></button>
                <div className="km-url"><Icon name="lock" size={11} /><span>kaka://{meta.id || 'workspace'}/index.html</span><span className="km-url-ver">?v={previewVersion}</span></div>
                <button type="button" className="km-code-hint" onClick={() => setStage('code')}><Icon name="code" size={13} />编辑代码</button>
              </div>
              {hasIndex ? (
                <iframe key={`${meta.id}-${previewVersion}`} className="km-preview-frame" title="作品实时预览" src={`kaka://${meta.id}/index.html?v=${previewVersion}`} sandbox="allow-scripts allow-same-origin allow-modals allow-forms allow-popups" />
              ) : (
                <div className="km-center-state compact"><Icon name="code" size={30} /><h3>还没有可以预览的作品</h3><p>切回「对话」，告诉阿飞你想做什么吧。</p><button type="button" className="km-btn" onClick={() => setStage('chat')}>回到对话</button></div>
              )}
              <button type="button" className="km-preview-chat-fab" onClick={() => setStage('chat')}><Icon name="message" size={14} />继续和阿飞聊</button>
            </div>
          ) : (
            <div className="km-code-stage">
              <div className="km-code-head">
                <div><Icon name="fileCode" size={15} /><b>index.html</b>{codeDirty && <span className="km-dirty">● 未保存</span>}{codeStale && <span className="km-stale">阿飞刚更新了磁盘文件，保存会覆盖它</span>}</div>
                <div><button type="button" className="km-ghost-btn" onClick={() => { codeDirtyRef.current = false; setCodeDirty(false); setPreviewVersion((v) => v + 1); setStage('preview'); }}>预览</button><button type="button" className="km-btn" disabled={savingCode || !codeDirty} onClick={saveCode}>{savingCode ? '保存中…' : '保存代码'}</button></div>
              </div>
              {codeError && <div className="km-code-error"><Icon name="alert" size={14} />{codeError}</div>}
              <div className="km-code-editor">
                <div className="km-line-numbers" aria-hidden="true">{Array.from({ length: Math.max(codeLines, 1) }).map((_, i) => <span key={i}>{i + 1}</span>)}</div>
                <textarea aria-label="index.html 源码编辑器" spellCheck={false} value={code} onChange={(e) => { setCode(e.target.value); codeDirtyRef.current = true; setCodeDirty(true); }}
                  onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (codeDirtyRef.current) saveCode(); } else if (e.key === 'Tab') { e.preventDefault(); const el = e.target; const s = el.selectionStart, t = el.selectionEnd; const next = code.slice(0, s) + '  ' + code.slice(t); setCode(next); codeDirtyRef.current = true; setCodeDirty(true); setTimeout(() => { el.selectionStart = el.selectionEnd = s + 2; }, 0); } }}
                />
              </div>
              <div className="km-code-foot"><span>HTML · 保存后先刷新预览；同步到云端时需要再次点「同步新版本」</span><span><kbd>⌘</kbd> / <kbd>Ctrl</kbd> + <kbd>S</kbd> 保存</span></div>
            </div>
          )}
        </div>
      </section>

      <aside className="km-right">
        <div className="km-right-head">
          <div className="km-workspace-tag"><span className="hash">#</span>{workspaceTag}</div>
          <div className="km-right-head-actions">
            <button type="button" className="km-icon-btn" title="复制工作区编号" aria-label="复制工作区编号" onClick={copyWorkspaceId}><Icon name="copy" size={15} /></button>
            <button type="button" className="km-icon-btn" title="打开本机作品文件夹" aria-label="打开作品文件夹" onClick={() => k.app.openProjectsDir()}><Icon name="folder" size={16} /></button>
            <button type="button" className="km-icon-btn" title="同步到云端" aria-label="同步到云端" onClick={syncToCloud} disabled={syncing || runningHere || !hasIndex}><Icon name="cloudUp" size={16} /></button>
            <button type="button" className="km-icon-btn" title="刷新文件列表" aria-label="刷新文件列表" onClick={() => refreshEverything(false)}><Icon name="refresh" size={15} /></button>
          </div>
        </div>

        <div className="km-right-scroll" ref={rightScrollRef}>
          <div className="km-files-title"><span><Icon name="folder" size={14} />工作区文件</span><span className="km-count">{files.length}</span></div>
          {files.length === 0 ? (
            <div className="km-empty-folder">
              <div className="km-empty-folder-icon"><Icon name="folder" size={30} /></div>
              <b>空文件夹</b><p>此文件夹为空。</p>
              <div className="km-empty-actions"><button type="button" className="km-mini-btn" onClick={newTextFile}><Icon name="filePlus" size={13} />新建文件</button><button type="button" className="km-mini-btn" onClick={newFolder}><Icon name="folderPlus" size={13} />新建文件夹</button></div>
            </div>
          ) : (
            <>
              <div className="km-file-tree">
                <div className="km-tree-root"><Icon name="chevronDown" size={12} /><Icon name="folder" size={13} />{meta.title || '我的作品'}<span>{files.length} 个文件</span></div>
                {files.map((f) => { const isHtml = /\.(html?|css|js|json|md|txt)$/i.test(f.path); return (
                  <button type="button" key={f.path} className={`km-file-row ${selectedFile === f.path ? 'active' : ''}`} title={f.path} onClick={() => { setSelectedFile(f.path); if (f.path === 'index.html') setStage('preview'); else notify('这个文件已保存在工作区；当前演示编辑器聚焦 index.html。', 'info'); }}>
                    <span className="km-file-icon"><Icon name={isHtml ? 'fileCode' : 'file'} size={15} /></span>
                    <span className="km-file-name">{f.path}</span>
                    {f.path === 'index.html' && <span className="km-file-badge">预览</span>}
                  </button>
                ); })}
              </div>
              <div className="km-new-row"><button type="button" className="km-mini-btn" onClick={newTextFile}><Icon name="filePlus" size={13} />新建文件</button><button type="button" className="km-mini-btn" onClick={newFolder}><Icon name="folderPlus" size={13} />新建文件夹</button></div>
            </>
          )}

          <div className="km-cloud-card">
            <div className="km-cloud-head"><div className="km-cloud-title"><span className={`km-cloud-icon ${STATUS_META[cloudStatus] || 'local'}`}><Icon name="cloud" size={15} /></span><div><b>云空间</b><small>{meta.cloudWorkId ? `云端作品 #${meta.cloudWorkId}` : '还没有同步'}</small></div></div><span className={`km-cloud-pill ${STATUS_META[cloudStatus] || 'local'}`}><i />{statusLabel}</span></div>
            <p className="km-cloud-desc">{cloudStatus === 'local' ? '作品先安心保存在这台电脑。同步到云端 = 做一份云端备份；发布到社区 = 让机构的同学也能试玩。' : isPublished ? (newerPublished ? `社区正在展示 r${pubRev}；本机最新 r${curRev} 还没有发布。同步并发布新版本后，社区才会更新。` : `机构作品社区正在展示 r${pubRev}。新同学打开就能直接试玩这个已发布版本。`) : cloudStatus === 'taken_down' ? '这个作品已被平台下架，暂时不能同步或发布。可以在「作品社区」查看其他作品，或联系机构管理员。' : `云端草稿 r${curRev} 已保存，但还没有发布到社区。只有你、老师和机构管理员能看到。`}</p>
            {cloudStatus === 'taken_down' && <div className="km-cloud-warn"><Icon name="alert" size={14} />平台已下架，暂不能同步/发布</div>}
            <div className="km-cloud-revs"><div><small>本机最新</small><b>{curRev ? `r${curRev}` : '—'}</b></div><div><small>社区展示</small><b>{isPublished && pubRev ? `r${pubRev}` : '未发布'}</b></div><div><small>数据位置</small><b>{isPublished ? '云端 + 本机' : curRev ? '云端 + 本机' : '仅本机'}</b></div></div>
            <div className="km-cloud-actions">
              {canPublish && <button type="button" className="km-btn km-publish-btn" onClick={publish} disabled={publishing || runningHere}><Icon name="rocket" size={14} />{publishing ? '发布中…' : (isPublished ? '发布新版本' : '发布到社区')}</button>}
              {isPublished && <button type="button" className="km-ghost-btn" onClick={unpublish} disabled={publishing || runningHere}><Icon name="lock" size={13} />撤回发布</button>}
              <button type="button" className="km-ghost-btn km-sync-btn" onClick={syncToCloud} disabled={syncing || runningHere || cloudStatus === 'taken_down' || !hasIndex}><Icon name="cloudUp" size={14} />{syncing ? '同步中…' : (meta.cloudWorkId ? '同步新版本' : '同步到云端')}</button>
            </div>
            <div className="km-cloud-foot"><button type="button" className="km-link-btn" onClick={() => onOpenCommunity?.()}><Icon name="community" size={13} />去作品社区看看</button><button type="button" className="km-link-btn danger" onClick={removeCurrent} disabled={runningHere}><Icon name="trash" size={13} />移到回收站</button></div>
          </div>
        </div>

        <div className="km-right-foot">
          <button type="button" onClick={() => refreshEverything(false)}><Icon name="refresh" size={14} />刷新</button>
          <button type="button" onClick={scrollToCloud}><Icon name="cloud" size={15} />云空间</button>
          <button type="button" onClick={openMaterials}><Icon name="layers" size={15} />素材中心</button>
        </div>
      </aside>

      {materialsOpen && (
        <div className="km-modal-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setMaterialsOpen(false); }}>
          <div className="km-materials-modal" role="dialog" aria-modal="true" aria-label="素材中心">
            <div className="km-modal-head"><div><span className="km-modal-ico"><Icon name="layers" size={18} /></span><div><h3>灵感素材中心</h3><p>选一个起点，把想法改成你自己的样子</p></div></div><button type="button" className="km-icon-btn" aria-label="关闭" onClick={() => setMaterialsOpen(false)}><span style={{ fontSize: 20 }}>×</span></button></div>
            <div className="km-material-grid">
              {QUICK.map((q) => <button type="button" key={q.title} className="km-material-card" onClick={() => { setDraft(q.prompt); setMaterialsOpen(false); setStage('chat'); setPlusOpen(false); setTimeout(() => textareaRef.current?.focus(), 60); }}><span className="km-material-emoji">{q.icon}</span><b>{q.title}</b><small>{q.prompt}</small><span className="km-material-use">填入输入框 <Icon name="arrowRight" size={12} /></span></button>)}
            </div>
            <div className="km-modal-foot-note"><Icon name="info" size={13} />这里是随桌面端内置的 6 个演示灵感，不是从网络下载的素材；生成后的作品与代码都保存在你的本机工作区。</div>
          </div>
        </div>
      )}
    </div>
  );
}
