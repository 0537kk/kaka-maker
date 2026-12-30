// 咔咔创客 · 预加载桥：只暴露白名单 IPC，不向页面泄露 Node / token
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('kaka', {
  app: {
    info: invoke('app:info'),
    serverProfileStatus:invoke('app:server-profile-status'),
    importServerProfile:invoke('app:import-server-profile'),
    checkServerProfile:invoke('app:check-server-profile'),
    applyServerProfile:invoke('app:apply-server-profile'),
    updateInfo: invoke('app:update-info'),
    checkUpdate: invoke('app:check-update'),
    openProjectsDir: invoke('app:open-projects-dir'),
  },
  auth: {
    login: invoke('auth:login'),
    continueChallenge:invoke('auth:continue-challenge'),
    cancelChallenge:invoke('auth:cancel-challenge'),
    changePassword:invoke('auth:change-password'),
    revokeSessions:invoke('auth:revoke-sessions'),
    demoStatus:invoke('auth:demo-status'),
    recoveryStatus:invoke('auth:recovery-status'),
    sendResetCode:invoke('auth:send-reset-code'),
    resetPassword:invoke('auth:reset-password'),
    me: invoke('auth:me'),
    logout: invoke('auth:logout'),
    onInvalidated(handler) {
      if(typeof handler!=='function')return ()=>{};
      const listener=(_event,payload)=>{try{handler(payload);}catch{/* 忽略页面回调错误 */}};
      ipcRenderer.on('auth:invalidated',listener);
      return ()=>ipcRenderer.removeListener('auth:invalidated',listener);
    },
  },
  cloud: {
    request: invoke('cloud:request'),
  },
  creativeMaterials:{list:invoke('creative-materials:list'),categories:invoke('creative-materials:categories'),preview:invoke('creative-materials:preview'),download:invoke('creative-materials:download'),import:invoke('creative-materials:import'),cancel:invoke('creative-materials:cancel')},
  courseAssets:{preview:invoke('course-assets:preview'),download:invoke('course-assets:download'),cancel:invoke('course-assets:cancel')},
  projects: {
    list: invoke('projects:list'),
    create: invoke('projects:create'),
    cloudBackups:invoke('projects:cloud-backups'),
    cloudRevisions:invoke('projects:cloud-revisions'),
    restoreCloud:invoke('projects:restore-cloud'),
    exportPortable:invoke('projects:export-portable'),
    importPortable:invoke('projects:import-portable'),
    get: invoke('projects:get'),
    rename: invoke('projects:rename'),
    delete: invoke('projects:delete'),
    files: invoke('projects:files'),
    read: invoke('projects:read'),
    write: invoke('projects:write'),
    saveMedia: invoke('projects:save-media'),
    mkdir: invoke('projects:mkdir'),
    deleteFile: invoke('projects:delete-file'),
    activate:invoke('projects:activate'),
    runFile: invoke('projects:run-file'),
    writeRun: invoke('projects:run-input'),
    stopRun: invoke('projects:stop-run'),
    onRunEvent(handler) {
      if (typeof handler !== 'function') return () => {};
      const listener = (_event, payload) => { try { handler(payload); } catch (e) { console.error('project run event handler error', e); } };
      ipcRenderer.on('project-run:event', listener);
      return () => ipcRenderer.removeListener('project-run:event', listener);
    },
    saveMessages: invoke('projects:saveMessages'),
    setCloud: invoke('projects:setCloud'),
    readSnapshot: invoke('projects:read-snapshot'),
    beginSync:invoke('projects:begin-sync'),endSync:invoke('projects:end-sync'),
  },
  checkpoints:{list:invoke('checkpoints:list'),create:invoke('checkpoints:create'),preview:invoke('checkpoints:preview'),restore:invoke('checkpoints:restore')},
  chats:{current:invoke('chats:current'),list:invoke('chats:list'),read:invoke('chats:read'),startNew:invoke('chats:startNew')},
  mic:{begin:invoke('mic:begin'),end:invoke('mic:end'),onStopped(handler){if(typeof handler!=='function')return ()=>{};const listener=(_event,data)=>handler(data);ipcRenderer.on('mic:stopped',listener);return ()=>ipcRenderer.removeListener('mic:stopped',listener);}},
  referenceMedia:{config:invoke('reference:config'),generate:invoke('reference:generate'),poll:invoke('reference:poll'),save:invoke('reference:save'),discard:invoke('reference:discard')},
  voiceDialogue:{config:invoke('voice-dialogue:config'),turn:invoke('voice-dialogue:turn'),end:invoke('voice-dialogue:end')},
  asr:{config:invoke('asr:config'),transcribe:invoke('asr:transcribe')},
  mediaReview:{request:invoke('media-review:request')},
  agent: { send: invoke('agent:send') },
  sharing: {list:invoke('sharing:list'),request:invoke('sharing:request'),preview:invoke('sharing:preview'),issue:invoke('sharing:issue'),revoke:invoke('sharing:revoke')},
  teaching: { catalog: invoke('teaching:catalog'),call: invoke('teaching:call'),skill: invoke('teaching:skill') },
  engine: {
    status: invoke('engine:status'),
    start: invoke('engine:start'),
    cancel: invoke('engine:cancel'),
    restart: invoke('engine:restart'),
    setModel: invoke('engine:set-model'),
    setReasoning: invoke('engine:set-reasoning'),
    refreshModels: invoke('engine:refresh-models'),
    onEvent(handler) {
      if (typeof handler !== 'function') return () => {};
      const listener = (_event, payload) => { try { handler(payload); } catch (e) { console.error('engine event handler error', e); } };
      ipcRenderer.on('engine:event', listener);
      return () => ipcRenderer.removeListener('engine:event', listener);
    },
  },
});
