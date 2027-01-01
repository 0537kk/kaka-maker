import {brand,brandText} from '../brand.mjs';
import {protectedContentMessage} from '../safety-reports.mjs';
import {packageBlock,packageNotice,packageErrorMessage} from '../package-entitlement.mjs';
import {orgRateMessage} from '../org-rate-limit.mjs';
import {protectionAccess,CONSENT_MESSAGE} from '../student-protection.mjs';
import React, { useEffect, useRef, useState } from 'react';
import { Icon } from '../components/Icons.jsx';
import Mascot from '../components/Mascot.jsx';
import VisionTool from './VisionTool.jsx';
import StudentGeneratedMedia from './StudentGeneratedMedia.jsx';
import AsrTool from './AsrTool.jsx';
import VoiceDialogue from './VoiceDialogue.jsx';
import AudioOptions,{mediaInstruction} from './AudioOptions.jsx';
import {isCustomProvider} from '../model-provider.mjs';
import CreativeMaterialLibrary from './CreativeMaterialLibrary.jsx';
import ReferenceMediaTool from './ReferenceMediaTool.jsx';
import KnowledgeTool from './KnowledgeTool.jsx';
import TeachingTools from './TeachingTools.jsx';
import PublicShare,{publicShareAccess} from './PublicShare.jsx';
import CheckpointTool,{checkpointAccess} from './CheckpointTool.jsx';
import ProjectTransfer from './ProjectTransfer.jsx';
import ConversationTool,{persistedMessages,samePersistedMessages,parseChatState,parseArchive,chatUnwrap} from './ConversationTool.jsx';
import './PythonRun.css';
import {teachingAccess,classroomDisplay} from '../teaching-tools.mjs';
import {knowledgeAccess,knowledgeModelFor} from '../knowledge-references.mjs';
import { cloudRequest, k } from '../cloud.js';
import { canUseWork } from '../session-access.mjs';
import {classroomSyncFields,workMatchesClassroom,initialDraftFor,requestProjectMedia,requestWorkspaceCloud} from '../classroom-work.mjs';

const MEDIA_TOOLS = [
  {icon:'image',label:'生成图片',noun:'图片',kind:'image',slot:'kaka-image'},
  {icon:'video',label:'生成视频',noun:'视频',kind:'video',slot:'kaka-video'},
  {icon:'mic',label:'生成播客',noun:'播客',kind:'audio',slot:'kaka-podcast'},
  {icon:'audio',label:'生成配音',noun:'配音',kind:'audio',slot:'kaka-voice'},
];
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
const REASONING_EFFORTS = [
  { id: 'minimal', label: '最小' },
  { id: 'low', label: '低' },
  { id: 'medium', label: '中' },
  { id: 'high', label: '高' },
  { id: 'xhigh', label: '最高' },
];
const REASONING_LABEL = Object.fromEntries(REASONING_EFFORTS.map((e) => [e.id, e.label]));
const PROVIDER_LABELS = { deepseek: 'DeepSeek', doubao: '豆包' };
const BINARY_FILE_RE = /\.(?:png|jpe?g|gif|webp|bmp|ico|tiff?|heic|avif|mp3|wav|ogg|m4a|aac|flac|mp4|m4v|mov|avi|webm|mkv|woff2?|ttf|otf|eot|zip|rar|7z|gz|tgz|bz2|xz|pdf|exe|dll|dylib|so|bin|class|jar|pyc|pyo|wasm|o|a)$/i;
const isTextFilePath = (filePath = '') => Boolean(filePath) && !BINARY_FILE_RE.test(String(filePath));
const isPythonPath = (filePath = '') => /\.py$/i.test(String(filePath));
const isRunBusy = (run) => Boolean(run && ['preparing','starting','running','stopping'].includes(run.status));
const RUN_HASH=/^[a-f0-9]{64}$/;
const runEnvelope=run=>({runId:run.runId,projectId:run.projectId,expectedEpoch:run.epoch,expectedGeneration:run.generation});
const runError=e=>typeof e?.error==='string'?e.error:e?.error?.message||e?.message||'无法运行 Python';
function nativePythonAllowed(session,meta,platform){
  if(platform==='win32')return false;
  const u=session?.user,o=session?.org,a=Array.isArray(session?.capabilities)?session.capabilities:null,b=Array.isArray(u?.capabilities)?u.capabilities:null,c=new Set(a&&b?a.filter(x=>b.includes(x)):a||b||[]);
  return Boolean(checkpointAccess(session)&&['teacher','org_admin'].includes(u?.role)&&o?.status==='active'&&c.has('class.read')&&!meta?.classroom);
}
function runModeLabel(mode){return mode==='native'?'本机完整 Python（非沙箱）':'教学 Python';}
const INPUT_MAX=4096;
const inputValid=text=>typeof text==='string'&&!/[\r\n]/.test(text)&&new TextEncoder().encode(text).length<=INPUT_MAX;

export default function Workspace({ user, session, access, notify, engine, onModelChange, onOpenCommunity, onProjectsChange, newSessionNonce = 0, openRequest = null, platform = null }) {
  const [projects, setProjects] = useState([]);
  const [currentId, setCurrentId] = useState(null);
  const [project, setProject] = useState(null);
  const [loading, setLoading] = useState(true);
  const [opening, setOpening] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [draft, setDraft] = useState('');
  const [running, setRunning] = useState(null);
  const [engineStopping,setEngineStopping]=useState(false);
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
  const [transferOpen,setTransferOpen]=useState(false);
  const [syncing, setSyncing] = useState(false);
  const [bindingAccess,setBindingAccess]=useState({});
  const [publishing, setPublishing] = useState(false);
  const [selectedFile, setSelectedFile] = useState(null);
  const [plusOpen, setPlusOpen] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const composerRef=useRef(null);
  useEffect(()=>{
    if(!plusOpen&&!modelOpen)return;
    const dismiss=()=>{setPlusOpen(false);setModelOpen(false);};
    const pointer=e=>{if(!composerRef.current?.contains(e.target))dismiss();};
    const keyboard=e=>{if(e.key==='Escape')dismiss();};
    document.addEventListener('pointerdown',pointer);
    document.addEventListener('keydown',keyboard);
    return ()=>{document.removeEventListener('pointerdown',pointer);document.removeEventListener('keydown',keyboard);};
  },[plusOpen,modelOpen]);
  const [modelQuery, setModelQuery] = useState('');
  const [switchingModel, setSwitchingModel] = useState(false);
  const [reasoningSaving, setReasoningSaving] = useState(false);
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [materialsOpen, setMaterialsOpen] = useState(false);
  const [mediaTool, setMediaTool] = useState(null);
  const [visionTool,setVisionTool]=useState(null);
  const [asrTool,setAsrTool]=useState(null);
  const [referenceTool,setReferenceTool]=useState(null);
  const [knowledgeTool,setKnowledgeTool]=useState(null);
  const [teachingTool,setTeachingTool]=useState(null);
  const [sharingTool,setSharingTool]=useState(null);
  const [checkpointTool,setCheckpointTool]=useState(null);
  const [conversationTool,setConversationTool]=useState(null);
  const [chatSaveView,setChatSaveView]=useState(null);
  const [fileMutation,setFileMutation]=useState(false);
  const [mediaPrompt, setMediaPrompt] = useState('');
  const [audioOptions,setAudioOptions]=useState({});
  const effectivePrompt=mediaInstruction(mediaTool?.slot,mediaPrompt,audioOptions);
  const [mediaModel, setMediaModel] = useState(null);
  const [mediaModelsLoading, setMediaModelsLoading] = useState(false);
  const [mediaBusy, setMediaBusy] = useState(false);
  const [mediaStatus, setMediaStatus] = useState('');
  const [mediaError, setMediaError] = useState('');
  const [mediaResult, setMediaResult] = useState(null);
  const [deletingFile, setDeletingFile] = useState(null);
  const [runState, setRunState] = useState(null);
  const [runInput, setRunInput] = useState('');
  const [runInputBusy,setRunInputBusy]=useState(false);

  const projectRef = useRef(null);
  const currentIdRef = useRef(null);
  const runningRef = useRef(null);
  const engineStopRef=useRef(false);
  const liveRef = useRef('');
  const codeDirtyRef = useRef(false);
  const handleEventRef = useRef(null);
  const openSeqRef = useRef(0);
  const endRef = useRef(null);
  const textareaRef = useRef(null);
  const rightScrollRef = useRef(null);
  const prevNewNonce = useRef(newSessionNonce);
  const prevOpenNonce = useRef(0);
  const openRequestRef=useRef(openRequest);openRequestRef.current=openRequest;
  const syncLockRef=useRef(false);
  const publishLockRef=useRef(false);
  const fileMutationRef=useRef(false);
  const checkpointRef=useRef(null);
  const conversationRef=useRef(null);
  const chatWritesRef=useRef(new Map());
  const sessionEpochRef=useRef(session?.epoch);sessionEpochRef.current=session?.epoch;
  const sessionIdentity=`${session?.user?.org_id}:${session?.user?.id}`;const identityRef=useRef(sessionIdentity);identityRef.current=sessionIdentity;
  const checkpointAccessRef=useRef(false);checkpointAccessRef.current=access.workManage&&checkpointAccess(session);
  const mountedRef = useRef(true);
  const handleRunEventRef = useRef(null);
  const runRef = useRef(null);
  const runInputLockRef=useRef(null);
  const canRunRef=useRef(false);canRunRef.current=Boolean(access.workManage&&checkpointAccess(session));
  const selectedFileRef = useRef(null);
  const editorPathRef = useRef(null);
  const runOutputRef = useRef(null);
  const mediaSeqRef = useRef(0);
  const protectedAccess=protectionAccess(session),externalAllowed=protectedAccess.external_ai,mediaUploadAllowed=externalAllowed&&protectedAccess.media_upload;
  const studentMedia=session?.user?.role==='student';
  const projectFiles = project?.files || [];
  const modelOptions = Array.isArray(engine?.models) && engine.models.length ? engine.models.filter(m=>['kaka-chat','kaka-local'].includes(m.id)) : [{ id: 'kaka-local', label: 'kaka-local · 本地离线演示', provider: 'local', demo: true, description: '本地离线规则演示模型：不联网、不调用 DeepSeek、不消耗外部 API' }];
  const activeModelId=engine?.model||'kaka-local',entitlement=engine?.packageEntitlement;
  const paidBlock=id=>packageBlock(entitlement,id),entitlementNotice=packageNotice(entitlement);
  const matchedActive=modelOptions.find(m=>m.id===activeModelId),activePackageBlock=paidBlock(activeModelId);
  const activeModelUnavailable=engine?.modelUnavailable===true||Boolean(activePackageBlock)||activeModelId!=='kaka-local'&&(!matchedActive||!externalAllowed);
  const unavailableMessage=activePackageBlock||(!externalAllowed&&activeModelId!=='kaka-local'?CONSENT_MESSAGE:engine?.modelError||'所选模型当前不可用，请刷新或主动重新选择模型。');
  const activeModel=matchedActive||(activeModelUnavailable?{id:activeModelId,provider:engine?.provider,upstream_model:engine?.upstreamModel,named:true}:modelOptions[0]);
  const activeIsDemo = !activeModelUnavailable&&(activeModel.demo || activeModel.provider === 'local');
  const knowledgeAllowed=knowledgeAccess(session);
  const teachingAllowed=teachingAccess(session);
  const sharingAllowed=publicShareAccess(session);
  const checkpointAllowed=Boolean(access.workManage&&checkpointAccess(session)&&k?.checkpoints);
  const conversationAllowed=Boolean(access.workManage&&checkpointAccess(session)&&k?.chats);
  const pythonAllowed=Boolean(access.workManage&&checkpointAccess(session));
  const nativeAllowed=Boolean(pythonAllowed&&nativePythonAllowed(session,project?.meta,platform));
  const knowledgeModel=access.ai&&externalAllowed&&!activeModelUnavailable?knowledgeModelFor(engine,activeModelId,activeModel):null;
  const knowledgeModelKey=knowledgeModel?[knowledgeModel.id,knowledgeModel.provider,knowledgeModel.upstream_model,knowledgeModel.binding_version].join(':'):'readonly:'+activeModelId+':'+String(engine?.upstreamModel||'');
  const modelShort = activeModelUnavailable?'所选模型（不可用）':activeIsDemo?'kaka-local':(activeModel.upstream_model||activeModelId);
  const activeProviderLabel = activeIsDemo ? '本地演示' : (PROVIDER_LABELS[activeModel.provider || engine?.provider] || activeModel.provider || '云端');
  const modelFooter = activeModelUnavailable?`${unavailableMessage} 不会自动切换模型。`:activeIsDemo ? 'kaka-local 本地演示模型 · 不联网，不调用外部 API' : `${modelShort} · 经${brand.short_name}云端网关调用 ${activeProviderLabel}，按${activeModel.provider === 'doubao' ? '用量' : 'token'}结算机构积分`;
  const mediaReady = Boolean(access.ai && externalAllowed && mediaTool&&!paidBlock(mediaTool.slot) && mediaModel && Number(mediaModel.enabled)===1 && (mediaModel.provider==='doubao'||isCustomProvider(mediaModel.provider)) && mediaModel.upstream_model);
  const mediaProvider=PROVIDER_LABELS[mediaModel?.provider]||mediaModel?.provider||'云端';
  const voiceBlock=!['teacher','org_admin'].includes(session?.user?.role)?'语音对话尚未接入学生逐轮审核，可使用麦克风转写':!mediaUploadAllowed?CONSENT_MESSAGE:
    paidBlock('kaka-realtime')||(!engine?.voiceDialogueModel||!k.voiceDialogue?.config||!k.voiceDialogue?.turn||!k.voiceDialogue?.end||!k.mic?.begin?'语音对话尚未开通，请刷新模型或联系管理员。':null);
  const visionBlock=paidBlock(engine?.visionModel?.id||'kaka-chat');
  // 只有 DeepSeek 的思考控制会下发到模型；豆包等其他供应商固定关闭思考选项。
  const activeSupportsReasoning = !activeModelUnavailable&&!activeIsDemo && activeModel.provider === 'deepseek' && activeModel.supportsReasoning === true;
  const offeredEfforts = activeSupportsReasoning
    ? REASONING_EFFORTS.filter((e) => (activeModel.reasoningEfforts || []).includes(e.id))
    : [];
  const currentEffort = offeredEfforts.some((e) => e.id === engine?.reasoning?.effort)
    ? engine.reasoning.effort
    : (offeredEfforts.find((e) => e.id === 'low')?.id || offeredEfforts[0]?.id || 'low');
  const thinkingEnabled = activeSupportsReasoning && engine?.reasoning?.thinking !== false;
  const modelBusy = switchingModel || reasoningSaving || refreshingModels;
  const catalogQuery = modelQuery.trim().toLowerCase();
  const matchedModels = modelOptions.filter((m) => !catalogQuery || [m.id, m.label, m.upstream_model, m.description].some((v) => String(v || '').toLowerCase().includes(catalogQuery)));
  const cloudModels=matchedModels.filter(m=>!(m.demo||m.provider==='local'));
  const cloudProviders=[...new Set(cloudModels.map(m=>m.provider))];
  const localModels = matchedModels.filter((m) => m.demo || m.provider === 'local');
  const activeEditorPath = selectedFile && isTextFilePath(selectedFile) && projectFiles.some((f) => f.path === selectedFile)
    ? selectedFile
    : (projectFiles.some((f) => f.path === 'index.html') ? 'index.html' : (projectFiles.find((f) => isTextFilePath(f.path))?.path || null));
  selectedFileRef.current = selectedFile;
  editorPathRef.current = activeEditorPath;

  function setCurrentProject(next) { projectRef.current = next; setProject(next); }
  function chatContext(cur=projectRef.current){return cur?.meta?.id?{projectId:cur.meta.id,epoch:session?.epoch,generation:cur.fileGeneration??0,identity:sessionIdentity}:null;}
  function chatKey(c){return c?JSON.stringify([c.identity,c.epoch,c.projectId,c.generation]):null;}
  function contextCurrent(c){return Boolean(c&&mountedRef.current&&identityRef.current===c.identity&&sessionEpochRef.current===c.epoch&&currentIdRef.current===c.projectId&&projectRef.current?.meta?.id===c.projectId&&(projectRef.current.fileGeneration??0)===c.generation);}
  function chatRecord(c){return chatWritesRef.current.get(chatKey(c));}
  function showChatRecord(c,record){if(contextCurrent(c))setChatSaveView({key:chatKey(c),pending:record?.pending||0,error:record?.error||''});}
  function queueChatWrite(c,messages){
    const key=chatKey(c);let record=chatWritesRef.current.get(key);
    if(!record){record={tail:Promise.resolve({ok:true}),pending:0,error:'',lastHash:null};chatWritesRef.current.set(key,record);}
    // Snapshot each queued complete transcript so a later assistant save cannot
    // arrive before the preceding user save and erase the user's message.
    let snapshot,validationError;try{snapshot=persistedMessages(messages);}catch(e){validationError=e;}
    record.pending++;showChatRecord(c,record);
    record.tail=record.tail.then(async()=>{
      try{
        if(validationError)throw validationError;
        if(!mountedRef.current||identityRef.current!==c.identity||sessionEpochRef.current!==c.epoch)throw Error('登录会话已变化，当前消息未保存。');
        const r=await k.projects.saveMessages({id:c.projectId,messages:snapshot,expectedEpoch:c.epoch,expectedGeneration:c.generation});
        if(!r?.ok)throw Error(typeof r?.error==='string'?r.error:r?.error?.message||'本机消息写入失败');
        if(k.chats&&(!RUN_HASH.test(r.currentHash)||r.messageCount!==snapshot.length))throw Error('本机保存回执无法核对，未确认完整保存。');
        record.lastHash=r.currentHash||null;record.error='';return {ok:true};
      }catch(e){record.error=e?.message||'本机消息写入失败';return {ok:false,error:record.error};}
      finally{record.pending--;showChatRecord(c,record);}
    });
    return record.tail;
  }
  async function flushChat(c){const record=chatRecord(c);if(!record)return;while(record.pending)await record.tail;if(record.error)throw Error(record.error);}
  async function retryCurrentConversation(){
    const c=chatContext(),cur=projectRef.current;if(!contextCurrent(c)||!cur||conversationRef.current||chatRecord(c)?.pending||runningRef.current)return;
    const r=await queueChatWrite(c,cur.messages);if(contextCurrent(c))notify(r.ok?'当前对话已保存到本机。':`对话仍未保存：${r.error}`,r.ok?'success':'error');
  }
  function conversationCurrent(c){return Boolean(conversationRef.current===c&&checkpointAccessRef.current&&contextCurrent(c));}
  function closeConversation(){conversationRef.current=null;setConversationTool(null);}
  function openConversation(mode){
    const cur=projectRef.current,c=chatContext(cur);
    if(!conversationAllowed||!contextCurrent(c)||workspaceFileBusy()||codeDirtyRef.current||checkpointRef.current||conversationRef.current||sharingTool||visionTool||asrTool||referenceTool||knowledgeTool||teachingTool||mediaTool||materialsOpen||modelBusy)return;
    const context={...c,mode,title:cur.meta.title,draftSnapshot:draft};conversationRef.current=context;setConversationTool(context);setPlusOpen(false);setModelOpen(false);
  }
  async function prepareConversation(c,retry=false){
    if(!conversationCurrent(c))throw Error('当前作品已切换。');
    const record=chatRecord(c);
    if(retry&&record?.error&&!record.pending){const r=await queueChatWrite(c,projectRef.current.messages);if(!r.ok)throw Error(r.error);}
    await flushChat(c);if(!conversationCurrent(c))throw Error('当前作品已切换。');
    const env={projectId:c.projectId,expectedEpoch:c.epoch,expectedGeneration:c.generation};
    const state=parseChatState(chatUnwrap(await k.chats.current(env)));if(!conversationCurrent(c))throw Error('当前作品已切换。');
    const disk=await k.projects.get({id:c.projectId,expectedEpoch:c.epoch});if(!conversationCurrent(c))throw Error('当前作品已切换。');
    if(disk?.meta?.id!==c.projectId||(disk.fileGeneration??0)!==c.generation||!samePersistedMessages(disk.messages,projectRef.current.messages)||disk.messages.length!==state.messageCount||chatRecord(c)?.lastHash&&chatRecord(c).lastHash!==state.currentHash)throw Error('当前本机消息和界面不一致，请重新打开作品核对，不会覆盖或归档未知内容。');
    const pinned=parseChatState(chatUnwrap(await k.chats.current(env)));if(!conversationCurrent(c)||pinned.currentHash!==state.currentHash||pinned.messageCount!==state.messageCount)throw Error('当前对话已变化，请重新核对。');
    return pinned;
  }
  async function startConversation(c,{state,label,draftChoice}){
    if(!conversationCurrent(c)||workspaceFileBusy()||codeDirtyRef.current||!['keep','clear'].includes(draftChoice))throw Error('作品正在处理或已变化，未开启新对话。');
    await flushChat(c);if(!conversationCurrent(c))throw Error('当前作品已切换。');
    const r=chatUnwrap(await k.chats.startNew({projectId:c.projectId,expectedEpoch:c.epoch,expectedGeneration:c.generation,label,expectedCurrentHash:state.currentHash,confirmed:true}));
    if(!conversationCurrent(c))return;
    try{
      const next=parseChatState({currentHash:r?.currentHash,messageCount:r?.messageCount,hasMessages:false});
      const archive=r?.archive===null?null:parseArchive(r?.archive);
      if(next.messageCount!==0||!Number.isSafeInteger(r?.fileGeneration)||r.fileGeneration<=c.generation||Boolean(archive)!==state.hasMessages||archive&&(archive.messageCount!==state.messageCount||archive.contentHash!==state.currentHash))throw Error('新对话回执无法完整核对。');
      const fresh=await k.projects.get({id:c.projectId,expectedEpoch:c.epoch});if(!conversationCurrent(c))return;
      if(fresh?.meta?.id!==c.projectId||fresh.fileGeneration!==r.fileGeneration||!Array.isArray(fresh.messages)||fresh.messages.length!==0||!Array.isArray(fresh.files))throw Error('新对话本机状态无法核对。');
      await activateRunProject(fresh,c.epoch);if(!conversationCurrent(c))return;
      chatWritesRef.current.delete(chatKey(c));setChatSaveView(null);runningRef.current=null;setRunning(null);setStatusText('');setToolInfo(null);setLiveAssistantText('');resetRunState();
      mediaSeqRef.current++;setMediaTool(null);setVisionTool(null);setAsrTool(null);setReferenceTool(null);setKnowledgeTool(null);setTeachingTool(null);setSharingTool(null);setMaterialsOpen(false);setMediaBusy(false);setMediaResult(null);setPlusOpen(false);setModelOpen(false);
      closeConversation();setCurrentProject(fresh);setDraft(draftChoice==='keep'?c.draftSnapshot:'');setStage('chat');setCode('');setCodeStale(false);setCodeError('');setPreviewVersion(v=>v+1);
      notify(archive?`已开启新对话，${archive.messageCount} 条旧消息已归档到本机。作品文件、云端作品和检查点保持不变。`:'已开启新对话，当前没有旧消息需要归档。','success');
    }catch(e){if(conversationCurrent(c)){setLoadError('新对话可能已开启，但未能重新核对本机状态，请重新加载作品，不要重复创建。');throw Error('新对话已请求成功，但重新核对失败，请重新加载作品，不要重复创建。');}}
  }

  function closeCheckpointTool(){checkpointRef.current=null;setCheckpointTool(null);}
  function workspaceFileBusy(){return Boolean(fileMutationRef.current||syncLockRef.current||publishLockRef.current||runningRef.current||engineStopRef.current||isRunBusy(runRef.current)||mediaBusy||savingCode||deletingFile||opening||loading||loadError);}
  function isCheckpointCurrent(context){return Boolean(mountedRef.current&&checkpointRef.current===context&&checkpointAccessRef.current&&sessionEpochRef.current===context.epoch&&identityRef.current===context.identity&&currentIdRef.current===context.projectId&&projectRef.current?.meta?.id===context.projectId);}
  function openCheckpointTool(){
    const cur=projectRef.current?.meta;
    if(!checkpointAllowed||!cur||cur.id!==currentIdRef.current||workspaceFileBusy()||chatRecord(chatContext())?.pending||conversationRef.current||checkpointRef.current||sharingTool||visionTool||asrTool||referenceTool||knowledgeTool||teachingTool||mediaTool||materialsOpen)return;
    const context={projectId:cur.id,epoch:session.epoch,identity:sessionIdentity,title:cur.title};
    checkpointRef.current=context;setCheckpointTool(context);setPlusOpen(false);setModelOpen(false);
  }
  async function reloadCheckpointFiles(context,result){
    if(!isCheckpointCurrent(context))return;
    try{
      const data=await k.projects.get({id:context.projectId,expectedEpoch:context.epoch});
      if(!isCheckpointCurrent(context))return;
      if(data?.meta?.id!==context.projectId||!Array.isArray(data.files)||codeDirtyRef.current||(Number.isSafeInteger(result?.fileGeneration)&&(data.fileGeneration??0)!==result.fileGeneration))throw new Error('无法安全刷新本机文件');
      await activateRunProject(data,context.epoch);if(!isCheckpointCurrent(context))return;
      // Only the local tree and generation change; chat and cloud metadata remain unchanged.
      const cur=projectRef.current;setCurrentProject({...cur,files:data.files,fileGeneration:data.fileGeneration??0});
      const old=selectedFileRef.current;
      const next=data.files.find(f=>f.path===old)||data.files.find(f=>f.path==='index.html')||data.files.find(f=>isTextFilePath(f.path))||data.files[0]||null;
      setSelectedFile(next?.path||null);setCode('');setCodeError('');setCodeStale(false);
      if(stage==='preview'&&!data.files.some(f=>f.path==='index.html'))setStage(next&&isTextFilePath(next.path)?'code':'chat');
      if(stage==='code'&&!data.files.some(f=>isTextFilePath(f.path)))setStage('chat');
      resetRunState();setPreviewVersion(v=>v+1);
    }catch(e){if(!isCheckpointCurrent(context))return;setCode('');setCodeError('');setLoadError('本机恢复已完成，但文件刷新失败，请重新加载工作区再编辑。');throw new Error('本机恢复已完成，但文件刷新失败；请重新加载工作区，不要重复恢复。');}
  }
  function startFileMutation(){if(checkpointRef.current||conversationRef.current||fileMutationRef.current||loadError)return false;fileMutationRef.current=true;setFileMutation(true);return true;}
  function finishFileMutation(){fileMutationRef.current=false;if(mountedRef.current)setFileMutation(false);}
  function setLiveAssistantText(text) { liveRef.current = text; setLiveText(text); }

  useEffect(() => {
    const off = k.engine.onEvent((evt) => { if (handleEventRef.current) handleEventRef.current(evt); });
    const offRun = k.projects.onRunEvent((evt) => { if (handleRunEventRef.current) handleRunEventRef.current(evt); });
    return () => { off(); offRun(); };
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      mediaSeqRef.current+=1;
      const run = runningRef.current;
      runningRef.current = null;
      if(run)k.engine.cancel(engineCancelPayload(run)).catch(() => {});
      const scriptRun = runRef.current;
      runRef.current=null;
      if (isRunBusy(scriptRun)&&scriptRun.status!=='preparing') k.projects.stopRun(runEnvelope(scriptRun)).catch(() => {});
    };
  }, []);

  useEffect(()=>{if(checkpointRef.current&&!isCheckpointCurrent(checkpointRef.current))closeCheckpointTool();if(conversationRef.current&&!conversationCurrent(conversationRef.current))closeConversation();},[checkpointAllowed,conversationAllowed,session?.epoch,sessionIdentity]);
  useEffect(()=>{
    const old=runRef.current;
    if(old&&(!runContextCurrent(old)||(old.mode==='native'&&!nativeAllowed))){resetRunState();if(isRunBusy(old)&&old.status!=='preparing')k.projects.stopRun(runEnvelope(old)).catch(()=>{});}
  },[pythonAllowed,nativeAllowed,session?.epoch,sessionIdentity]);

  useEffect(()=>{
    if(access.ai)return;
    mediaSeqRef.current+=1;setMediaTool(null);setVisionTool(null);setAsrTool(null);setReferenceTool(null);setModelOpen(false);setPlusOpen(false);setMaterialsOpen(false);setMediaBusy(false);
    if(runningRef.current)stopActive(true).catch(()=>{});
  },[access.ai]);

  useEffect(() => {
    const node = runOutputRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [runState?.output?.length]);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        let list = await k.projects.list();
        if (!list.length&&!openRequestRef.current?.id&&!openSeqRef.current) { await k.projects.create({ title: '新会话',expectedEpoch:session?.epoch }); list = await k.projects.list(); }
        if (!alive) return;
        // 显式打开请求（尤其课堂创建）优先，首载不得晚到并覆盖新项目草稿。
        if(openRequestRef.current?.id||openSeqRef.current){await refreshProjectList();return;}
        setProjects(list);
        if(list.length)await openProject(list[0].id, true);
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
    const pid = project.meta.id;const generation=project.fileGeneration??0;
    if (!activeEditorPath) { setCode(''); setCodeError(`工作区里还没有可以打开的文件，先告诉${brand.persona}你想做什么吧。`); return () => { alive = false; }; }
    const filePath = activeEditorPath;
    k.projects.read({ id: pid, path: filePath,expectedEpoch:session?.epoch,expectedGeneration:generation })
      .then((r) => {
        if (alive && !codeDirtyRef.current && projectRef.current?.meta.id === pid && (projectRef.current.fileGeneration??0)===generation && editorPathRef.current === filePath) {
          setCode(r.content || ''); codeDirtyRef.current = false; setCodeDirty(false); setCodeStale(false); setCodeError('');
        }
      })
      .catch((e) => { if (alive && !codeDirtyRef.current && projectRef.current?.meta.id===pid&&(projectRef.current.fileGeneration??0)===generation&&editorPathRef.current === filePath) { setCode(''); setCodeError(`无法打开 ${filePath}：${e.message || '读取失败'}`); } });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, project?.meta.id, project?.fileGeneration, activeEditorPath, previewVersion]);

  // 左侧“新建会话（⌘N）”
  useEffect(() => {
    if (newSessionNonce && newSessionNonce !== prevNewNonce.current) { prevNewNonce.current = newSessionNonce; createNew(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newSessionNonce]);

  // 左侧“最近创作”切换项目
  useEffect(() => {
    if (openRequest?.nonce && openRequest.nonce !== prevOpenNonce.current) {
      prevOpenNonce.current = openRequest.nonce;
      if (openRequest.id && (openRequest.id !== currentIdRef.current || typeof openRequest.draft==='string')) {
        openProject(openRequest.id,false,openRequest).then(()=>refreshProjectList()).catch(()=>{});
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequest?.nonce]);

  async function refreshProjectList() { const list = await k.projects.list(); if (mountedRef.current) setProjects(list); return list; }

  function engineCancelPayload(run){return {taskId:run.taskId,requestId:run.requestId,expectedEpoch:run.epoch,projectId:run.projectId,expectedGeneration:run.generation};}
  function commitAssistant(run,content,extra={}){
    if(!contextCurrent(run))return;
    const cur=projectRef.current;const msg={role:'assistant',content,at:new Date().toISOString(),...extra};
    const next={...cur,messages:[...cur.messages,msg]};setCurrentProject(next);
    void queueChatWrite(run,next.messages).then(r=>{if(!r.ok&&contextCurrent(run))notify(`对话尚未完整保存：${r.error}。请重新保存后再开启新对话。`,'error');});
  }

  async function persistCloud(pid, patch,expectedGeneration=0) {
    const updatedMeta = await k.projects.setCloud({ id: pid, ...patch,expectedEpoch:session?.epoch,expectedGeneration });
    const cur = projectRef.current;
    if (cur && cur.meta.id === pid && (cur.fileGeneration??0)===expectedGeneration) setCurrentProject({ ...cur, meta: { ...cur.meta, ...updatedMeta } });
    await refreshProjectList();
    return updatedMeta;
  }

  async function reconcileCloud(meta,pid,expectedGeneration=0) {
    if(!meta.cloudWorkId)return true;
    if(!access.workRead){setBindingAccess(old=>({...old,[pid]:'denied'}));return false;}
    setBindingAccess(old=>({...old,[pid]:'checking'}));
    try {
      const r=await requestWorkspaceCloud(k,`/api/org/cloud/works/${meta.cloudWorkId}`,{expectedEpoch:session?.epoch});
      const w=r.data||{};
      if(!mountedRef.current)return false;
      if(!canUseWork(session,w)||Number(w.id)!==Number(meta.cloudWorkId)||!workMatchesClassroom(meta,w)){
        setBindingAccess(old=>({...old,[pid]:'denied'}));return false;
      }
      const statusMap={draft:'synced',published:'published',taken_down:'taken_down'};
      await persistCloud(pid,{
        cloudWorkId:w.id,cloudRevision:w.current_revision?.number??meta.cloudRevision??0,
        cloudPublishedRevision:w.published_revision?.number??null,cloudStatus:statusMap[w.status]||'unknown_error',
      },expectedGeneration);
      if(mountedRef.current)setBindingAccess(old=>({...old,[pid]:'owner'}));
      return w.status!=='taken_down';
    }catch(e){
      // 403/404 可能是跨账号绑定。保留原本机记录，不自动解绑或重新上传。
      if(mountedRef.current)setBindingAccess(old=>({...old,[pid]:e.status===403||e.status===404?'denied':'unavailable'}));
      return false;
    }
  }

  async function stopActive(silent = false) {
    const run = runningRef.current;
    if (!run) return;
    const partial = liveRef.current.trim();
    runningRef.current = null;
    setRunning(null); setStatusText(''); setToolInfo(null); setLiveAssistantText('');
    engineStopRef.current=true;setEngineStopping(true);
    const stopped=k.engine.cancel(engineCancelPayload(run));
    if (partial) commitAssistant(run, partial, { interrupted: true, modelLabel: run.modelLabel || modelShort });
    try{await stopped;}catch{}finally{engineStopRef.current=false;if(mountedRef.current)setEngineStopping(false);}
    if (!silent) notify(`已让${brand.persona}停下来啦，想继续时再告诉我就好`, 'info');
  }

  async function activateRunProject(data,epoch){
    // Existing synthetic bridges may omit activate; the real main requires it
    // before any execution and validates the project generation itself.
    if(!k.projects.activate)return;
    const res=await k.projects.activate({id:data.meta.id,expectedEpoch:epoch,expectedGeneration:data.fileGeneration??0});
    if(!res?.ok||res.projectId!==data.meta.id||res.generation!==(data.fileGeneration??0))throw new Error(runError(res));
  }
  function runContextCurrent(run){
    return Boolean(run&&mountedRef.current&&canRunRef.current&&sessionEpochRef.current===run.epoch&&identityRef.current===run.identity&&currentIdRef.current===run.projectId&&projectRef.current?.meta?.id===run.projectId&&(projectRef.current.fileGeneration??0)===run.generation);
  }
  function currentRun(run){return runContextCurrent(run)&&runRef.current?.runId===run.runId;}
  function replaceRunState(next) {
    runRef.current = next;
    if (mountedRef.current) setRunState(next);
  }
  function resetRunState() {
    runRef.current = null;runInputLockRef.current=null;
    if (mountedRef.current) { setRunState(null); setRunInput('');setRunInputBusy(false); }
  }
  function updateRun(runId, patch) {
    const cur = runRef.current;
    if (!cur || cur.runId !== runId||!runContextCurrent(cur)) return;
    const next = typeof patch === 'function' ? patch(cur) : { ...cur, ...patch };
    replaceRunState(next);
  }
  function appendRunChunk(runId, stream, text) {
    const cur = runRef.current;
    if (!cur || cur.runId !== runId || !text||!runContextCurrent(cur)) return;
    const output = [...(cur.output || []), { stream, text: String(text) }];
    let total = output.reduce((n, part) => n + part.text.length, 0);
    while (total > 160000 && output.length > 1) total -= output.shift().text.length;
    replaceRunState({ ...cur, output });
  }
  function appendRunNotice(runId, text, stream = 'system') {
    const cur = runRef.current;
    if (!cur || cur.runId !== runId||!runContextCurrent(cur)) return;
    const last = cur.output?.[cur.output.length - 1]?.text || '';
    const prefix = last && !last.endsWith('\n') ? '\n' : '';
    appendRunChunk(runId, stream, `${prefix}${text}${String(text).endsWith('\n') ? '' : '\n'}`);
  }
  handleRunEventRef.current = (evt) => {
    const cur = runRef.current;
    if (!evt||!cur||!isRunBusy(cur)||!runContextCurrent(cur)||evt.runId!==cur.runId||evt.projectId!==cur.projectId||evt.path!==cur.path||evt.epoch!==cur.epoch||evt.generation!==cur.generation||evt.mode!==cur.mode||evt.sourceHash!==cur.sourceHash) return;
    if (evt.type === 'started') { if(cur.status!=='stopping')updateRun(cur.runId,{status:'running',startedAt:evt.startedAt||cur.startedAt});return; }
    if (evt.type === 'output') { appendRunChunk(cur.runId, evt.stream === 'stderr' ? 'stderr' : 'stdout', evt.text); return; }
    if (evt.type === 'input') { appendRunChunk(cur.runId, 'input', evt.text); return; }
    if(evt.type==='warning'){appendRunNotice(cur.runId,evt.message||'停止未确认，可重试停止。','stderr');if(evt.code==='run_exit_unconfirmed')updateRun(cur.runId,{status:'stopping',stopping:false});return;}
    if (evt.type === 'error') {
      appendRunNotice(cur.runId, `运行失败：${evt.message || '未知错误'}`, 'stderr');
      updateRun(cur.runId, { status: 'error', error: evt.message || '运行失败',stopping:false });
      return;
    }
    if (evt.type === 'exit') {
      const seconds = `${((evt.durationMs || 0) / 1000).toFixed(2)} s`;
      let notice,status;
      if(evt.timedOut||evt.reason==='timeout'){notice=`运行超时，程序已自动停止 · ${seconds}`;status='timeout';}
      else if(evt.limitExceeded||evt.reason==='output_limit'){notice=`程序输出达到上限，已自动停止${cur.outputLimitBytes?`（${Math.round(cur.outputLimitBytes/1024)} KiB）`:''}。`;status='limit';}
      else if(evt.stopped||['stopped','activation_changed','session_revoked'].includes(evt.reason)){notice=`程序已停止 · 运行 ${seconds}`;status='stopped';}
      else if(evt.code===0){notice=`运行结束 · 退出码 0 · 耗时 ${seconds}`;status='exited';}
      else{notice=`运行结束 · 退出码 ${evt.code??'无'}${evt.signal?` · 信号 ${evt.signal}`:''} · 耗时 ${seconds}`;status='failed';}
      appendRunNotice(cur.runId,notice,['exited','stopped'].includes(status)?'system':'stderr');
      updateRun(cur.runId,{status,exitCode:evt.code,signal:evt.signal||null,durationMs:evt.durationMs||0,stopping:false});
      if(cur.mode==='native')refreshAfterEngineFile(cur.projectId,cur.path,false,cur.generation).catch(()=>{});
    }
  };
  async function stopPythonRun(silent=false){
    const cur=runRef.current;
    if(!cur||!isRunBusy(cur)||cur.stopping||!currentRun(cur))return;
    if(cur.status==='preparing'){appendRunNotice(cur.runId,'已取消启动，未执行程序。');updateRun(cur.runId,{status:'stopped'});return;}
    updateRun(cur.runId,{stopping:true,status:'stopping'});
    try{
      const r=await k.projects.stopRun(runEnvelope(cur));
      if(!currentRun(cur)||!isRunBusy(runRef.current))return;
      if(!r?.ok)throw new Error(runError(r));
      if(r.alreadyExited&&cur.status==='running'){appendRunNotice(cur.runId,'程序已结束，无须再次停止。');updateRun(cur.runId,{status:'stopped',stopping:false});}
      else if(!silent)notify('正在停止运行…','info');
    }catch(e){if(currentRun(cur)&&isRunBusy(runRef.current)){appendRunNotice(cur.runId,`停止未确认：${runError(e)}`,'stderr');updateRun(cur.runId,{status:cur.status,stopping:false});}}
  }
  async function runPython(mode='education'){
    const curProject=projectRef.current,filePath=activeEditorPath;
    if(!pythonAllowed||checkpointRef.current||conversationRef.current||fileMutationRef.current||syncLockRef.current||publishLockRef.current||!curProject||!isPythonPath(filePath)||isRunBusy(runRef.current)||currentIdRef.current!==curProject.meta.id)return;
    if(runningRef.current||engineStopRef.current){notify(`${brand.persona}正在创作或停止中，请等它完成再运行代码。`,'info');return;}
    if(mode==='native'&&(!nativePythonAllowed(session,curProject.meta,platform)||codeDirtyRef.current)){notify('请先保存代码，并确认当前账号允许本机完整 Python。','info');return;}
    const initial={runId:`run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2,10)}`,projectId:curProject.meta.id,path:filePath,epoch:session.epoch,generation:curProject.fileGeneration??0,identity:sessionIdentity,mode,sourceHash:null,status:'preparing',startedAt:Date.now(),output:[{stream:'system',text:`▶ ${runModeLabel(mode)} · ${filePath}\n`}],stopping:false};
    runInputLockRef.current=null;setRunInputBusy(false);setRunInput('');replaceRunState(initial);
    const stillPreparing=()=>{if(!currentRun(initial)||runRef.current.status!=='preparing')return false;if(editorPathRef.current!==filePath){appendRunNotice(initial.runId,'编辑目标已切换，本次运行已取消。');updateRun(initial.runId,{status:'stopped'});return false;}return true;};
    try{
      if(codeDirtyRef.current){const saved=await saveCode(true);if(!saved){if(stillPreparing()){appendRunNotice(initial.runId,'代码未保存，已取消运行。','stderr');updateRun(initial.runId,{status:'error'});}return;}}
      if(!stillPreparing())return;
      const source=await k.projects.read({id:initial.projectId,path:initial.path,expectedEpoch:initial.epoch,expectedGeneration:initial.generation});
      if(!stillPreparing())return;
      if(codeDirtyRef.current||!RUN_HASH.test(source?.sourceHash)||typeof source?.content!=='string')throw new Error('无法核对当前磁盘源码，请重新打开文件后再运行。');
      if(mode==='native'){
        if(!nativePythonAllowed(session,projectRef.current?.meta,platform))throw new Error('当前项目或账号不允许本机完整 Python。');
        if(source.content!==code){setCode(source.content);throw new Error('磁盘源码发生变化。已重新读取，请查看代码并再次确认运行。');}
        const confirmed=window.confirm(`本机完整 Python（非沙箱）：程序可能以本机操作系统权限读取、修改或执行文件，并访问网络。仅运行你已确认来源可信且理解的代码。\n\n当前文件：${filePath}\n源码 SHA-256：${source.sourceHash}\n\n你确认本次运行该文件吗？`);
        if(!confirmed){appendRunNotice(initial.runId,'已取消，未运行本机完整 Python。');updateRun(initial.runId,{status:'stopped'});return;}
      }
      if(!stillPreparing())return;
      updateRun(initial.runId,{status:'starting',sourceHash:source.sourceHash});
      const res=await k.projects.runFile({id:initial.projectId,path:filePath,runId:initial.runId,expectedEpoch:initial.epoch,expectedGeneration:initial.generation,expectedSourceHash:source.sourceHash,mode,...(mode==='native'?{confirmedNative:true}:{})});
      if(!currentRun(initial)){if(res?.ok)k.projects.stopRun(runEnvelope(initial)).catch(()=>{});return;}
      if(!res?.ok)throw new Error(runError(res));
      if(res.runId!==initial.runId||res.projectId!==initial.projectId||res.path!==initial.path||res.mode!==mode||res.sourceHash!==source.sourceHash||!Number.isFinite(res.timeoutMs)||res.timeoutMs<=0||!Number.isFinite(res.outputLimitBytes)||res.outputLimitBytes<=0){k.projects.stopRun(runEnvelope(initial)).catch(()=>{});throw new Error('运行确认与请求不一致，已请求停止。');}
      updateRun(initial.runId,{timeoutMs:res.timeoutMs,outputLimitBytes:res.outputLimitBytes});
      if(runRef.current.status==='stopping'){const stopped=await k.projects.stopRun(runEnvelope(initial));if(stopped?.alreadyExited&&currentRun(initial)&&isRunBusy(runRef.current)){appendRunNotice(initial.runId,'程序已停止。');updateRun(initial.runId,{status:'stopped',stopping:false});}}
    }catch(e){if(currentRun(initial)&&isRunBusy(runRef.current)){const msg=runError(e);appendRunNotice(initial.runId,`无法运行：${msg}`,'stderr');updateRun(initial.runId,{status:'error',error:msg,stopping:false});}}
  }
  async function sendRunInput(event){
    event?.preventDefault?.();const cur=runRef.current;
    if(!currentRun(cur)||cur.status!=='running'||cur.stopping||runInputLockRef.current||!inputValid(runInput))return;
    const text=runInput;runInputLockRef.current=cur.runId;setRunInputBusy(true);setRunInput('');
    try{const r=await k.projects.writeRun({...runEnvelope(cur),text});if(currentRun(cur)&&runRef.current.status==='running'&&!r?.ok){setRunInput(text);notify(runError(r),'info');}}
    catch(e){if(currentRun(cur)&&runRef.current.status==='running'){setRunInput(text);notify('发送输入失败：'+runError(e),'error');}}
    finally{if(runInputLockRef.current===cur.runId){runInputLockRef.current=null;if(currentRun(cur))setRunInputBusy(false);}}
  }

  function openWorkspaceFile(file) {
    if (checkpointRef.current||conversationRef.current||!file) return;
    if (!isTextFilePath(file.path)) { notify('这是二进制素材，暂时不能在内置编辑器中打开。', 'info'); return; }
    if (codeDirtyRef.current && editorPathRef.current && editorPathRef.current !== file.path) {
      if (!window.confirm(`当前文件有未保存的修改，打开「${file.path}」会丢失这些修改。继续吗？`)) return;
      codeDirtyRef.current = false; setCodeDirty(false); setCodeStale(false);
    }
    setSelectedFile(file.path);
    if (file.path === 'index.html') { setStage('preview'); return; }
    setCodeError('');
    setStage('code');
  }

  async function deleteWorkspaceFile(file) {
    const cur = projectRef.current;
    if (checkpointRef.current||conversationRef.current||fileMutationRef.current||!cur || deletingFile) return;
    if (runningRef.current) { notify(`${brand.persona}正在创作，请等它完成再删除文件。`, 'info'); return; }
    if (isRunBusy(runRef.current)) { notify('请先停止正在运行的程序，再删除工作区里的文件。', 'info'); return; }
    if (!window.confirm(`从工作区删除「${file.path}」吗？\n只会删除这一个文件，本机回收目录仍保留副本。`)) return;
    if(!startFileMutation())return;setDeletingFile(file.path);
    try {
      const res = await k.projects.deleteFile({ id: cur.meta.id, path: file.path,expectedEpoch:session?.epoch,expectedGeneration:cur.fileGeneration??0 });
      if (!res?.ok) throw new Error(res?.error || '删除失败');
      const remaining = await refreshFiles(cur.meta.id,cur.fileGeneration??0);
      if(currentIdRef.current!==cur.meta.id||(projectRef.current?.fileGeneration??0)!==(cur.fileGeneration??0))return;
      const wasActive = selectedFileRef.current === file.path || editorPathRef.current === file.path;
      if (runRef.current?.path === file.path && !isRunBusy(runRef.current)) resetRunState();
      if (wasActive) {
        codeDirtyRef.current = false; setCodeDirty(false); setCodeStale(false); setCodeError(''); setCode('');
        const next = remaining.find((f) => f.path === 'index.html') || remaining.find((f) => isTextFilePath(f.path)) || remaining[0] || null;
        setSelectedFile(next?.path || null);
        if (stage === 'preview' || stage === 'code') {
          if (next?.path === 'index.html') setStage('preview');
          else if (next && isTextFilePath(next.path)) setStage('code');
          else setStage('chat');
        }
      }
      notify(`已删除文件 ${file.path}`, 'success');
    } catch (e) { notify('删除失败：' + (e.message || '未知错误'), 'error'); }
    finally { finishFileMutation();if (mountedRef.current) setDeletingFile(null); }
  }

  async function switchModel(modelId) {
    if(paidBlock(modelId)){notify(paidBlock(modelId),'error');return;}
    if(modelId!=='kaka-local'&&!externalAllowed){notify(CONSENT_MESSAGE,'error');return;}
    if(!access.ai){notify('当前账号没有 AI 创作权限，请联系机构管理员。','error');return;}
    if ((modelId === activeModelId&&!activeModelUnavailable) || switchingModel) { setModelOpen(false); return; }
    if (runningRef.current) { notify(`${brand.persona}正在创作作品，请等它完成或先停止，再切换模型。`, 'info'); return; }
    setSwitchingModel(true);
    try {
      const res = await k.engine.setModel({ modelId });
      if (!res?.ok) { if(res?.status?.models)onModelChange?.(res.status);notify(res?.error || '切换模型失败，请稍后重试。', 'error'); return; }
      setModelOpen(false);
      notify(`已切换到 ${res.modelLabel || modelId}，Hermes 正在重新连接…`, 'success');
      try { const s = await k.engine.status(); if (s) onModelChange?.(s); } catch { /* 状态轮询会继续更新 */ }
    } catch (e) { notify('切换模型失败：' + (e.message || '本机引擎没有响应'), 'error'); }
    finally { setSwitchingModel(false); }
  }

  async function saveReasoning(patch) {
    if(!access.ai){notify('当前账号没有 AI 创作权限，请联系机构管理员。','error');return;}
    if (!activeSupportsReasoning || modelBusy || runningRef.current) return;
    const next = { thinking: typeof patch.thinking === 'boolean' ? patch.thinking : thinkingEnabled, effort: patch.effort || currentEffort };
    if (next.thinking === thinkingEnabled && next.effort === currentEffort) return;
    setReasoningSaving(true);
    try {
      const res = await k.engine.setReasoning(next);
      if (!res?.ok) {if(res?.status?.models)onModelChange?.(res.status);notify(res?.error || '思考设置保存失败，请稍后重试。', 'error');return;}
      onModelChange?.((prev) => ({ ...(prev || {}), supportsReasoning: true, reasoning: res.reasoning || next }));
      try { const s = await k.engine.status(); if (s) onModelChange?.(s); } catch { /* 状态轮询会继续更新 */ }
      notify(next.thinking ? `思考已开启 · 推理强度：${REASONING_LABEL[next.effort]}` : '思考已关闭，模型将直接回答', 'success');
    } catch (e) { notify('思考设置保存失败：' + (e.message || '本机引擎没有响应'), 'error'); }
    finally { setReasoningSaving(false); }
  }

  async function refreshModels() {
    if(!access.ai){notify('当前账号没有 AI 创作权限，请联系机构管理员。','error');return;}
    if (modelBusy || runningRef.current) return;
    setRefreshingModels(true);
    try {
      const res = await k.engine.refreshModels();
      if (!res?.ok) { notify(res?.error || '刷新模型失败，请稍后重试。', 'error'); return; }
      if (res.status) onModelChange?.(res.status);
      notify(res.status?.modelUnavailable?(res.status.modelError||'所选模型不可用，请主动重新选择。'):`已刷新模型列表，共 ${res.status?.models?.length || 0} 个可用模型`,res.status?.modelUnavailable?'info':'success');
    } catch (e) { notify('刷新模型失败：' + (e.message || '本机引擎没有响应'), 'error'); }
    finally { setRefreshingModels(false); }
  }

  function openSharingTool(){
    if(checkpointRef.current||conversationRef.current)return;
    const cur=projectRef.current?.meta;
    if(!sharingAllowed||!cur?.cloudWorkId||bindingAccess[cur.id]!=='owner'||opening||loading||cur.id!==currentIdRef.current||!Number.isSafeInteger(session?.epoch)||mediaBusy)return;
    mediaSeqRef.current++;setMediaTool(null);setVisionTool(null);setAsrTool(null);setReferenceTool(null);setKnowledgeTool(null);setTeachingTool(null);setPlusOpen(false);setModelOpen(false);setMaterialsOpen(false);
    setSharingTool({projectId:cur.id,epoch:session.epoch});
  }
  function openTeachingTool(){
    if(checkpointRef.current||conversationRef.current)return;
    setSharingTool(null);
    const cur=projectRef.current?.meta;
    if(!teachingAllowed||!cur||opening||loading||cur.id!==currentIdRef.current||!Number.isSafeInteger(session?.epoch)||mediaBusy)return;
    mediaSeqRef.current++;setMediaTool(null);setVisionTool(null);setAsrTool(null);setReferenceTool(null);setKnowledgeTool(null);setPlusOpen(false);setModelOpen(false);setMaterialsOpen(false);
    setTeachingTool({projectId:cur.id,projectTitle:cur.title,epoch:session.epoch,classroom:classroomDisplay(cur)});
  }
  function insertTeachingDraft(template){
    const cur=projectRef.current?.meta;
    if(!teachingAllowed||!access.ai||runningRef.current||!teachingTool||!cur||cur.id!==teachingTool.projectId||session?.epoch!==teachingTool.epoch)return;
    const next=[draft,template].filter(Boolean).join('\n\n');
    if(next.length>4000){notify('现有草稿加模板超过 4000 字，请复制模板后手动选择所需内容。','info');return;}
    setDraft(next);setStage('chat');setTeachingTool(null);notify('已追加文字模板到草稿，尚未发送。','success');
    setTimeout(()=>textareaRef.current?.focus(),60);
  }
  function openKnowledgeTool(){
    if(checkpointRef.current||conversationRef.current)return;
    setSharingTool(null);
    const cur=projectRef.current?.meta;
    if(!knowledgeAllowed||!cur||opening||loading||cur.id!==currentIdRef.current||!Number.isSafeInteger(session?.epoch)||mediaBusy)return;
    mediaSeqRef.current++;setMediaTool(null);setVisionTool(null);setAsrTool(null);setReferenceTool(null);setTeachingTool(null);setPlusOpen(false);setModelOpen(false);setMaterialsOpen(false);
    setKnowledgeTool({projectId:cur.id,projectTitle:cur.title,epoch:session.epoch,generation:projectRef.current.fileGeneration??0,initialQuestion:draft});
  }
  function openVisionTool(){
    if(checkpointRef.current||conversationRef.current)return;
    setAsrTool(null);
    setSharingTool(null);setKnowledgeTool(null);setTeachingTool(null);
    const cur=projectRef.current?.meta;
    if(!access.ai||!mediaUploadAllowed||visionBlock||!engine?.visionModel||!cur||opening||loading||cur.id!==currentIdRef.current||!Number.isSafeInteger(session?.epoch))return;
    if(mediaBusy)return;
    mediaSeqRef.current++;setMediaTool(null);setPlusOpen(false);setModelOpen(false);setMaterialsOpen(false);
    setVisionTool({projectId:cur.id,projectTitle:cur.title,initialQuestion:draft.length<=2000?draft:'',epoch:session.epoch,generation:projectRef.current.fileGeneration??0});
  }

  function openReferenceTool(){
    const cur=projectRef.current,c=chatContext(cur);
    if(!access.ai||!['teacher','org_admin'].includes(session?.user?.role)||!k.referenceMedia?.config||!contextCurrent(c)||workspaceFileBusy()||checkpointRef.current||conversationRef.current)return;
    mediaSeqRef.current++;setMediaTool(null);setVisionTool(null);setAsrTool(null);setKnowledgeTool(null);setTeachingTool(null);setSharingTool(null);setMaterialsOpen(false);setPlusOpen(false);setModelOpen(false);
    setReferenceTool({...c,projectTitle:cur.meta.title});
  }
  function openVoiceDialogue(){
    const c=chatContext();
    if(voiceBlock||draft.trim()||!access.ai||!contextCurrent(c)||workspaceFileBusy()||checkpointRef.current||conversationRef.current)return;
    setPlusOpen(false);setModelOpen(false);
    setAsrTool({...c,mode:'dialogue',projectTitle:projectRef.current.meta.title});
  }
  function openAsrTool(){
    const cur=projectRef.current,c=chatContext(cur);
    if(!access.ai||!mediaUploadAllowed||paidBlock('kaka-asr')||!engine?.asrModel||!k.asr?.config||!k.asr?.transcribe||!contextCurrent(c)||workspaceFileBusy()||checkpointRef.current||conversationRef.current)return;
    mediaSeqRef.current++;setMediaTool(null);setVisionTool(null);setKnowledgeTool(null);setTeachingTool(null);setSharingTool(null);setMaterialsOpen(false);setPlusOpen(false);setModelOpen(false);
    setAsrTool({...c,projectTitle:cur.meta.title});
  }
  function insertAsrDraft(text){
    if(!asrTool||!contextCurrent(asrTool)||!access.ai||runningRef.current||engineStopRef.current||typeof text!=='string'||!text.trim())return false;
    const next=[draft,text].filter(Boolean).join('\n\n');
    if(next.length>4000){notify('转写加现有草稿超过 4000 字，请复制文字并手动选择需要的部分。','info');return false;}
    setDraft(next);setStage('chat');setAsrTool(null);notify('已追加转写到草稿，尚未发送。','success');
    setTimeout(()=>textareaRef.current?.focus(),60);return true;
  }

  async function openMediaTool({kind,label,noun,slot}) {
    if(!externalAllowed){notify(CONSENT_MESSAGE,'error');return;}
    if(checkpointRef.current||conversationRef.current)return;
    setSharingTool(null);setVisionTool(null);setAsrTool(null);setKnowledgeTool(null);setTeachingTool(null);
    if(!access.ai){notify('当前账号没有 AI 创作权限，请联系机构管理员。','error');return;}
    const seq = ++mediaSeqRef.current;
    setAudioOptions({});
    if(paidBlock(slot)){notify(paidBlock(slot),'error');return;}
    const placeholder = kind === 'image' ? '描述你想画的画面，例如：一只戴着宇航头盔的橘猫，柔和晨光，插画风' : kind === 'video' ? '描述你想要的镜头，例如：海边的灯塔，海浪轻拍礁石，镜头缓慢推近' : noun === '播客' ? '输入本期播客的主题或文稿，例如：用三分钟讲讲为什么星星会眨眼' : '输入要配音的文字，并描述声音风格，例如：用温柔清晰的语气说“欢迎来到我的创作空间”';
    setMediaTool({ kind, slot, label, noun, placeholder });
    setMediaPrompt(''); setMediaModel(null); setMediaResult(null); setMediaError(''); setMediaStatus(''); setMediaBusy(false);
    setMediaModelsLoading(true);
    setPlusOpen(false); setModelOpen(false); setMaterialsOpen(false);
    if(studentMedia){setMediaModelsLoading(false);return;}
    try {
      const res = await cloudRequest('/api/org/ai/models');
      if (seq !== mediaSeqRef.current) return;
      setMediaModel((Array.isArray(res?.data) ? res.data : []).find((m) => m.name === slot) || null);
    } catch (e) {
      if (seq === mediaSeqRef.current) setMediaError('读取媒体模型配置失败：' + (e.message || '云端暂时没有响应'));
    } finally {
      if (seq === mediaSeqRef.current) setMediaModelsLoading(false);
    }
  }

  function closeMediaTool() {
    if (mediaBusy) return;
    mediaSeqRef.current += 1;
    setMediaTool(null); setMediaError(''); setMediaStatus('');
  }

  async function generateMedia() {
    if(!externalAllowed){notify(CONSENT_MESSAGE,'error');return;}
    if(!access.ai){notify('当前账号没有 AI 创作权限，请联系机构管理员。','error');return;}
    if (checkpointRef.current||conversationRef.current||!mediaTool || mediaBusy) return;
    const seq = mediaSeqRef.current;
    const prompt=effectivePrompt;
    if(prompt.length>2000){setMediaError('生成内容含声音设置不能超过 2000 字。');return;}
    const pid = projectRef.current?.meta?.id;const generation=projectRef.current?.fileGeneration??0;
    if(!mediaReady){setMediaError(paidBlock(mediaTool.slot)||`管理员尚未给 ${mediaTool.slot} 绑定真实模型，请先在模型配置中启用`);return;}
    if (!prompt) { setMediaError('请先填写生成内容'); return; }
    if (!pid) { setMediaError('请先打开一个作品'); return; }
    setMediaBusy(true); setMediaError(''); setMediaResult(null); setMediaStatus(mediaTool.kind === 'video' ? '正在提交视频生成任务…' : '正在请求真实模型…');
    try {
      let info;
      if (mediaTool.kind === 'video') {
        const res = await requestProjectMedia(k,'/api/org/ai/video-generate',pid,{prompt,model:mediaTool.slot},session?.epoch,generation);
        const task = res?.data || {};
        info = task;
        if (task.status === 'succeeded' && task.url) {
          // 兼容快速完成或测试桩直接返回成片的响应。
        } else {
          if (!task.task_id) throw new Error('视频任务已提交但没有返回任务编号，请到机构积分明细核对');
          let lastError = '';
          let finalTask = null;
          for (let i = 0; i < 360; i += 1) {
            await new Promise((resolve) => setTimeout(resolve, 3000));
            if (seq !== mediaSeqRef.current) return;
            try {
              const polled = await requestWorkspaceCloud(k,`/api/org/ai/video-generate/${encodeURIComponent(task.task_id)}`,{expectedEpoch:session?.epoch});
              finalTask = polled?.data || {};
              lastError = '';
            } catch (e) {
              lastError = e.message || '查询任务失败';
              if (e.status === 401 || e.status === 403 || e.status === 404) throw e;
              if (i === 359) throw new Error(lastError);
              setMediaStatus(`暂时无法查询视频进度，正在重试（${i + 1}/360）…`);
              continue;
            }
            if (seq !== mediaSeqRef.current) return;
            if (finalTask.status === 'succeeded') {
              if (!finalTask.url) throw new Error('视频任务显示成功但没有返回成片地址，请稍后重新生成');
              info = finalTask;
              break;
            }
            if (['failed', 'expired', 'cancelled', 'canceled'].includes(finalTask.status)) {
              throw new Error(finalTask.message || '视频生成未成功，积分已按任务状态处理');
            }
            setMediaStatus(finalTask.status === 'queued' ? '视频任务已排队，正在等待生成…' : '正在生成视频，完成后会自动保存到当前作品…');
            if (i === 359) throw new Error(lastError || '等待视频生成超时。任务可能仍在处理中，请稍后查看积分明细');
          }
        }
        if(seq!==mediaSeqRef.current)return;
      setMediaStatus('视频已生成，正在保存到作品素材…');
      } else {
        const endpoint = mediaTool.kind === 'image' ? '/api/org/ai/image-generate' : '/api/org/ai/audio-generate';
        const res = await requestProjectMedia(k,endpoint,pid,{prompt,model:mediaTool.slot},session?.epoch,generation);
        info = res?.data || {};
        if (!info.url) throw new Error('上游没有返回可保存的媒体数据，请查看积分明细是否已退回');
        if(seq!==mediaSeqRef.current)return;
        setMediaStatus('内容已生成，正在保存到作品素材…');
      }
      if (seq !== mediaSeqRef.current) return;
      const saved = await k.projects.saveMedia({ id: pid, kind: mediaTool.kind, url: info.url,expectedEpoch:session?.epoch,expectedGeneration:generation });
      if (seq !== mediaSeqRef.current) return;
      await refreshFiles(pid,generation);
      if (seq !== mediaSeqRef.current) return;
      setMediaResult({ kind: mediaTool.kind, url: `kaka://${pid}/${saved.path}?v=${Date.now()}`, path: saved.path, size: saved.size, model: info.model || mediaTool.slot, upstreamModel: info.upstream_model || mediaModel?.upstream_model || '', providerLabel: info.provider_label || PROVIDER_LABELS[info.provider] || mediaProvider, points: info.points, balancePoints: info.balance_points });
      setMediaStatus('已保存到当前作品的素材目录');
      notify(`${mediaTool.label}已生成并保存到作品素材`, 'success');
    } catch (e) {
      if (seq === mediaSeqRef.current) {
        setMediaError(e.message || `${mediaTool.label}失败，请稍后重试`);
        setMediaStatus('');
      }
    } finally {
      if (seq === mediaSeqRef.current) setMediaBusy(false);
    }
  }

  async function refreshFiles(pid,expectedGeneration=projectRef.current?.fileGeneration??0) {
    const files = await k.projects.files({ id: pid,expectedEpoch:session?.epoch });
    const cur = projectRef.current;
    if (cur && cur.meta.id === pid&&(cur.fileGeneration??0)===expectedGeneration) setCurrentProject({ ...cur, files });
    return files;
  }

  async function refreshAfterEngineFile(pid, path, showToast = false,expectedGeneration=projectRef.current?.fileGeneration??0) {
    try {
      const latestFiles = await refreshFiles(pid,expectedGeneration);
      if (pid === currentIdRef.current&&(projectRef.current?.fileGeneration??0)===expectedGeneration) {
        setPreviewVersion((v) => v + 1);
        if (path === editorPathRef.current && codeDirtyRef.current) setCodeStale(true);
        if (path === 'index.html' && latestFiles.some((f) => f.path === 'index.html') && !codeDirtyRef.current) setSelectedFile('index.html');
      }
      if (showToast) notify(`${brand.persona}刚刚写入了 ${path}`, 'success');
    } catch { /* ignore */ }
  }

  async function openProject(id, initial = false, request=null) {
    if(codeDirtyRef.current&&projectRef.current?.meta?.id!==id&&!window.confirm('当前作品有未保存的编辑。切换作品会放弃这些修改，确定切换吗？'))return;
    setTransferOpen(false);closeCheckpointTool();closeConversation();const previous=chatContext();const seq=++openSeqRef.current;
    const current=()=>mountedRef.current&&seq===openSeqRef.current;
    // 切换作品后，旧媒体对话框/轮询不再作用于新作品。
    mediaSeqRef.current++;setMediaTool(null);setVisionTool(null);setAsrTool(null);setReferenceTool(null);setKnowledgeTool(null);setTeachingTool(null);setSharingTool(null);setMediaBusy(false);setMaterialsOpen(false);
    const oldRun=runRef.current;resetRunState();setOpening(true);
    if (runningRef.current) await stopActive(true);
    if (isRunBusy(oldRun)&&oldRun.status!=='preparing')try{await k.projects.stopRun(runEnvelope(oldRun));}catch{/* activate validates termination */}
    if(previous)try{await flushChat(previous);}catch(e){if(current()){setOpening(false);notify(`当前作品对话尚未保存，请先重新保存：${e.message}`,'error');}return;}
    if(!current())return;
    currentIdRef.current = id;
    setCurrentId(id); setLoadError('');
    try {
      const data = await k.projects.get({ id,expectedEpoch:session?.epoch });
      if (!current()) return;
      if (!data.meta) throw new Error('项目不存在');
      await activateRunProject(data,session?.epoch);if(!current())return;
      data.messages = Array.isArray(data.messages) ? data.messages : [];
      data.files = Array.isArray(data.files) ? data.files : [];
      setCurrentProject(data);showChatRecord(chatContext(data),chatRecord(chatContext(data)));
      const preferredFile = data.files.some((f) => f.path === 'index.html') ? 'index.html' : (data.files.find((f) => isTextFilePath(f.path))?.path || data.files[0]?.path || null);
      resetRunState();
      setStage('chat'); setDraft(initialDraftFor(id,request)); setSelectedFile(preferredFile);
      setCode(''); setCodeDirty(false); codeDirtyRef.current = false; setCodeStale(false); setCodeError(''); setPreviewVersion((v) => v + 1);
      setPlusOpen(false); setModelOpen(false);
      if (data.meta.cloudWorkId) reconcileCloud(data.meta, id,data.fileGeneration??0);
    } catch (e) {
      if (current()) { setLoadError(e.message || '项目加载失败'); setCurrentProject(null); }
    } finally { if(current()){setOpening(false);if(initial)setLoading(false);} }
  }

  handleEventRef.current = (evt) => {
    const run = runningRef.current;
    if (!evt||!run||!contextCurrent(run)||evt.projectId!==run.projectId||evt.epoch!==run.epoch||evt.generation!==run.generation||evt.requestId!==run.requestId) return;
    if (!evt.task&&!['error','cancelled'].includes(evt.type))return;
    if (evt.task && run.taskId && evt.task !== run.taskId) return;
    if(evt.sessionId&&run.sessionId&&evt.sessionId!==run.sessionId)return;
    if (evt.task && !run.taskId) { run.taskId = evt.task; if (evt.sessionId) run.sessionId = evt.sessionId; setRunning({ projectId: run.projectId, taskId: run.taskId }); }
    if (evt.type === 'started') { return; }
    if (evt.type === 'status') { setStatusText(evt.text || ''); return; }
    if (evt.type === 'tool') { setToolInfo({ phase: evt.phase || '', name: evt.name || 'tool', path: evt.path || null, context: evt.context || '' }); return; }
    if (evt.type === 'chunk') { setLiveAssistantText(liveRef.current + (evt.text || '')); return; }
    if (evt.type === 'file') {
      const writtenPath = evt.path || 'index.html';
      if (!codeDirtyRef.current) setSelectedFile(writtenPath);
      refreshAfterEngineFile(run.projectId, writtenPath,false,run.generation).catch(() => {});
      return;
    }
    if (evt.type === 'done') {
      const pid = run.projectId;
      const finalText = String(evt.reply || liveRef.current || '').trim() || '做好啦，去右边看看效果吧！';
      runningRef.current = null;
      setRunning(null); setStatusText(''); setToolInfo(null); setLiveAssistantText('');
      commitAssistant(run, finalText, { modelLabel: run.modelLabel || modelShort });
      notify(`${brand.persona}完成啦，快看看你的新作品吧 ✨`, 'success');
      (async () => {
        try { await refreshAfterEngineFile(pid, 'index.html',false,run.generation); await refreshProjectList(); } catch { /* ignore */ }
        const latest = projectRef.current;
        if (latest && latest.meta.id === pid&&(latest.fileGeneration??0)===run.generation) {
          if (DEFAULT_TITLES.includes(latest.meta.title)) {
            const quoted = String(run.instruction || '').match(/[「“"《]([^」”"》]{1,24})[」”"》]/);
            const newTitle = quoted ? quoted[1].trim() : '';
            if (newTitle) {
              try {
                const newMeta = await k.projects.rename({ id: pid, title: newTitle,expectedEpoch:session?.epoch,expectedGeneration:run.generation });
                const after = projectRef.current;
                if (after && after.meta.id === pid&&(after.fileGeneration??0)===run.generation) setCurrentProject({ ...after, meta: { ...after.meta, ...newMeta } });
                await refreshProjectList();
              } catch { /* ignore */ }
            }
          }
          if (pid === currentIdRef.current&&(projectRef.current?.fileGeneration??0)===run.generation) {
            const hasHtml = (projectRef.current?.files || []).some((f) => f.path === 'index.html');
            if (hasHtml && !codeDirtyRef.current) { setSelectedFile('index.html'); setPreviewVersion((v) => v + 1); if (stage !== 'code') setStage('preview'); }
          }
        }
      })();
      return;
    }
    if (evt.type === 'error') {
      const partial=liveRef.current.trim();const packageDenied=packageErrorMessage(evt.code),rateDenied=orgRateMessage(evt.code,evt.retry_after),blocked=rateDenied||packageDenied||protectedContentMessage(evt.code,evt.message);const msg=blocked||evt.message||'刚才卡了一下，再试一次吧。';
      runningRef.current = null; setRunning(null); setStatusText(''); setToolInfo(null); setLiveAssistantText('');
      commitAssistant(run, partial ? `${partial}\n\n⚠️ ${msg}` : `⚠️ ${msg}`, { error: true, modelLabel: run.modelLabel || modelShort });
      if(blocked){setDraft(old=>old.trim()?old:run.instruction);notify(blocked,'info');if(packageDenied)setModelOpen(true);}else notify(`这次没有完成，看看${brand.persona}说了什么`, 'error');
      refreshAfterEngineFile(run.projectId, 'index.html',false,run.generation).catch(() => {});
      return;
    }
    if (evt.type === 'cancelled' && runningRef.current === run) {
      const partial = liveRef.current.trim(); runningRef.current = null; setRunning(null); setStatusText(''); setToolInfo(null); setLiveAssistantText('');
      if (partial) commitAssistant(run, partial, { interrupted: true, modelLabel: run.modelLabel || modelShort });
    }
  };

  useEffect(()=>{
    if(!externalAllowed){
      mediaSeqRef.current++;setMediaTool(null);setMediaResult(null);setMediaBusy(false);
      if(runningRef.current?.realModel){void stopActive(true);notify(CONSENT_MESSAGE,'info');}
    }
    if(!mediaUploadAllowed){setVisionTool(null);setAsrTool(null);if(studentMedia){setMediaTool(null);mediaSeqRef.current++;}}
  },[externalAllowed,mediaUploadAllowed]);

  useEffect(()=>{
    if(asrTool?.mode==='dialogue'&&(voiceBlock||!contextCurrent(asrTool)))setAsrTool(null);
  },[voiceBlock,asrTool,session?.epoch,sessionIdentity,project?.fileGeneration]);
  async function send(instructionArg) {
    if(checkpointRef.current||conversationRef.current||engineStopRef.current)return;
    if(!access.ai){notify('当前账号没有 AI 创作权限，请联系机构管理员。','error');return;}
    if(activeModelUnavailable){notify(unavailableMessage,'error');setModelOpen(true);return;}
    const text=(typeof instructionArg==='string'?instructionArg:draft).trim();if(!text)return;
    if(runningRef.current){notify(`${brand.persona}正在创作，可以点「停止」或稍候。`,'info');return;}
    const cur=projectRef.current,c=chatContext(cur);if(!contextCurrent(c))return;
    if(chatRecord(c)?.error||chatRecord(c)?.pending){notify('请先等待或重新保存当前对话，再发送新的内容。','info');return;}
    if(cur.messages.length>=199||text.length>80000){notify('当前对话已接近本机保存上限，请先开启新对话，或缩短单条内容。','info');return;}
    const userMsg={role:'user',content:text,at:new Date().toISOString(),...(typeof instructionArg==='string'&&text!==draft.trim()?{suggested:true}:{})};
    const withUser={...cur,messages:[...cur.messages,userMsg]};setCurrentProject(withUser);
    if(typeof instructionArg!=='string'||instructionArg===draft.trim())setDraft('');
    const run={...c,requestId:'request-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2),taskId:null,sessionId:null,instruction:text,modelLabel:modelShort,realModel:!activeIsDemo};
    runningRef.current=run;setRunning({projectId:c.projectId,taskId:null});setStatusText('正在保存本机消息…');setToolInfo(null);setLiveAssistantText('');setStage('chat');setPlusOpen(false);setModelOpen(false);
    const saved=await queueChatWrite(c,withUser.messages);
    if(runningRef.current!==run||!contextCurrent(run))return;
    if(!saved.ok){runningRef.current=null;setRunning(null);setStatusText('');notify(`消息未完整保存，未发送给模型：${saved.error}`,'error');return;}
    setStatusText(`${brand.persona}正在思考…`);let res;
    try{res=await k.engine.start({projectId:c.projectId,instruction:text,requestId:run.requestId,expectedEpoch:c.epoch,expectedGeneration:c.generation});}
    catch(e){res={ok:false,error:e.message||'本机 Hermes 引擎没有响应'};}
    if(runningRef.current!==run||!contextCurrent(run)){if(res?.ok&&res.taskId)k.engine.cancel(engineCancelPayload({...run,taskId:res.taskId})).catch(()=>{});return;}
    if(res?.ok&&(res.projectId!==run.projectId||res.epoch!==run.epoch||res.generation!==run.generation||res.requestId!==run.requestId||run.taskId&&run.taskId!==res.taskId||run.sessionId&&run.sessionId!==res.sessionId)){
      k.engine.cancel(engineCancelPayload({...run,taskId:res.taskId})).catch(()=>{});res={ok:false,error:'创作回执与当前会话不一致，已请求停止。'};
    }
    if(!res?.ok){const raw=typeof res?.error==='string'?res.error:res?.error?.message||'Hermes 引擎暂时不可用，请稍后再试。';const code=res?.code||res?.error?.code,packageDenied=packageErrorMessage(code),rateDenied=orgRateMessage(code,res?.retry_after??res?.error?.retry_after),blocked=rateDenied||packageDenied||protectedContentMessage(code,raw);const msg=blocked||raw;runningRef.current=null;setRunning(null);setStatusText('');setToolInfo(null);commitAssistant(run,`⚠️ 哎呀，${brand.persona}现在开不了工：${msg}`,{error:true,modelLabel:run.modelLabel||modelShort});if(res?.code==='student_consent_required'||blocked)setDraft(old=>old.trim()?old:text);if(res?.code==='model_unavailable'||packageDenied){if(res.status?.models)onModelChange?.(res.status);setDraft(old=>old.trim()?old:text);setModelOpen(true);}if(cur.meta.classroom&&['meeting_unavailable','meeting_ended','meeting_cap_reached','meeting_usage_unknown','not_in_class','not_joined','invalid_classroom'].includes(res?.code))setDraft(text);notify(msg,'error');return;}
    run.taskId=res.taskId;run.sessionId=res.sessionId||null;run.modelLabel=res.modelLabel||modelShort;setRunning({projectId:c.projectId,taskId:res.taskId,sessionId:run.sessionId});
  }

  async function createNew() {
    if(checkpointRef.current||conversationRef.current){notify('请先关闭当前管理窗口，再新建作品。','info');return;}
    if(!startFileMutation())return;
    if (runningRef.current) await stopActive(true);
    try {
      await flushChat(chatContext());
      const c = await k.projects.create({ title: '新会话',expectedEpoch:session?.epoch });
      await refreshProjectList();
      await openProject(c.meta.id);
      if(mountedRef.current&&currentIdRef.current===c.meta.id)setTimeout(() => textareaRef.current?.focus(), 80);
    } catch (e) { notify('创建失败：' + (e.message || '未知错误'), 'error'); } finally { finishFileMutation(); }
  }

  async function removeCurrent() {
    const cur = projectRef.current; if (!cur||checkpointRef.current||conversationRef.current||fileMutationRef.current) return;
    const name = cur.meta.title;
    if (!window.confirm(`把《${name}》移到回收站吗？\n（本机项目会移走；已经同步到云端的版本不会被删除）`)) return;
    if(!startFileMutation())return;
    if (runningRef.current?.projectId === cur.meta.id) await stopActive(true);
    try {
      await flushChat(chatContext(cur));
      await k.projects.delete({ id: cur.meta.id,expectedEpoch:session?.epoch,expectedGeneration:cur.fileGeneration??0 });
      let list = await refreshProjectList();
      if (!list.length) { await k.projects.create({ title: '新会话',expectedEpoch:session?.epoch }); list = await refreshProjectList(); }
      notify(`《${name}》已移到回收站`, 'info');
      await openProject(list[0].id);
    } catch (e) { notify('删除失败：' + (e.message || '未知错误'), 'error'); } finally{finishFileMutation();}
  }

  async function beginCloudLease(cur,operation){
    if(!k.projects.beginSync)return null; // actual main/preload requires the lease; legacy mocks don't implement it
    const r=await k.projects.beginSync({id:cur.meta.id,expectedEpoch:session?.epoch,expectedGeneration:cur.fileGeneration??0,operation});
    if(!r?.ok||typeof r.data?.lockId!=='string'||!r.data.lockId)throw new Error(r?.error?.message||r?.error||'作品正在执行其他操作，请稍后再试。');
    return r.data.lockId;
  }
  async function endCloudLease(pid,lockId){if(lockId)await k.projects.endSync({id:pid,expectedEpoch:session?.epoch,lockId}).catch(()=>{});}
  async function syncToCloud() {
    if(!access.workManage){notify('当前账号没有同步作品权限。','error');return;}
    if (checkpointRef.current||conversationRef.current||syncLockRef.current||publishLockRef.current||fileMutationRef.current||loadError) return;
    const cur = projectRef.current; if (!cur) return;
    if (runningRef.current) { notify(`等${brand.persona}写完再同步吧，或者先点「停止」`, 'info'); return; }
    if (cur.meta.cloudStatus === 'taken_down') { notify('这个作品已被平台下架，暂时不能同步', 'error'); return; }
    if (!(cur.files || []).length) { notify(`还没有作品文件，先和${brand.persona}一起做一个吧`, 'info'); return; }
    syncLockRef.current=true;setSyncing(true);let lockId=null;
    try {
      lockId=await beginCloudLease(cur,'sync');
      if(cur.meta.cloudWorkId && !await reconcileCloud(cur.meta,cur.meta.id,cur.fileGeneration??0))throw new Error('当前账号无法修改此云端绑定，请确认作品归属。');
      const snapshot = await k.projects.readSnapshot({ id: cur.meta.id,expectedEpoch:session?.epoch,expectedGeneration:cur.fileGeneration??0,...(lockId?{lockId}:{}) });
      if (!snapshot.length) throw new Error('尚无可备份的作品文件');
      const paths=snapshot.map(f=>f.path.toLowerCase());const kind=paths.includes('index.html')?'web':paths.some(p=>p.endsWith('.py'))?'python':paths.some(p=>/\.(cpp|cc|cxx|c|h)$/.test(p))?'cpp':paths.some(p=>/\.(mp4|mov|webm)$/.test(p))?'video':paths.some(p=>/\.(wav|mp3|aac|m4a|ogg|flac)$/.test(p))?'audio':paths.some(p=>/\.(png|jpg|jpeg|gif|webp)$/.test(p))?'image':'doc';
      const title = cur.meta.title || '我的创意作品';
      const worksRes = await requestWorkspaceCloud(k,'/api/org/cloud/works', { method: 'POST',expectedEpoch:session?.epoch,...(lockId?{projectId:cur.meta.id,lockId}:{}), body: { project_id: cur.meta.id, title, kind, ...classroomSyncFields(cur.meta), ...(cur.meta.cloudWorkId ? {} : { description: brandText('在咔咔创客里保存的创意作品。') }) } });
      if(!canUseWork(session,worksRes.data)||(cur.meta.cloudWorkId&&Number(worksRes.data.id)!==Number(cur.meta.cloudWorkId)))throw new Error('服务器没有确认当前账号是作品所有者。');
      if(!workMatchesClassroom(cur.meta,worksRes.data))throw new Error('服务器未确认课堂作品来源一致，已停止上传文件。');
      if(!mountedRef.current)return;
      const workId = worksRes.data.id;
      const revRes = await requestWorkspaceCloud(k,`/api/org/cloud/works/${workId}/revisions`, { method: 'POST',expectedEpoch:session?.epoch,...(lockId?{projectId:cur.meta.id,lockId}:{}), body: { files: snapshot.map((f) => ({ path: f.path, content: f.content, encoding:f.encoding||'utf8',...(Number.isSafeInteger(f.size)?{size:f.size}:{}),...(typeof f.sha256==='string'?{sha256:f.sha256}:{}) })), note: `来自本机项目《${cur.meta.title}》` } });
      const number = revRes.revision?.number ?? revRes.data?.current_revision?.number ?? 0;
      const statusMap = { draft: 'synced', published: 'published', taken_down: 'taken_down' };
      await persistCloud(cur.meta.id, { cloudWorkId: workId, cloudRevision: number, cloudPublishedRevision: revRes.data?.published_revision?.number ?? null, cloudStatus: statusMap[revRes.data?.status] || 'synced' },cur.fileGeneration??0);
      if(mountedRef.current)setBindingAccess(old=>({...old,[cur.meta.id]:'owner'}));
      notify(`已同步到云端：版本 r${number}（同步不等于发布哦）`, 'success');
    } catch (e) {
      if (e.code === 'work_taken_down') await persistCloud(cur.meta.id, { cloudStatus: 'taken_down' },cur.fileGeneration??0).catch(() => {});
      notify(`同步失败：${e.message}`, 'error');
    } finally {await endCloudLease(cur.meta.id,lockId);syncLockRef.current=false;if(mountedRef.current)setSyncing(false); }
  }

  async function publish() {
    if(!access.workManage){notify('当前账号没有发布作品权限。','error');return;}
    const cur = projectRef.current; if(cur&&!cur.files?.some(f=>f.path==='index.html')){notify('当前作品没有网页预览入口，可同步作为私有备份，不从此处发布至社区。','info');return;} if (!cur||publishing||checkpointRef.current||conversationRef.current||syncLockRef.current||publishLockRef.current||fileMutationRef.current||loadError) return;
    if (!cur.meta.cloudWorkId || !cur.meta.cloudRevision) { notify('先点「同步到云端」，再把云端版本发布到社区', 'info'); return; }
    if (runningRef.current) { notify(`${brand.persona}还在写，等完成后再发布吧`, 'info'); return; }
    publishLockRef.current=true;setPublishing(true);let lockId=null;
    try {
      lockId=await beginCloudLease(cur,'publish');
      if(!await reconcileCloud(cur.meta,cur.meta.id,cur.fileGeneration??0))throw new Error('服务器未确认当前账号可以发布该作品。');
      const r = await requestWorkspaceCloud(k,`/api/org/cloud/works/${cur.meta.cloudWorkId}/publish`, { method: 'POST',expectedEpoch:session?.epoch,...(lockId?{projectId:cur.meta.id,lockId}:{}), body: {} });
      const pubNo = r.data?.published_revision?.number ?? cur.meta.cloudRevision;
      await persistCloud(cur.meta.id, { cloudStatus: 'published', cloudPublishedRevision: pubNo, cloudRevision: r.data?.current_revision?.number ?? cur.meta.cloudRevision },cur.fileGeneration??0);
      notify(`已发布到机构作品社区（r${pubNo}）🎉`, 'success');
    } catch (e) {
      if (e.code === 'work_taken_down') await persistCloud(cur.meta.id, { cloudStatus: 'taken_down' },cur.fileGeneration??0).catch(() => {});
      notify(`发布失败：${e.message}`, 'error');
    } finally { await endCloudLease(cur.meta.id,lockId);publishLockRef.current=false;if(mountedRef.current)setPublishing(false); }
  }

  async function unpublish() {
    if(!access.workManage){notify('当前账号没有撤回作品权限。','error');return;}
    const cur = projectRef.current; if (!cur||publishing||checkpointRef.current||conversationRef.current||syncLockRef.current||publishLockRef.current||fileMutationRef.current||loadError) return;
    if (!window.confirm('把这个作品从社区收回来吗？\n收回后同学们就看不到了，云端保存的版本仍会保留。')) return;
    publishLockRef.current=true;setPublishing(true);let lockId=null;
    try {
      lockId=await beginCloudLease(cur,'unpublish');
      if(!await reconcileCloud(cur.meta,cur.meta.id,cur.fileGeneration??0))throw new Error('服务器未确认当前账号可以撤回该作品。');
      await requestWorkspaceCloud(k,`/api/org/cloud/works/${cur.meta.cloudWorkId}/unpublish`, { method: 'POST',expectedEpoch:session?.epoch,...(lockId?{projectId:cur.meta.id,lockId}:{}), body: {} });
      await persistCloud(cur.meta.id, { cloudStatus: 'synced', cloudPublishedRevision: null },cur.fileGeneration??0);
      notify('已从社区撤回，现在只有云端草稿啦', 'success');
    } catch (e) { notify(`撤回失败：${e.message}`, 'error'); }
    finally { await endCloudLease(cur.meta.id,lockId);publishLockRef.current=false;if(mountedRef.current)setPublishing(false); }
  }

  async function saveCode(silent = false) {
    const cur = projectRef.current; const filePath = activeEditorPath;
    if (!cur || savingCode || !filePath||!startFileMutation()) return false;
    setSavingCode(true);
    try {
      const saved=await k.projects.write({ id: cur.meta.id, path: filePath, content: code,expectedEpoch:session?.epoch,expectedGeneration:cur.fileGeneration??0 });
      if(saved?.ok===false)throw new Error(saved.error?.message||saved.error||'保存失败');
      if (projectRef.current?.meta.id===cur.meta.id&&(projectRef.current.fileGeneration??0)===(cur.fileGeneration??0)&&editorPathRef.current === filePath) {
        codeDirtyRef.current = false; setCodeDirty(false); setCodeStale(false); setCodeError('');
      }
      setPreviewVersion((v) => v + 1); await refreshAfterEngineFile(cur.meta.id, filePath,false,cur.fileGeneration??0);
      if (!silent) notify(filePath === 'index.html' ? '代码已保存，右边预览已刷新 ✨' : `${filePath} 已保存`, 'success');
      return true;
    } catch (e) { setCodeError(e.message || '保存失败'); if (!silent) notify('保存失败：' + (e.message || '未知错误'), 'error'); return false; }
    finally { finishFileMutation();if (mountedRef.current) setSavingCode(false); }
  }

  async function newTextFile() {
    const cur = projectRef.current; if (!cur||!startFileMutation()) return;
    try {
      let name = `随手记-${(cur.files || []).length + 1}.txt`; let i = 1;
      while ((cur.files || []).some((f) => f.path === name)) { i += 1; name = `随手记-${(cur.files || []).length + i}.txt`; }
      const saved=await k.projects.write({ id: cur.meta.id, path: name, content: '我的新想法：\n',expectedEpoch:session?.epoch,expectedGeneration:cur.fileGeneration??0 });if(saved?.ok===false)throw new Error(saved.error?.message||saved.error||'创建失败');
      await refreshFiles(cur.meta.id,cur.fileGeneration??0);if(currentIdRef.current===cur.meta.id&&(projectRef.current?.fileGeneration??0)===(cur.fileGeneration??0)){setSelectedFile(name); setStage('code');} notify(`已创建 ${name}`, 'success');
    } catch (e) { notify('新建文件失败：' + e.message, 'error'); } finally{finishFileMutation();}
  }
  async function newFolder() {
    const cur = projectRef.current; if (!cur||!startFileMutation()) return;
    try {
      const name = `素材-${Date.now().toString().slice(-4)}`;
      const created=await k.projects.mkdir({ id: cur.meta.id, path: name,expectedEpoch:session?.epoch,expectedGeneration:cur.fileGeneration??0 });if(created?.ok===false)throw new Error(created.error?.message||created.error||'创建失败');
      await refreshProjectList(); notify(`已创建文件夹「${name}」（空文件夹暂不在文件列表显示）`, 'success');
    } catch (e) { notify('新建文件夹失败：' + e.message, 'error'); } finally{finishFileMutation();}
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
  const hasTextFile = files.some((f) => isTextFilePath(f.path));
  const runningHere = Boolean(running && running.projectId === currentIdRef.current);
  const activeRun = runState&&runContextCurrent(runState)&&(!runState.mode||runState.mode!=='native'||nativeAllowed)?runState:null;
  const runBusy = isRunBusy(activeRun);
  let runStatusText = '就绪';
  let runStatusTone = 'ready';
  if (activeRun) {
    const map = { preparing:['准备源码…','busy'],starting: ['正在启动…', 'busy'], running: ['运行中', 'busy'], stopping: ['正在停止…', 'busy'], exited: ['已完成', 'ok'], failed: ['运行出错', 'bad'], error: ['运行失败', 'bad'],timeout:['运行超时','bad'],limit:['输出达到上限','bad'], stopped: ['已停止', 'idle'] };
    runStatusText = map[activeRun.status]?.[0] || '就绪';
    runStatusTone = map[activeRun.status]?.[1] || 'ready';
  }
  const cloudStatus = meta.cloudStatus || 'local';
  const curRev = Number(meta.cloudRevision || 0);
  const pubRev = meta.cloudPublishedRevision ?? null;
  const isPublished = cloudStatus === 'published';
  const newerPublished = isPublished && curRev > (pubRev || 0);
  const bindingAllowed=!meta.cloudWorkId||bindingAccess[meta.id]==='owner';
  const cloudWrite=access.workManage&&bindingAllowed;
  const canPublish = cloudWrite && Boolean(meta.cloudWorkId && curRev) && cloudStatus !== 'taken_down' && cloudStatus !== 'unknown_error' && (!isPublished || newerPublished);
  let statusLabel = '仅保存在本机';
  if (cloudStatus === 'synced') statusLabel = curRev ? `已同步云端 · r${curRev}（未发布）` : '已同步云端（未发布）';
  if (isPublished) statusLabel = `已发布到社区 · r${pubRev ?? curRev}${newerPublished ? `（新版本 r${curRev} 待发布）` : ''}`;
  if (cloudStatus === 'taken_down') statusLabel = '平台已下架';
  if (cloudStatus === 'unknown_error') statusLabel = '云端状态异常';
  if(meta.cloudWorkId&&!bindingAllowed)statusLabel=bindingAccess[meta.id]==='denied'?'当前账号无权修改此云端作品':bindingAccess[meta.id]==='unavailable'?'暂时无法确认云端权限':'正在确认云端权限…';
  const runStartDisabled=Boolean(!pythonAllowed||runBusy||savingCode||runningHere||engineStopping||fileMutation||syncing||publishing||opening||checkpointTool||conversationTool||mediaBusy);
  const chatRecordView=chatSaveView?.key===chatKey(chatContext(project))?chatSaveView:null;
  const conversationVisible=Boolean(conversationAllowed&&conversationTool&&conversationCurrent(conversationTool));
  const conversationBlocked=Boolean(fileMutation||syncing||publishing||runningHere||engineStopping||runBusy||savingCode||deletingFile||loading||opening||loadError||codeDirty||mediaBusy||sharingTool||visionTool||asrTool||referenceTool||knowledgeTool||teachingTool||mediaTool||materialsOpen||modelBusy||checkpointTool);
  const checkpointBusy=Boolean(conversationTool||chatRecordView?.pending||fileMutation||syncing||publishing||runningHere||engineStopping||runBusy||savingCode||deletingFile||loading||opening||loadError||mediaBusy||sharingTool||visionTool||asrTool||referenceTool||knowledgeTool||teachingTool||mediaTool||materialsOpen);
  const checkpointReason=codeDirty?'当前编辑有未保存的修改。请关闭检查点，先保存代码或明确取消未保存修改，再继续。':checkpointBusy?'作品正在加载、创作、运行、写入或同步，请等待结束后再操作检查点。':'';
  const checkpointVisible=Boolean(checkpointAllowed&&checkpointTool&&checkpointTool.projectId===meta.id&&checkpointTool.epoch===session?.epoch&&isCheckpointCurrent(checkpointTool));
  const workspaceTag = `U-${String(user?.id || '0000').padStart(4, '0')}`;
  const codeLines = code ? code.split('\n').length : 0;
  const toolBusy = toolInfo && ['preparing', 'start', 'progress'].includes(toolInfo.phase);
  const toolLabel = !toolInfo ? '' : toolInfo.phase === 'complete' ? `已写入 ${toolInfo.path || '作品文件'}` : toolInfo.phase === 'start' ? `正在写入 ${toolInfo.path || '作品文件'}…` : '正在准备作品文件…';

  async function copyWorkspaceId() {
    try { await navigator.clipboard.writeText(project?.meta?.id || workspaceTag); notify('工作区编号已复制', 'success'); }
    catch { notify('复制失败，请手动选择编号', 'error'); }
  }
  function scrollToCloud() { rightScrollRef.current?.querySelector('.km-cloud-card')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
  function openMaterials() { if(access.ai){setPlusOpen(false);setAsrTool(null);setMaterialsOpen({kind:'inspiration'});} }
  function openCreativeMaterials(){
    const c=chatContext();if(!access.creativeMaterials||!contextCurrent(c)||workspaceFileBusy()||codeDirtyRef.current||checkpointRef.current||conversationRef.current||sharingTool||visionTool||asrTool||knowledgeTool||teachingTool||mediaTool)return;
    setPlusOpen(false);setMaterialsOpen({kind:'library',context:c});
  }
  async function creativeImported(_result,c){if(contextCurrent(c))await refreshFiles(c.projectId,c.generation);}


  return (
    <div className="km-workspace">
      <section className="km-center" inert={checkpointVisible||conversationVisible?'':undefined}>
        <div className="km-docbar">
          <div className="km-doc-id">
            <span className="km-doc-name" title={meta.title}>{meta.title || '新会话'}</span>
            {meta.classroom&&<span className="km-cloud-pill synced" aria-label="课堂作品来源" title={meta.classroom.title}>课堂作品 · {meta.classroom.className}</span>}
            {(meta.cloudWorkId || cloudStatus !== 'local') && <span className={`km-cloud-pill ${STATUS_META[cloudStatus] || 'local'}`}><i />{statusLabel}</span>}
            {runningHere && <span className="km-working"><span className="km-spin" />{brand.persona}正在创作</span>}
          </div>
          {conversationAllowed&&meta.id&&<div className="km-conversation-actions"><button type="button" aria-label="新建对话" disabled={conversationBlocked} title={conversationBlocked?'请先完成运行、同步或保存未保存编辑':'在当前作品内开始新对话，不创建新作品'} onClick={()=>openConversation('new')}><Icon name="message" size={13}/>新建对话</button><button type="button" aria-label="历史对话" disabled={conversationBlocked} onClick={()=>openConversation('history')}><Icon name="clock" size={13}/>历史对话</button></div>}
          <div className="km-stage-tabs" role="tablist" aria-label="工作区视图">
            <button type="button" role="tab" aria-selected={stage === 'chat'} className={stage === 'chat' ? 'active' : ''} onClick={() => setStage('chat')}><Icon name="message" size={14} />对话</button>
            <button type="button" role="tab" aria-selected={stage === 'preview'} className={stage === 'preview' ? 'active' : ''} disabled={!hasIndex||codeDirty} onClick={() => { setSelectedFile('index.html'); setStage('preview'); }}><Icon name="play" size={13} />预览</button>
            <button type="button" role="tab" aria-selected={stage === 'code'} className={stage === 'code' ? 'active' : ''} disabled={!hasTextFile} onClick={() => setStage('code')}><Icon name="code" size={14} />代码</button>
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
                  <Mascot size={168} />
                  <h1>准备好创作了吗？</h1>
                  <p className="km-welcome-tip">可以试试：{GREETING_PROMPTS.map((it, i) => (
                    <React.Fragment key={it.text}><button type="button" className="km-inline-suggest" disabled={!access.ai||activeModelUnavailable||Boolean(chatRecordView?.error||chatRecordView?.pending)||messages.length>=199} onClick={() => send(it.prompt)}>{`「${it.text}」`}</button>{i < GREETING_PROMPTS.length - 1 ? '、' : '。'}</React.Fragment>
                  ))}</p>
                  <div className="km-welcome-badges"><span><i className="km-dot green" />Hermes Agent 已就绪</span><span>·</span><span>作品只保存在这台电脑</span></div>
                </div>
              ) : (
                <div className="km-chat-scroll" aria-label={`与${brand.persona}的对话`}>
                  <div className="km-chat-inner">
                    {messages.map((m, i) => m.role === 'user' ? (
                      <div className="km-msg user" key={`${m.at || i}-${i}`}><div className="km-bubble user-bubble">{m.content}</div></div>
                    ) : (
                      <div className="km-msg assistant" key={`${m.at || i}-${i}`}>
                        <div className="km-ai-avatar"><Mascot size={34} /></div>
                        <div className="km-ai-body"><div className="km-ai-name">{brand.persona} <small>{m.modelLabel ? `Hermes Agent · ${m.modelLabel}` : brandText('咔咔创客的创意搭档')}</small></div><div className={`km-bubble ai-bubble ${m.error ? 'is-error' : ''}`}>{m.content}{m.interrupted && <span className="km-interrupted">已停止</span>}</div></div>
                      </div>
                    ))}
                    {runningHere && (
                      <div className="km-msg assistant">
                        <div className="km-ai-avatar"><Mascot size={34} /></div>
                        <div className="km-ai-body">
                          <div className="km-ai-name">{brand.persona} <small>Hermes Agent · {modelShort}</small></div>
                          {toolBusy && <div className="km-tool-chip"><span className="km-spin" /><Icon name="terminal" size={13} /><span>{toolLabel}</span></div>}
                          <div className="km-bubble ai-bubble streaming">{liveText || statusText || `${brand.persona}正在思考…`}<span className="km-caret" /></div>
                        </div>
                      </div>
                    )}
                    <div ref={endRef} />
                  </div>
                </div>
              )}

              {chatRecordView?.error&&<div className="conversation-save-alert" role="alert"><span>对话尚未完整保存：{chatRecordView.error}。未保存内容仍在当前界面；请重新保存后再发送或开启新对话。</span><button type="button" className="km-ghost-btn" disabled={Boolean(chatRecordView.pending||runningHere)} onClick={retryCurrentConversation}>重新保存当前对话</button></div>}
              {messages.length>=199&&<div className="conversation-save-alert">当前对话已接近200条保存上限，请先新建对话并保留历史。</div>}
              {access.ai?<div className="km-composer-wrap">
                {entitlementNotice?<div className="km-input-hint" role="status" data-testid="package-entitlement-status" style={{padding:'5px 8px',lineHeight:1.5}}><span>{entitlementNotice}</span></div>:null}
                <div className="km-quick-row" aria-label="创作工具">
                  {MEDIA_TOOLS.map(tool=>{
                    const block=!externalAllowed||studentMedia&&tool.kind!=='video'&&!mediaUploadAllowed?CONSENT_MESSAGE:
                      paidBlock(tool.slot)||(studentMedia&&tool.slot==='kaka-podcast'?'学生播客尚未接入人工审核。':null);
                    return <button type="button" key={tool.slot} className="km-tool-btn" disabled={Boolean(block)} title={block||undefined}
                      onClick={()=>openMediaTool(tool)}><Icon name={tool.icon} size={16}/>{tool.label}</button>;
                  })}
                </div>
                <div ref={composerRef} className={`km-composer ${runningHere ? 'is-running' : ''}`}>
                  {plusOpen && (
                    <div className="km-pop km-plus-pop" role="group" aria-label="添加附件与工具">
                      <button type="button" className="km-tool-btn" aria-label="添加图片" disabled={!mediaUploadAllowed||Boolean(visionBlock)||!engine?.visionModel||!project?.meta?.id||opening||loading||!Number.isSafeInteger(session?.epoch)} title={!mediaUploadAllowed?CONSENT_MESSAGE:visionBlock||(engine?.visionModel?'只理解明确选择的一张图片':'图片理解尚未配置，请刷新模型目录或联系老师')} onClick={openVisionTool}><Icon name="image" size={15}/>添加图片{!engine?.visionModel?'（未开通）':''}</button>
                      {['teacher','org_admin'].includes(session?.user?.role)&&k.referenceMedia?.config&&<button type="button" className="km-tool-btn" aria-label="参考图创作" disabled={!project?.meta?.id||opening||loading||runningHere||runBusy||syncing||publishing||mediaBusy} title="已核实真实图生图与参考图视频" onClick={openReferenceTool}><Icon name="image" size={15}/>参考图创作</button>}
                      {knowledgeAllowed&&<button type="button" className="km-tool-btn" aria-label="知识库" disabled={!project?.meta?.id||opening||loading||!Number.isSafeInteger(session?.epoch)} title="检索授权知识、明确选择引用片段" onClick={openKnowledgeTool}><Icon name="book" size={15}/>知识库</button>}
                      {teachingAllowed&&<button type="button" className="km-tool-btn" aria-label="教学工具" disabled={!project?.meta?.id||opening||loading||!Number.isSafeInteger(session?.epoch)} title="官方只读课时概要、课堂计时及文本技能" onClick={openTeachingTool}><Icon name="clock" size={15}/>教学工具</button>}
                      {access.creativeMaterials&&<button type="button" disabled={Boolean(workspaceFileBusy()||codeDirty||!meta.id)} onClick={openCreativeMaterials}><Icon name="layers" size={15}/>创意素材库</button>}{access.ai&&<button type="button" onClick={openMaterials}><Icon name="sparkles" size={15}/>灵感模板</button>}
                    </div>
                  )}
                  {modelOpen && (
                    <div className="km-pop km-model-pop" role="dialog" aria-label="模型与思考设置">
                      <div className="km-model-columns">
                        <div className="km-model-list-col">
                          <div className="km-model-search">
                            <input type="search" value={modelQuery} onChange={(e) => setModelQuery(e.target.value)} placeholder="搜索模型" aria-label="搜索模型" autoFocus />
                          </div>
                          <div className="km-model-list" role="listbox" aria-label="可用模型">
                            {activeModelUnavailable&&<div className="km-model-empty" role="alert">{unavailableMessage}</div>}
                            {cloudProviders.map(provider=><React.Fragment key={provider}>
                              <div className="km-model-provider">{PROVIDER_LABELS[provider]||provider}</div>
                              {cloudModels.filter(m=>m.provider===provider).map(m=>{
                                const selected=m.id===activeModelId&&!activeModelUnavailable;
                                const rowName=m.upstream_model||m.id;
                                return <button type="button" key={m.id} role="option" aria-selected={selected} title={m.description||m.label}
                                  className={`km-model-option ${selected?'active':''}`} disabled={!externalAllowed||Boolean(paidBlock(m.id))||runningHere||modelBusy} onClick={()=>switchModel(m.id)}>
                                  <b>{rowName}</b>
                                  {selected&&thinkingEnabled&&<span className="km-model-effort">· {REASONING_LABEL[currentEffort]}</span>}
                                </button>;
                              })}
                            </React.Fragment>)}
                            {localModels.length > 0 && <div className="km-model-provider">LOCAL</div>}
                            {localModels.map((m) => {
                              const selected = m.id === activeModelId;
                              return <button type="button" key={m.id} role="option" aria-selected={selected} title={m.description || m.label}
                                className={`km-model-option ${selected ? 'active' : ''}`} disabled={runningHere || modelBusy} onClick={() => switchModel(m.id)}>
                                <b>kaka-local</b>
                              </button>;
                            })}
                            {matchedModels.length === 0 && <div className="km-model-empty">没有匹配的模型</div>}
                          </div>
                          <div className="km-model-list-foot">
                            <button type="button" className="km-model-refresh" disabled={runningHere || modelBusy} onClick={refreshModels}>
                              <Icon name="refresh" size={14} /><span>{refreshingModels ? '正在刷新…' : '刷新模型'}</span>
                            </button>
                          </div>
                        </div>
                        <div className="km-reasoning-col">
                          <div className="km-reasoning-heading"><span>选项</span>{reasoningSaving && <small>正在应用…</small>}</div>
                          <div className="km-reasoning-row">
                            <span>思考</span>
                            <button type="button" role="switch" aria-label="思考" aria-checked={thinkingEnabled} className="km-reasoning-switch"
                              disabled={!activeSupportsReasoning || runningHere || modelBusy} onClick={() => saveReasoning({ thinking: !thinkingEnabled })}><i /></button>
                          </div>
                          <div className="km-reasoning-divider" />
                          <div className="km-reasoning-title">推理强度</div>
                          <div className="km-reasoning-levels" role="radiogroup" aria-label="推理强度">
                            {offeredEfforts.map((e) => {
                              const selected = thinkingEnabled && currentEffort === e.id;
                              return <button type="button" key={e.id} role="radio" aria-checked={selected} className={selected ? 'active' : ''}
                                disabled={!activeSupportsReasoning || !thinkingEnabled || runningHere || modelBusy} onClick={() => saveReasoning({ effort: e.id })}>
                                <span>{e.label}</span>{selected && <Icon name="check" size={17} />}
                              </button>;
                            })}
                          </div>
                          {!activeSupportsReasoning && <div className="km-reasoning-unavailable">{activeModelUnavailable?'所选模型不可用，请重新选择':activeIsDemo ? '本地演示模型不提供思考设置' : '当前模型不提供思考设置'}</div>}
                          {activeSupportsReasoning && !thinkingEnabled && <div className="km-reasoning-unavailable">开启思考后，可选择推理强度</div>}
                        </div>
                      </div>
                      <div className="km-model-source">
                        {activeModelUnavailable?unavailableMessage:activeIsDemo ? '本地离线演示：kaka-local 不联网、不调用外部 API。' : `由${brand.short_name}云端网关调用 ${activeProviderLabel}；API Key 仅保存在云端。${activeSupportsReasoning ? '修改模型或思考设置会重启本地网关。' : '切换模型会重启本地网关，当前模型不提供思考设置。'}`}{engine?.modelCatalogError ? ` ${engine.modelCatalogError}` : ''}
                      </div>
                    </div>
                  )}
                  <textarea ref={textareaRef} id="km-prompt" aria-label={`跟${brand.persona}说说你想做什么`} rows={1} value={draft} placeholder={`跟${brand.persona}说说你想做什么`} disabled={runningHere}
                    onChange={(e) => { setDraft(e.target.value); const el = e.target; el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, 120) + 'px'; }}
                    onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!runningRef.current) send(); } }}
                  />
                  <div className="km-composer-bar">
                    <button type="button" className="km-plus-btn" title="添加附件与工具" aria-label="添加附件与工具" aria-expanded={plusOpen} onClick={() => { setPlusOpen((v) => !v); setModelOpen(false); }}><Icon name="plus" size={21} /></button>
                    <span className="km-input-hint">{runningHere ? `${brand.persona}正在用 Hermes 处理…` : 'Enter 发送 · Shift + Enter 换行'}</span>
                    <div className="km-composer-right">
                      <button type="button" className="km-model-btn" aria-label="选择模型" aria-haspopup="dialog" aria-expanded={modelOpen} disabled={runningHere || modelBusy} title={runningHere ? '创作进行中，暂时不能切换模型' : '选择模型与思考设置'} onClick={() => { setModelOpen((v) => !v); setModelQuery(''); setPlusOpen(false); }}><span className={`km-model-dot ${activeIsDemo||activeModelUnavailable ? '' : 'is-real'}`} /><span className="km-model-short">{switchingModel ? '正在切换…' : modelShort}</span>{activeSupportsReasoning&&<span>· {thinkingEnabled?REASONING_LABEL[currentEffort]+'思考':'关闭思考'}</span>}<Icon name="chevronDown" size={13} /></button>
                      <button type="button" className="km-tool-icon" aria-label="语音转文字" disabled={!mediaUploadAllowed||Boolean(paidBlock('kaka-asr'))||!engine?.asrModel||!k.asr?.config||!k.asr?.transcribe||!project?.meta?.id||opening||loading||runningHere||runBusy||syncing||publishing||mediaBusy||!Number.isSafeInteger(session?.epoch)} title={!mediaUploadAllowed?CONSENT_MESSAGE:paidBlock('kaka-asr')||(engine?.asrModel?'语音听写 · 确认录音后转为文字，可追加至草稿':'语音听写尚未配置，请刷新模型目录或联系老师')} onClick={openAsrTool}><Icon name="mic" size={19}/></button>
                      {runningHere ? (
                        <button type="button" className="km-send-btn stop" title="停止生成" aria-label="停止生成" onClick={() => stopActive(false)}><Icon name="stop" size={12} fill="currentColor" /></button>
                      ) : !draft.trim() ? (
                        <button type="button" className="km-send-btn voice" aria-label="语音对话" title={voiceBlock||'语音对话'}
                          disabled={Boolean(voiceBlock||workspaceFileBusy()||!meta.id)} onClick={openVoiceDialogue}><Icon name="audio" size={21}/></button>
                      ) : (
                        <button type="button" className="km-send-btn" title="发送" aria-label="发送" disabled={!draft.trim()||activeModelUnavailable||Boolean(chatRecordView?.error||chatRecordView?.pending)||messages.length>=199} onClick={() => send()}><Icon name="send" size={16} /></button>
                      )}
                    </div>
                  </div>
                </div>
                <div className="km-composer-foot"><span>{activeModelUnavailable?<Icon name="alert" size={13}/>:<i className="km-dot green" />}{activeModelUnavailable?'所选模型不可用':'由 Hermes Agent 驱动'}</span><span>·</span><span>{modelFooter}</span></div>
              </div>:<div className="km-permission-note"><p className="km-input-hint">当前账号未开通 AI 创作权限。可继续编辑和预览本机作品，请联系机构管理员。</p>{knowledgeAllowed&&<button type="button" className="km-tool-btn" aria-label="知识库" disabled={!project?.meta?.id||opening||loading||!Number.isSafeInteger(session?.epoch)} onClick={openKnowledgeTool}><Icon name="book" size={15}/>知识库（只读）</button>}{teachingAllowed&&<button type="button" className="km-tool-btn" aria-label="教学工具" disabled={!project?.meta?.id||opening||loading||!Number.isSafeInteger(session?.epoch)} onClick={openTeachingTool}><Icon name="clock" size={15}/>教学工具</button>}</div>}
            </div>
          ) : stage === 'preview' ? (
            <div className="km-preview-stage">
              <div className="km-browser-bar">
                <div className="km-traffic"><i /><i /><i /></div>
                <button type="button" className="km-icon-btn" title="刷新预览" aria-label="刷新预览" onClick={() => setPreviewVersion((v) => v + 1)}><Icon name="refresh" size={14} /></button>
                <div className="km-url"><Icon name="lock" size={11} /><span>kaka://{meta.id || 'workspace'}/index.html</span><span className="km-url-ver">?v={previewVersion}</span></div>
                <button type="button" className="km-code-hint" onClick={() => { setSelectedFile('index.html'); setStage('code'); }}><Icon name="code" size={13} />编辑代码</button>
              </div>
              {hasIndex ? (
                <iframe key={`${meta.id}-${previewVersion}`} className="km-preview-frame" title="作品实时预览" src={`kaka://${meta.id}/index.html?v=${previewVersion}`} sandbox="allow-scripts allow-same-origin allow-modals allow-forms allow-popups" />
              ) : (
                <div className="km-center-state compact"><Icon name="code" size={30} /><h3>还没有可以预览的作品</h3><p>切回「对话」，告诉{brand.persona}你想做什么吧。</p><button type="button" className="km-btn" onClick={() => setStage('chat')}>回到对话</button></div>
              )}
              <button type="button" className="km-preview-chat-fab" onClick={() => setStage('chat')}><Icon name="message" size={14} />继续和{brand.persona}聊</button>
            </div>
          ) : (
            <div className="km-code-stage">
              <div className="km-code-head">
                <div><Icon name={isPythonPath(activeEditorPath) ? 'terminal' : 'fileCode'} size={15} /><b>{activeEditorPath || '未选择文件'}</b>{codeDirty && <span className="km-dirty">● 未保存</span>}{codeStale && <span className="km-stale">{brand.persona}刚更新了磁盘文件，保存会覆盖它</span>}</div>
                <div>{codeDirty&&<button type="button" className="km-ghost-btn" disabled={savingCode} onClick={()=>{if(!window.confirm('取消当前未保存的编辑，重新读取磁盘文件吗？'))return;codeDirtyRef.current=false;setCodeDirty(false);setCodeStale(false);setPreviewVersion(v=>v+1);}}>取消未保存修改</button>}{activeEditorPath === 'index.html' && <button type="button" className="km-ghost-btn" disabled={codeDirty} onClick={() => { setPreviewVersion((v) => v + 1); setStage('preview'); }}>预览</button>}<button type="button" className="km-btn" disabled={savingCode || !codeDirty || !activeEditorPath} onClick={() => saveCode(false)}>{savingCode ? '保存中…' : '保存代码'}</button></div>
              </div>
              {codeError && <div className="km-code-error"><Icon name="alert" size={14} />{codeError}</div>}
              <div className="km-code-editor">
                <div className="km-line-numbers" aria-hidden="true">{Array.from({ length: Math.max(codeLines, 1) }).map((_, i) => <span key={i}>{i + 1}</span>)}</div>
                <textarea aria-label={`${activeEditorPath || '文件'} 源码编辑器`} spellCheck={false} value={code} disabled={!activeEditorPath||savingCode||checkpointVisible} onChange={(e) => { setCode(e.target.value); codeDirtyRef.current = true; setCodeDirty(true); }}
                  onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (codeDirtyRef.current) saveCode(); } else if (e.key === 'Tab') { e.preventDefault(); const el = e.target; const s = el.selectionStart, t = el.selectionEnd; const next = code.slice(0, s) + '  ' + code.slice(t); setCode(next); codeDirtyRef.current = true; setCodeDirty(true); setTimeout(() => { el.selectionStart = el.selectionEnd = s + 2; }, 0); } }}
                />
              </div>
              {(pythonAllowed&&(isPythonPath(activeEditorPath)||activeRun))&&(
                <section className={`km-runner ${runBusy?'is-running':''}`} aria-label="内置运行终端" role="region">
                  <div className="km-runner-head">
                    <div className="km-runner-title"><Icon name="terminal" size={15}/><b>{runModeLabel(activeRun?.mode||'education')}</b><span className={`km-runner-state ${runStatusTone}`}><i/>{runStatusText}</span>{activeRun?.path&&activeRun.path!==activeEditorPath&&<span className="km-runner-file" title={activeRun.path}>{activeRun.path}</span>}</div>
                    <div className="km-runner-actions">
                      {isPythonPath(activeEditorPath)&&<button type="button" className="km-run-btn" aria-label="运行" disabled={runStartDisabled} title={codeDirty?'会自动保存当前修改后运行教学 Python':'运行教学 Python（默认受限模式）'} onClick={()=>runPython('education')}><Icon name="play" size={13}/>{runBusy?'运行中…':'运行教学 Python'}</button>}
                      {isPythonPath(activeEditorPath)&&nativeAllowed&&<button type="button" className="km-run-native-btn" disabled={runStartDisabled||codeDirty} title={codeDirty?'先保存代码，再选择本机完整 Python':'仅可信代码，每次确认；非沙箱'} onClick={()=>runPython('native')}>本机完整 Python（非沙箱）</button>}
                      {runBusy&&<button type="button" className="km-run-stop-btn" disabled={activeRun?.stopping} onClick={()=>stopPythonRun(false)}><span className="km-stop-glyph"/>{activeRun?.stopping?'停止中…':'停止'}</button>}
                    </div>
                  </div>
                  <div className={`km-runner-policy ${activeRun?.mode==='native'?'native':''}`}>
                    {activeRun?.mode==='native'?'本机完整 Python 非沙箱，具有本机操作系统权限。请仅运行本次已确认的可信代码。':'教学 Python 支持变量、循环、条件、列表、函数、print() 和 input() 等基础语法。不支持 import、对象方法（如 append）或文件、网络、系统访问；不执行任意系统命令。'}{platform==='win32'&&' Windows x64 暂不开放本机完整 Python（子进程树安全退出尚未经实机验证）。'}
                    {activeRun?.timeoutMs&&activeRun?.outputLimitBytes&&<span> · 本次限制：{activeRun.timeoutMs/1000} 秒，输出 {Math.round(activeRun.outputLimitBytes/1024)} KiB</span>}
                  </div>
                  <div className="km-runner-output" ref={runOutputRef} role="log" aria-label="Python 运行输出" tabIndex={0}>
                    {activeRun?<pre>{activeRun.output.map((part,i)=><span key={i} className={`km-run-${part.stream}`}>{part.text}</span>)}</pre>:<div className="km-runner-empty"><span className="km-runner-prompt">›_</span><div><b>用默认教学 Python 运行你的代码</b><p>点击运行，查看真实输出。支持逐行输入；遇到不支持的语法会显示错误，不会切换到完整 Python。</p></div></div>}
                  </div>
                  {activeRun&&<form className="km-runner-input" onSubmit={sendRunInput}><span>›</span><input aria-label="向运行中的程序发送输入" value={runInput} onChange={e=>setRunInput(e.target.value)} disabled={activeRun.status!=='running'||activeRun.stopping||runInputBusy} placeholder={activeRun.status==='running'?'输入一行内容（可为空），回车发送…':runBusy?'等待程序启动…':'程序已结束'} autoComplete="off" spellCheck={false}/><button type="submit" disabled={activeRun.status!=='running'||activeRun.stopping||runInputBusy||!inputValid(runInput)}>{runInputBusy?'发送中…':'发送'}</button></form>}
                </section>
              )}
              <div className="km-code-foot"><span>{isPythonPath(activeEditorPath) ? (platform==='win32'?'教学 Python · Windows 暂不开放本机完整 Python':'教学 Python · 编辑后运行会先保存；完整 Python 仅限授权成人明确保存并逐次确认') : activeEditorPath === 'index.html' ? 'HTML · 保存后先刷新预览；同步到云端时需要再次点「同步新版本」' : `${activeEditorPath?.split('.').pop()?.toUpperCase() || '文本'} · 修改保存在本机工作区，不影响云端版本直到重新同步`}</span><span><kbd>⌘</kbd> / <kbd>Ctrl</kbd> + <kbd>S</kbd> 保存</span></div>
            </div>
          )}
        </div>
      </section>

      <aside className="km-right" inert={checkpointVisible||conversationVisible?'':undefined}>
        <div className="km-right-head">
          <div className="km-workspace-tag"><span className="hash">#</span>{workspaceTag}</div>
          <div className="km-right-head-actions">
            <button type="button" className="km-icon-btn" title="复制工作区编号" aria-label="复制工作区编号" onClick={copyWorkspaceId}><Icon name="copy" size={15} /></button>
            <button type="button" className="km-icon-btn" title="打开本机作品文件夹" aria-label="打开作品文件夹" onClick={() => k.app.openProjectsDir()}><Icon name="folder" size={16} /></button>
            <button type="button" className="km-icon-btn" title="同步到云端" aria-label="同步到云端" onClick={syncToCloud} disabled={!cloudWrite || syncing || runningHere || !files.length}><Icon name="cloudUp" size={16} /></button>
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
                {files.map((f) => { const isPython = isPythonPath(f.path); const isText = isTextFilePath(f.path); const deleteBlocked = Boolean(deletingFile) || runningHere || runBusy || savingCode; return (
                  <div className={`km-file-item ${selectedFile === f.path ? 'active' : ''}`} key={f.path}>
                    <button type="button" className={`km-file-row ${selectedFile === f.path ? 'active' : ''}`} title={f.path} onClick={() => openWorkspaceFile(f)}>
                      <span className="km-file-icon"><Icon name={isPython ? 'terminal' : isText ? 'fileCode' : 'file'} size={15} /></span>
                      <span className="km-file-name">{f.path}</span>
                      {f.path === 'index.html' ? <span className="km-file-badge">预览</span> : isPython && <span className="km-file-badge run">可运行</span>}
                    </button>
                    <button type="button" className="km-file-delete" aria-label={`删除文件 ${f.path}`} title={deleteBlocked ? (runBusy ? '程序运行中，请先停止' : runningHere ? `${brand.persona}正在创作，请稍候` : '正在处理文件…') : `删除文件 ${f.path}`} disabled={deleteBlocked} onClick={() => deleteWorkspaceFile(f)}><Icon name="trash" size={13} /></button>
                  </div>
                ); })}
              </div>
              <div className="km-new-row"><button type="button" className="km-mini-btn" onClick={newTextFile}><Icon name="filePlus" size={13} />新建文件</button><button type="button" className="km-mini-btn" onClick={newFolder}><Icon name="folderPlus" size={13} />新建文件夹</button></div>
            </>
          )}

          {access.workManage&&!access.classroomOnly&&k.projects.cloudBackups&&<div className="cp-entry"><b>备份与便携项目</b><small>恢复自己任一云端版本，导入与导出本机作品文件。</small><button type="button" className="km-ghost-btn" onClick={()=>setTransferOpen(true)} disabled={checkpointBusy||runningHere||syncing||publishing||codeDirty||savingCode}><Icon name="cloud" size={14}/>备份恢复与导入导出</button></div>}
          {checkpointAllowed&&meta.id&&<div className="cp-entry"><b>本机版本历史</b><small>保存命名检查点，比较并恢复本机文件。云端和历史聊天不会回滚。</small><button type="button" className="km-ghost-btn" disabled={checkpointBusy} title={checkpointBusy?'请等待当前作品操作结束':'管理本机文件检查点'} onClick={openCheckpointTool}><Icon name="clock" size={14}/>本机检查点</button></div>}
          <div className="km-cloud-card">
            <div className="km-cloud-head"><div className="km-cloud-title"><span className={`km-cloud-icon ${STATUS_META[cloudStatus] || 'local'}`}><Icon name="cloud" size={15} /></span><div><b>云空间</b><small>{meta.cloudWorkId ? `云端作品 #${meta.cloudWorkId}` : '还没有同步'}</small></div></div><span className={`km-cloud-pill ${STATUS_META[cloudStatus] || 'local'}`}><i />{statusLabel}</span></div>
            <p className="km-cloud-desc">{cloudStatus === 'local' ? '作品先安心保存在这台电脑。同步到云端 = 做一份云端备份；发布到社区 = 让机构的同学也能试玩。' : isPublished ? (newerPublished ? `社区正在展示 r${pubRev}；本机最新 r${curRev} 还没有发布。同步并发布新版本后，社区才会更新。` : `机构作品社区正在展示 r${pubRev}。新同学打开就能直接试玩这个已发布版本。`) : cloudStatus === 'taken_down' ? '这个作品已被平台下架，暂时不能同步或发布。可以在「作品社区」查看其他作品，或联系机构管理员。' : `云端草稿 r${curRev} 已保存，但还没有发布到社区。只有作品作者可管理文件；教师按任教班级查看教学作品，机构管理员可监管作品信息。`}</p>
            {meta.classroom&&<div className="km-cloud-warn"><Icon name="book" size={14}/><span>课堂作品 · {meta.classroom.title}（{meta.classroom.className}）。同步后仅授权任教老师可查看教学作品。下课后仍可本机编辑；有效班级成员可以补同步，课堂 AI 不会自动切为个人计费。{activeIsDemo?'本地演示不联网，不消耗云端课堂次数。':''}</span></div>}
            {meta.cloudWorkId&&!bindingAllowed&&<div className="km-cloud-warn"><Icon name="lock" size={14}/>{statusLabel}。不会自动解绑或改为当前账号的云端作品。</div>}
            {cloudStatus === 'taken_down' && <div className="km-cloud-warn"><Icon name="alert" size={14} />平台已下架，暂不能同步/发布</div>}
            <div className="km-cloud-revs"><div><small>云端已保存</small><b>{curRev ? `r${curRev}` : '—'}</b></div><div><small>社区展示</small><b>{isPublished && pubRev ? `r${pubRev}` : '未发布'}</b></div><div><small>数据位置</small><b>{isPublished ? '云端 + 本机' : curRev ? '云端 + 本机' : '仅本机'}</b></div></div>
            <div className="km-cloud-actions">
              {canPublish && <button type="button" className="km-btn km-publish-btn" onClick={publish} disabled={publishing || runningHere}><Icon name="rocket" size={14} />{publishing ? '发布中…' : (isPublished ? '发布新版本' : '发布到社区')}</button>}
              {sharingAllowed&&meta.cloudWorkId&&bindingAllowed&&<button type="button" className="km-ghost-btn" onClick={openSharingTool} disabled={publishing||syncing}><Icon name="lock" size={13}/>公开分享</button>}
              {isPublished && cloudWrite && <button type="button" className="km-ghost-btn" onClick={unpublish} disabled={publishing || runningHere}><Icon name="lock" size={13} />撤回发布</button>}
              <button type="button" className="km-ghost-btn km-sync-btn" onClick={syncToCloud} disabled={!cloudWrite || syncing || runningHere || cloudStatus === 'taken_down' || !files.length}><Icon name="cloudUp" size={14} />{syncing ? '同步中…' : (meta.cloudWorkId ? '同步新版本' : '同步到云端')}</button>
            </div>
            <div className="km-cloud-foot">{onOpenCommunity&&<button type="button" className="km-link-btn" onClick={onOpenCommunity}><Icon name="community" size={13}/>去作品社区看看</button>}<button type="button" className="km-link-btn danger" onClick={removeCurrent} disabled={runningHere}><Icon name="trash" size={13} />移到回收站</button></div>
          </div>
        </div>

        <div className="km-right-foot">
          <button type="button" onClick={() => refreshEverything(false)}><Icon name="refresh" size={14} />刷新</button>
          <button type="button" onClick={scrollToCloud}><Icon name="cloud" size={15} />云空间</button>
          {!access.ai&&access.creativeMaterials&&<button type="button" disabled={Boolean(workspaceFileBusy()||codeDirty||!meta.id)} onClick={openCreativeMaterials}><Icon name="layers" size={15}/>创意素材库</button>}
        </div>
      </aside>

      {conversationVisible&&<ConversationTool key={`${chatKey(conversationTool)}:${conversationTool.mode}`} mode={conversationTool.mode} context={conversationTool} projectTitle={conversationTool.title} draftPresent={Boolean(conversationTool.draftSnapshot)} isCurrent={()=>conversationCurrent(conversationTool)} prepareNew={retry=>prepareConversation(conversationTool,retry)} onStart={request=>startConversation(conversationTool,request)} onClose={closeConversation} notify={notify}/>}
      {checkpointVisible&&<CheckpointTool key={`${checkpointTool.epoch}:${checkpointTool.projectId}`} session={session} projectId={checkpointTool.projectId} projectTitle={checkpointTool.title} blockedReason={checkpointReason} isCurrent={()=>isCheckpointCurrent(checkpointTool)} onRestored={result=>reloadCheckpointFiles(checkpointTool,result)} onClose={closeCheckpointTool}/>}
      {transferOpen&&access.workManage&&!access.classroomOnly&&<ProjectTransfer key={String(session?.epoch)+':'+meta.id} session={session} projectId={meta.id} generation={project.fileGeneration??0} notify={notify} onClose={()=>setTransferOpen(false)} onCreated={async id=>{setTransferOpen(false);await refreshProjectList();await openProject(id);}}/>}
      {sharingAllowed&&sharingTool&&sharingTool.projectId===meta.id&&sharingTool.epoch===session?.epoch&&<PublicShare key={sharingTool.epoch+':'+sharingTool.projectId} session={session} projectId={sharingTool.projectId} notify={notify} onClose={()=>setSharingTool(null)}/>}
      {teachingAllowed&&teachingTool&&teachingTool.projectId===meta.id&&teachingTool.epoch===session?.epoch&&<TeachingTools key={teachingTool.epoch+':'+teachingTool.projectId} session={session} projectId={teachingTool.projectId} projectTitle={teachingTool.projectTitle} classroom={teachingTool.classroom} canInsert={access.ai&&!runningHere} notify={notify} onInsertDraft={insertTeachingDraft} onClose={()=>setTeachingTool(null)}/>}
      {knowledgeAllowed&&knowledgeTool&&knowledgeTool.projectId===meta.id&&knowledgeTool.epoch===session?.epoch&&knowledgeTool.generation===(project?.fileGeneration??0)&&<KnowledgeTool key={knowledgeTool.epoch+':'+knowledgeTool.projectId+':'+knowledgeTool.generation+':'+knowledgeModelKey} session={session} projectId={knowledgeTool.projectId} expectedGeneration={knowledgeTool.generation} projectTitle={knowledgeTool.projectTitle} initialQuestion={knowledgeTool.initialQuestion} model={knowledgeModel} notify={notify} onModelChange={onModelChange} onClose={()=>setKnowledgeTool(null)}/>}
      {access.ai&&!voiceBlock&&asrTool?.mode==='dialogue'&&contextCurrent(asrTool)&&<VoiceDialogue key={chatKey(asrTool)} session={session}
        projectId={asrTool.projectId} expectedGeneration={asrTool.generation} projectTitle={asrTool.projectTitle} onClose={()=>setAsrTool(null)}/>}
      {access.ai&&mediaUploadAllowed&&asrTool&&asrTool.mode!=='dialogue'&&asrTool.projectId===meta.id&&asrTool.identity===sessionIdentity&&asrTool.epoch===session?.epoch&&asrTool.generation===(project?.fileGeneration??0)&&<AsrTool key={asrTool.epoch+':'+asrTool.projectId+':'+asrTool.generation} session={session} projectId={asrTool.projectId} expectedGeneration={asrTool.generation} projectTitle={asrTool.projectTitle} notify={notify} canInsert={!runningHere&&!runBusy} onInsertDraft={insertAsrDraft} onClose={()=>setAsrTool(null)}/>}
      {access.ai&&['teacher','org_admin'].includes(session?.user?.role)&&referenceTool&&referenceTool.projectId===meta.id&&referenceTool.identity===sessionIdentity&&referenceTool.epoch===session?.epoch&&referenceTool.generation===(project?.fileGeneration??0)&&<ReferenceMediaTool key={referenceTool.epoch+':'+referenceTool.projectId+':'+referenceTool.generation} session={session} projectId={referenceTool.projectId} expectedGeneration={referenceTool.generation} projectTitle={referenceTool.projectTitle} onSaved={()=>void refreshFiles(referenceTool.projectId,referenceTool.generation)} onClose={()=>setReferenceTool(null)}/>}
      {access.ai&&mediaUploadAllowed&&visionTool&&visionTool.projectId===meta.id&&visionTool.epoch===session?.epoch&&visionTool.generation===(project?.fileGeneration??0)&&<VisionTool key={visionTool.epoch+':'+visionTool.projectId+':'+visionTool.generation} session={session} projectId={visionTool.projectId} expectedGeneration={visionTool.generation} projectTitle={visionTool.projectTitle} initialQuestion={visionTool.initialQuestion} notify={notify} onClose={()=>setVisionTool(null)}/>}
      {access.ai&&studentMedia&&mediaTool&&<StudentGeneratedMedia key={session?.epoch+':'+meta.id+':'+(project?.fileGeneration??0)+':'+mediaTool.kind} tool={mediaTool} session={session} projectId={meta.id} generation={project?.fileGeneration??0} notify={notify} onSaved={()=>refreshFiles(meta.id,project?.fileGeneration??0)} onClose={closeMediaTool}/>}
      {access.ai && !studentMedia && mediaTool && (
        <div className="km-modal-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) closeMediaTool(); }}>
          <div className="km-media-modal" role="dialog" aria-modal="true" aria-label={`${mediaTool.label} · 真实模型`}>
            <div className="km-modal-head">
              <div><span className="km-modal-ico"><Icon name={mediaTool.kind === 'image' ? 'image' : mediaTool.kind === 'video' ? 'video' : mediaTool.kind === 'audio' && mediaTool.noun === '播客' ? 'mic' : 'audio'} size={18} /></span><div><h3>{mediaTool.label}</h3><p>由机构已配置的模型生成，成品保存到当前作品</p></div></div>
              <button type="button" className="km-icon-btn" aria-label="关闭媒体生成" onClick={closeMediaTool} disabled={mediaBusy}><span style={{ fontSize: 20 }}>×</span></button>
            </div>
            <div className="km-media-model-line">
              <span className="km-media-slot">{mediaTool.slot}</span>
              {mediaModelsLoading ? <span>正在读取模型配置…</span> : mediaReady ? <span><b>{mediaProvider}</b> · 实际模型 {mediaModel.upstream_model}</span> : <span>尚未接入真实模型</span>}
            </div>
            {!mediaModelsLoading && !mediaReady && (
              <div className="km-media-notice" role="alert">
                {mediaModel
                  ? (mediaModel.provider === 'deepseek' ? 'DeepSeek 不提供这种媒体生成能力；' : `${mediaModel.provider === 'kaka' ? '本地演示' : mediaModel.provider} 渠道当前未绑定可用的真实媒体模型；`) : `模型 ${mediaTool.slot} 当前未启用；`}
                请联系平台管理员，在「计费与模型 → 模型管理」中绑定并启用{mediaTool.label}。当前未扣积分。
              </div>
            )}
            <label className="km-media-label" htmlFor="km-media-prompt">{mediaTool.noun === '图片' || mediaTool.noun === '视频' ? '画面描述' : mediaTool.noun === '播客' ? '播客主题或文稿' : '配音内容'}</label>
            <textarea id="km-media-prompt" className="km-media-prompt" aria-label={`${mediaTool.label}提示词`} value={mediaPrompt} onChange={(e) => setMediaPrompt(e.target.value)} placeholder={mediaTool.placeholder} maxLength={2000} rows={4} disabled={mediaBusy} />
            {mediaTool.kind==='audio'&&<AudioOptions slot={mediaTool.slot} disabled={mediaBusy} options={audioOptions} onChange={setAudioOptions}/>}
            <div className="km-media-limit">{effectivePrompt.length} / 2000{mediaTool.kind==='audio'?'（含声音设置）':''}{mediaReady && <span> · 预计每次 {Math.max(1,Math.ceil(mediaModel.price_per_call || 0))} 积分</span>}</div>
            {mediaError && <div className="km-media-notice is-error" role="alert"><Icon name="alert" size={14} />{mediaError}</div>}
            {mediaStatus && <div className="km-media-status" role="status"><span className={mediaBusy ? 'km-spin' : ''} />{mediaStatus}</div>}
            {mediaResult && (
              <div className="km-media-result" role="group" aria-label={`${mediaTool.label}结果`}>
                {mediaResult.kind === 'image' && <img className="km-media-image" src={mediaResult.url} alt={`由${mediaProvider}生成的图片，保存在 ${mediaResult.path}`} />}
                {mediaResult.kind === 'audio' && <audio className="km-media-audio" controls preload="metadata" src={mediaResult.url}>当前系统无法播放此音频，文件已保存。</audio>}
                {mediaResult.kind === 'video' && <video className="km-media-video" controls preload="metadata" playsInline src={mediaResult.url}>当前系统无法播放此视频，文件已保存。</video>}
                <div className="km-media-result-meta"><b>{mediaResult.providerLabel} · {mediaResult.upstreamModel || mediaResult.model}</b><span>已保存：{mediaResult.path}</span>{Number.isFinite(Number(mediaResult.points)) && <span>本次 {mediaResult.points} 积分{Number.isFinite(Number(mediaResult.balancePoints)) ? ` · 余额 ${mediaResult.balancePoints}` : ''}</span>}</div>
              </div>
            )}
            <div className="km-media-actions">
              <button type="button" className="km-ghost-btn" onClick={closeMediaTool} disabled={mediaBusy}>{mediaResult ? '完成' : '取消'}</button>
              <button type="button" className="km-btn km-media-submit" onClick={generateMedia} disabled={effectivePrompt.length>2000 || mediaBusy || mediaModelsLoading || !mediaReady || !mediaPrompt.trim()}>
                {mediaBusy ? '正在生成…' : `生成${mediaTool.noun}`}
              </button>
            </div>
            <div className="km-media-footnote"><Icon name="info" size={13} />{mediaTool.slot}  独立计费，实际用量以机构积分明细为准。{mediaTool.kind==='audio'&&'音色、时长等设置会作为提示词发送，实际效果取决于模型。'}</div>
          </div>
        </div>
      )}

      {access.creativeMaterials&&materialsOpen?.kind==='library'&&contextCurrent(materialsOpen.context)&&<CreativeMaterialLibrary key={chatKey(materialsOpen.context)} session={session} context={materialsOpen.context} projectTitle={meta.title} isCurrent={()=>contextCurrent(materialsOpen.context)} onImported={creativeImported} onClose={()=>setMaterialsOpen(false)}/>}
      {access.ai && materialsOpen?.kind==='inspiration' && (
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
