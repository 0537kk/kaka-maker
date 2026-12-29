import React,{useEffect,useRef,useState} from 'react';
import {AlertTriangle,Code2,Info,RefreshCw,Save,Settings2,StopCircle,CheckCircle2} from 'lucide-react';
import {api} from '../api.js';
import {Badge,Button,Field,Input,Modal,Select} from '../components.jsx';
import {CODE_MODEL,CODE_PROVIDER_OPTIONS,codeProfile,codeModelRow,codeModelStatus,initialCodeForm,changeCodeProvider,codeCandidateKind,codeCandidateOptions,sharedProviderChange,buildCodeBinding,redactCodeError} from './code-model.js';

const MANUAL='__manual_code_model__';
const providerName=id=>CODE_PROVIDER_OPTIONS.find(p=>p.value===id)?.label||id||'未配置';
const shown=value=>value===undefined||value===null||value===''?'—':String(value);
const on=value=>value===true||value===1||value==='1';
const responseData=reply=>reply?.data??reply;
function verifyBindingReply(reply,model){
 const r=responseData(reply);
 if(String(r?.model?.id)!==String(model.id)||r.model?.name!==CODE_MODEL||r.model?.modality!=='code'||!r.config||
   (Array.isArray(r.auto_filled)&&r.auto_filled.length))throw new Error('未能确认独立代码模型的保存结果，请刷新并检查配置。');
 return r;
}
function Notice({children,error=false}){
 return <div className={'notice '+(error?'warn':'info')} role={error?'alert':'status'} style={{margin:'8px 0',alignItems:'flex-start'}}>{error?<AlertTriangle size={15}/>:<Info size={15}/>}<span style={{overflowWrap:'anywhere'}}>{children}</span></div>;
}
function Check({checked,onChange,label,disabled,hint}){
 return <div className="field" style={{margin:'5px 0'}}>
  <label className="row" style={{gap:8,fontWeight:600,alignItems:'flex-start'}}><input type="checkbox" aria-label={label} checked={checked} disabled={disabled} onChange={e=>onChange(e.target.checked)}/><span>{label}</span></label>
  {hint?<span className="hint">{hint}</span>:null}
 </div>;
}
function CodeEditor({model,config,models,onClose,onSaved,onReload}){
 const [form,setForm]=useState(()=>initialCodeForm(model,config));
 const [error,setError]=useState(''),[discoverInfo,setDiscoverInfo]=useState(null),[discovering,setDiscovering]=useState(false),[saving,setSaving]=useState(false),[serverConflict,setServerConflict]=useState(false),[compatibilityRequired,setCompatibilityRequired]=useState(false);
 const active=useRef(true),discoverSeq=useRef(0),savingRef=useRef(false);
 useEffect(()=>{active.current=true;return()=>{active.current=false;discoverSeq.current++;};},[]);
 const profile=codeProfile(config,form.provider),label=providerName(form.provider);
 const candidates=codeCandidateOptions(form.catalog);
 const kind=form.upstream_model?codeCandidateKind(form.upstream_model.trim(),form.catalog):null;
 const sameBinding=form.provider===model.provider&&String(form.upstream_model).trim()===String(model.upstream_model||'').trim()&&(model.code_compatibility_confirmed===undefined||on(model.code_compatibility_confirmed));
 const shared=sharedProviderChange(form,config,models);
 const warnShared=shared.requires||serverConflict;
 function invalidateDiscovery(){discoverSeq.current++;setDiscovering(false);setDiscoverInfo(null);}
 function changeConnection(field,value){
   if(savingRef.current)return;
   invalidateDiscovery();setError('');setServerConflict(false);setCompatibilityRequired(false);
   setForm(f=>({...f,[field]:value,catalog:[],catalogDiscovered:false,manual:Boolean(f.upstream_model),confirmCompatible:false,confirmShared:false}));
 }
 function selectProvider(provider){
   if(savingRef.current)return;
   invalidateDiscovery();setError('');setServerConflict(false);setCompatibilityRequired(false);
   setForm(f=>changeCodeProvider(f,provider,config));
 }
 function selectModel(value){setError('');setCompatibilityRequired(false);setForm(f=>({...f,manual:value===MANUAL,upstream_model:value===MANUAL?'':value,confirmCompatible:false}));}
 async function discover(){
   if(savingRef.current||discovering)return;
   const provider=form.provider,base_url=form.base_url.trim(),key=form.api_key.trim();
   if(!base_url){setDiscoverInfo({ok:false,message:'请先填写供应商 Base URL。'});return;}
   if(!key&&(!profile?.key_configured||profile.key_error||base_url.replace(/\/+$/,'')!==String(profile.base_url||'').replace(/\/+$/,''))){
     setDiscoverInfo({ok:false,message:'请先填写可用 Key（修改 Base URL 后也需要显式填写 Key 才能读取目录）。'});return;
   }
   if(key&&(key.length<8||key.length>256||!/^[\x21-\x7e]+$/.test(key))){setDiscoverInfo({ok:false,message:'API Key 格式不正确，请检查后再读取。'});return;}
   const seq=++discoverSeq.current;setDiscovering(true);setDiscoverInfo({pending:true,message:'正在读取供应商目录，不调用推理接口。'});
   const current=()=>active.current&&discoverSeq.current===seq;
   try{
     const response=await api('/admin/ai-provider/discover',{method:'POST',body:{provider,base_url,...(key?{api_key:key}:{})}});
     if(!current())return;
     const r=responseData(response);
     if(r?.ok!==true){setDiscoverInfo({ok:false,message:redactCodeError(r?.message||'未能读取供应商模型目录，请检查连接。',key)});return;}
     const catalog=Array.isArray(r.model_catalog)?r.model_catalog:[],opts=codeCandidateOptions(catalog);
     setForm(f=>({...f,catalog,catalogDiscovered:true,manual:Boolean(f.upstream_model&&!opts.some(x=>x.value===f.upstream_model)),confirmCompatible:false}));
     setDiscoverInfo({ok:true,message:'已读取 '+catalog.length+' 个目录项，其中 '+opts.length+' 个对话兼容候选。请手动选择；未自动填入或启用代码模型。'});
   }catch(e){if(current())setDiscoverInfo({ok:false,message:redactCodeError(e,key)});}
   finally{if(current())setDiscovering(false);}
 }
 async function save(){
   if(savingRef.current||discovering)return;
   setError('');let body;
   try{body=buildCodeBinding({model,config,models,form,serverConflict,serverCompatibilityRequired:compatibilityRequired});}catch(e){setError(redactCodeError(e,form.api_key));return;}
   savingRef.current=true;setSaving(true);
   try{
     const reply=verifyBindingReply(await api('/admin/ai-models/'+model.id+'/integration',{method:'PUT',body}),model);
     if(!active.current)return;
     setForm(f=>({...f,api_key:''}));
     onSaved(reply);
   }catch(e){
     if(!active.current)return;
     if(e?.status===409&&e?.code==='shared_provider_change_requires_confirmation'){
       setServerConflict(true);setForm(f=>({...f,confirmShared:false}));
       setError('服务端检测到共用连接变化。请重新确认该供应商全部已绑定模型会受影响，之后再手动保存。');
       void Promise.resolve(onReload?.()).catch(()=>{});
     }else if(e?.code==='chat_compatibility_confirmation_required'){
       setCompatibilityRequired(true);setForm(f=>({...f,confirmCompatible:false}));setError('服务端无法确认该实际模型的对话兼容能力，请明确确认后手动保存。');
     }else setError(redactCodeError(e,form.api_key));
   }finally{savingRef.current=false;if(active.current)setSaving(false);}
 }
 const close=()=>{if(!savingRef.current){invalidateDiscovery();onClose();}};
 return <div data-testid="kaka-code-settings"><Modal open title="配置 kaka-code 独立代码模型" width={700} onClose={close}
   footer={<><Button variant="outline" disabled={saving} onClick={close}>取消</Button><Button icon={Save} loading={saving} disabled={discovering} onClick={save}>保存代码配置</Button></>}>
  <div className="stack" style={{gap:12}}>
    <Notice><b>独立代码通道 · 不改变 kaka-chat 默认对话</b><br/>使用供应商实际开通的 OpenAI Chat Completions 兼容模型；名称里带有“代码”不代表存在专用模型，也不代表推理效果已测试。独立配置供应商绑定、真实模型和积分单价，同一供应商的连接凭据由对应模型共用。</Notice>
    {error?<div className="login-err" role="alert">{error}</div>:null}
    <div className="form-grid">
      <Field label="独立模型标识"><Input value={CODE_MODEL} disabled aria-label="模型标识"/></Field>
      <Field label="独立能力类型"><Input value="代码（Chat-compatible）" disabled aria-label="能力类型"/></Field>
      <Field label="供应商" hint="切换供应商会清空待选模型和未保存 Key，保持待启用状态。"><Select aria-label="kaka-code 供应商" value={form.provider} disabled={saving} options={CODE_PROVIDER_OPTIONS} onChange={e=>selectProvider(e.target.value)}/></Field>
      <Field label="供应商连接凭据状态" hint="这里只显示服务端已保存凭据的状态/掩码。"><Input value={profile?.key_error?'凭据待修复':profile?.key_configured?'已配置 '+(profile.key_hint||'（已加密）'):'未配置 API Key'} disabled aria-label="凭据状态"/></Field>
      <Field label={label+' 共用 Base URL'} className="span2" hint="这是一项供应商级连接设置；修改已保存 Key 的地址时必须重新明确填写 Key，同一供应商其他真实模型也可能使用该地址。"><Input aria-label="kaka-code Base URL" value={form.base_url} disabled={saving} placeholder="https://…" onChange={e=>changeConnection('base_url',e.target.value)}/></Field>
      <Field label={label+' 共用 API Key'} hint={profile?.key_configured?'留空保留已保存的 Key；新填将修改该供应商共享凭据。这里只能替换或复用，不能清除共享 Key。':'填写供应商实际开通的 Key；服务端加密保存，提交后不回显。'}><Input aria-label="kaka-code API Key" type="password" autoComplete="new-password" spellCheck={false} value={form.api_key} disabled={saving} onChange={e=>changeConnection('api_key',e.target.value)} placeholder={profile?.key_configured?'留空复用共用 Key':'粘贴供应商 Key'}/></Field>
      <Field label="读取实际模型目录" hint="仅在明确点击时读取 /models；不会调用模型、不消耗推理额度、不自动填入旧四槽。"><Button type="button" variant="outline" icon={RefreshCw} loading={discovering} disabled={saving||(!form.api_key.trim()&&!profile?.key_configured)} onClick={discover}>读取可选模型</Button></Field>
    </div>
    {discoverInfo?<Notice error={discoverInfo.ok===false}>{discoverInfo.message}</Notice>:null}
    <div className="card" style={{background:'#f8fbff',border:'1px solid #dbe7ff',padding:13,borderRadius:12}}>
      <b>kaka-code 实际调用模型</b>
      <p className="small muted" style={{margin:'6px 0 10px'}}>候选只显示目录中明确识别为对话兼容的模型。请选择账号实际开通的模型；目录候选不等同于已通过真实推理测试。</p>
      <Field label="选择真实模型" hint="请自行选择实际 ID；不会沿用 kaka-chat 的建议映射。"><Select aria-label="kaka-code 模型映射" value={form.manual?MANUAL:form.upstream_model} disabled={saving} onChange={e=>selectModel(e.target.value)} options={[{value:'',label:'请选择实际模型（不自动填写）'},...candidates,{value:MANUAL,label:'手动填写实际模型标识'}]}/></Field>
      {form.manual?<Field label="手动模型标识" hint="请使用真实供应商 Model ID / Endpoint ID，禁止填写生图、视频、语音、Embedding 或 ASR 模型。"><Input aria-label="kaka-code 手动模型标识" value={form.upstream_model} disabled={saving} onChange={e=>{setError('');setCompatibilityRequired(false);setForm(f=>({...f,upstream_model:e.target.value,confirmCompatible:false}));}}/></Field>:null}
      {kind==='blocked'?<Notice error>所选模型明确不是对话兼容类型，请重新选择。</Notice>:null}
      {(compatibilityRequired||kind==='unknown'&&!sameBinding)?<Check label="确认 Chat-compatible" checked={form.confirmCompatible} disabled={saving} onChange={v=>setForm(f=>({...f,confirmCompatible:v}))} hint="我已确认该实际模型支持 OpenAI Chat Completions；目录无法自动识别其能力，保存不是推理测试。"/>:null}
    </div>
    <div className="card" style={{background:'#fafbff',padding:13,borderRadius:12}}>
      <b>kaka-code 独立计费单价</b><div className="form-grid" style={{marginTop:9}}>
        <Field label="输入单价（积分 / 千 tokens）"><Input aria-label="kaka-code 输入单价" type="number" min="0" max="1000000" step="any" value={form.input_price} disabled={saving} onChange={e=>setForm(f=>({...f,input_price:e.target.value}))}/></Field>
        <Field label="输出单价（积分 / 千 tokens）"><Input aria-label="kaka-code 输出单价" type="number" min="0" max="1000000" step="any" value={form.output_price} disabled={saving} onChange={e=>setForm(f=>({...f,output_price:e.target.value}))}/></Field>
      </div>
      <Check label="启用 kaka-code" checked={form.enabled} disabled={saving} onChange={v=>setForm(f=>({...f,enabled:v}))} hint="默认停用；手动勾选并成功保存真实绑定后才可启用。不会自动切换桌面聊天默认模型。"/>
    </div>
    {warnShared?<div className="notice warn" style={{display:'block',margin:0}}>
      <b>共用连接变更会影响同一供应商的模型</b>
      <p className="small" style={{margin:'5px 0'}}>此操作可能替换 {label} 共用 API Key / Base URL 或恢复该连接。{shared.affected.length?'已绑定其他模型：'+shared.affected.join('、')+'。':'服务端可能还有其他引用该供应商的模型。'} 只想修改代码模型或单价时请保留共用连接。</p>
      <Check label="确认修改共用连接" checked={form.confirmShared} disabled={saving} onChange={v=>setForm(f=>({...f,confirmShared:v}))} hint="确认这个供应商的所有引用方将共用修改后的连接；不会改写它们的模型标识、单价或默认对话设置。"/>
    </div>:null}
  </div>
 </Modal></div>;
}

export default function CodeModelPanel({models,config,onSaved,onReload,modelLoading=false,providerLoading=false,modelError=null,providerError=null}){
 const [open,setOpen]=useState(false),[stopping,setStopping]=useState(false),[notice,setNotice]=useState(null);
 const stopRef=useRef(false),active=useRef(true);
 useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
 const model=codeModelRow(models,config),unverified=Boolean(modelError||providerError||modelLoading||providerLoading);
 const status=unverified?{label:modelLoading||providerLoading?'正在读取配置状态…':'状态读取失败 · 未确认就绪',tone:'amber'}:codeModelStatus(model,config);
 const profile=model?codeProfile(config,model.provider):null;
 function saved(reply){
   if(!active.current)return;
   onSaved?.(reply);
   setOpen(false);setNotice({text:reply.model.enabled?'代码模型配置已保存，请以实际就绪状态为准。':'代码模型配置已保存，当前停用。'});
 }
 async function stop(){
   if(stopRef.current||!model||!on(model.enabled))return;
   stopRef.current=true;setStopping(true);setNotice(null);
   try{
     const result=verifyBindingReply(await api('/admin/ai-models/'+model.id+'/integration',{method:'PUT',body:{enabled:false,auto_fill:false}}),model);
     if(!active.current)return;
     if(on(result.model.enabled))throw new Error('服务端尚未确认停用，请刷新后再试。');
     onSaved?.(result);setNotice({text:'kaka-code 已停用，保留实际模型绑定与共享凭据。'});
   }catch(e){if(active.current)setNotice({error:true,text:redactCodeError(e)});}
   finally{stopRef.current=false;if(active.current)setStopping(false);}
 }
 return <section className="card" data-testid="kaka-code-panel" style={{margin:'8px 4px 12px',padding:14,border:'1px solid #dbe7ff',borderRadius:14,background:'#f8fbff'}}>
   <div className="row between wrap" style={{gap:9}}>
     <div><div className="row" style={{gap:7}}><Code2 size={18} style={{color:'var(--primary)'}}/><b className="mono" style={{fontSize:15}}>kaka-code</b><Badge tone="blue">独立代码模型</Badge><Badge tone={status.tone} dot>{status.label}</Badge></div>
     <p className="small muted" style={{margin:'5px 0 0'}}>独立供应商、实际模型和 Token 单价；不参与四个旧模型自动映射，不修改默认聊天。配置就绪仅代表已保存有效绑定；账号目录权限及真实生成效果仍需实际验证。</p></div>
     <div className="row wrap" style={{gap:7}}><Button variant="outline" type="button" icon={Settings2} disabled={!model||!config||unverified||stopping} onClick={()=>{setNotice(null);setOpen(true);}}>配置代码模型</Button>{model&&on(model.enabled)?<Button variant="outline" type="button" icon={StopCircle} loading={stopping} onClick={stop}>停用代码模型</Button>:null}</div>
   </div>
   {model?<div className="grid g3" style={{gap:9,marginTop:11}}>
    <div><span className="small muted">供应商连接（同供应商共用）</span><div><b>{providerName(model.provider)}</b><div className="small mono muted" style={{overflowWrap:'anywhere'}}>{shown(profile?.base_url||model.base_url)}</div></div></div>
    <div><span className="small muted">实际调用模型</span><div className="mono" style={{overflowWrap:'anywhere'}}><b>{shown(model.upstream_model)}</b></div><span className="small muted">{model.upstream_model?'独立绑定':'需要手动选择真实模型'}</span></div>
    <div><span className="small muted">独立计费（积分 / 千 tokens）</span><div>输入 <b>{shown(model.input_price)}</b> · 输出 <b>{shown(model.output_price)}</b></div><span className="small muted">{model.currency||'CNY'}</span></div>
   </div>:<div className="small muted" style={{marginTop:8}}>{unverified?'尚未确认服务端独立模型槽。':'服务端还没有独立代码模型槽，请先更新服务端。不会假装已启用。'}</div>}
   {modelError||providerError?<Notice error>无法确认服务端代码模型配置，请刷新后重试。<Button variant="outline" size="sm" icon={RefreshCw} onClick={()=>void Promise.resolve(onReload?.()).catch(()=>{})}>刷新配置</Button></Notice>:null}
   {notice?<Notice error={notice.error}>{notice.error?null:<CheckCircle2 size={14} style={{verticalAlign:-2,marginRight:4}}/>}{notice.text}</Notice>:null}
   {open&&model?<CodeEditor key={model.id} model={model} config={config} models={models} onClose={()=>setOpen(false)} onSaved={saved} onReload={onReload}/>:null}
 </section>;
}
