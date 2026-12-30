import React,{useEffect,useRef,useState} from 'react';
import {AlertTriangle,CheckCircle2,Info,Mic,RefreshCw,Save,Settings2,StopCircle} from 'lucide-react';
import {api} from '../api.js';
import {Badge,Button,Field,Input,Modal} from '../components.jsx';
import {ASR_CONFIG_PATH,asrStatus,buildAsrConfig,changeAsrField,initialAsrForm,parseAsrConfig,verifyAsrSave} from './asr-config.js';

const shown=v=>v==null||v===''?'—':String(v);
function Notice({error=false,children}){return <div className={'notice '+(error?'warn':'info')} role={error?'alert':'status'} style={{margin:'8px 0',alignItems:'flex-start'}}>{error?<AlertTriangle size={15}/>:<Info size={15}/>}<span style={{overflowWrap:'anywhere'}}>{children}</span></div>;}
function Check({checked,onChange,label,disabled,hint}){return <div className="field" style={{margin:'5px 0'}}><label className="row" style={{gap:8,fontWeight:600,alignItems:'flex-start'}}><input type="checkbox" aria-label={label} checked={checked} disabled={disabled} onChange={e=>onChange(e.target.checked)}/><span>{label}</span></label>{hint?<span className="hint">{hint}</span>:null}</div>;}
function errorText(e){
 if(e?.status===401)return '登录状态已失效，请重新登录。';
 if(e?.status===403)return '当前账号无权配置语音转文字。';
 if(e?.status===409)return '服务端配置已变化，请重新读取并明确确认。';
 if(e?.status>=500||e?.status===0)return '服务端结果未确认，请刷新实际配置后再操作。';
 if(String(e?.code||'').startsWith('invalid_asr_'))return '服务端拒绝 ASR 配置，请核对允许主机、实际模型、协议、Key 和每分钟整数单价，再确认保存。';
 return '语音转文字配置未确认成功，请刷新后重新确认。';
}
export default function AsrConfigPanel({refreshNonce=0,initialConfig=null,openEditor=false,onConfig}){
 const [config,setConfig]=useState(initialConfig),[loading,setLoading]=useState(!initialConfig),[loadError,setLoadError]=useState(''),[open,setOpen]=useState(openEditor),[form,setForm]=useState(()=>openEditor&&initialConfig?initialAsrForm(initialConfig):null),[saving,setSaving]=useState(false),[notice,setNotice]=useState(null),[error,setError]=useState(''),[forceConfirmation,setForceConfirmation]=useState(false);
 const active=useRef(true),seq=useRef(0),mutation=useRef(false);
 const current=n=>active.current&&seq.current===n;
 async function reload({resetEditor=false,keepNotice=false}={}){
   const n=++seq.current;setLoading(true);setLoadError('');if(!keepNotice)setNotice(null);
   try{
     const actual=parseAsrConfig(await api(ASR_CONFIG_PATH));if(!current(n))return null;
     setConfig(actual);onConfig?.(actual);
     if(resetEditor){setForm(initialAsrForm(actual));setForceConfirmation(true);}
     return actual;
   }catch(e){if(current(n)){setConfig(null);onConfig?.(null);setLoadError(errorText(e));if(resetEditor){setOpen(false);setForm(null);}}return null;}
   finally{if(current(n))setLoading(false);}
 }
 useEffect(()=>{active.current=true;return()=>{active.current=false;seq.current++;};},[]);
 useEffect(()=>{if(!mutation.current&&!initialConfig)void reload();},[refreshNonce]);
 function edit(){if(!config||loading||mutation.current)return;setForm(initialAsrForm(config));setForceConfirmation(false);setNotice(null);setError('');setOpen(true);}
 function close(){if(mutation.current)return;setOpen(false);setForm(null);setError('');setForceConfirmation(false);}
 function change(field,value){if(mutation.current)return;setError('');setForm(old=>changeAsrField(old,field,value));}
 async function commit(body,editor){
   if(mutation.current||!config||loading)return;
   mutation.current=true;setSaving(true);setNotice(null);setError('');const n=++seq.current;
   try{
     const actual=verifyAsrSave(await api(ASR_CONFIG_PATH,{method:'PUT',body}),body);if(!current(n))return;
     setConfig(actual);onConfig?.(actual);setForm(null);setOpen(false);setForceConfirmation(false);
     setNotice({text:actual.enabled?'语音转文字配置已保存，请以服务端实际配置状态为准。':'语音转文字已停用，保留配置（明确清除 Key 除外）。'});
   }catch(e){
     if(!current(n))return;const text=errorText(e);
     if(editor){setError(text);setForm(old=>({...old,confirmCompatible:false}));setForceConfirmation(true);}
     else setNotice({text,error:true});
     // No optimistic success and no automatic mutation retry. A conflict,
     // transport failure or unverified return requires a fresh authoritative
     // read, discarding any unsaved secret and prior checkbox confirmation.
     if(e?.status===409||e?.status===0||e?.status>=500||e?.status===undefined){if(editor)setError(e?.status===409?'服务端配置已变化，已重新读取，请重新确认后保存。':'上次保存结果未确认，请核对重新读取的配置并重新确认。');await reload({resetEditor:editor,keepNotice:true});}
   }finally{mutation.current=false;if(active.current)setSaving(false);}
 }
 function save(){if(!form||mutation.current||loading)return;let body;try{body=buildAsrConfig(config,form,{forceConfirmation});}catch(e){setError(e.message);return;}void commit(body,true);}
 function stop(){if(!config?.enabled||loading||mutation.current)return;void commit({revision:config.revision,enabled:false},false);}
 const status=loading?{label:'正在读取配置状态…',tone:'amber'}:loadError?{label:'未确认配置状态 · 读取失败',tone:'amber'}:asrStatus(config);
 const available=Boolean(config&&!loading&&!saving&&!loadError);
 return <section className="card" data-testid="kaka-asr-panel" style={{margin:'8px 4px 12px',padding:14,border:'1px solid #dbe7ff',borderRadius:14,background:'#f8fbff'}}>
  <div className="row between wrap" style={{gap:9}}><div><div className="row" style={{gap:7}}><Mic size={18} style={{color:'var(--primary)'}}/><b className="mono" style={{fontSize:15}}>kaka-asr</b><Badge tone="purple">语音听写 · 独立连接</Badge><Badge tone={status.tone} dot>{status.label}</Badge></div><p className="small muted" style={{margin:'5px 0 0'}}>语音输入转为文字，与配音（文字生成语音）、其他模型及供应商连接独立。配置就绪不代表已经通过真实转录验证；保存时不自动探测、不调用外部模型。</p></div><div className="row wrap" style={{gap:7}}><Button type="button" variant="outline" icon={RefreshCw} disabled={saving||loading} onClick={()=>void reload()}>刷新语音转文字配置</Button><Button type="button" variant="outline" icon={Settings2} disabled={!available} onClick={edit}>配置语音转文字</Button>{config?.enabled?<Button type="button" variant="outline" icon={StopCircle} loading={saving} disabled={!available} onClick={stop}>停用语音转文字</Button>:null}</div></div>
  {config?<><div className="grid g3" style={{gap:9,marginTop:11}}>
   <div><span className="small muted">独立供应商及基础地址</span><div><b>{shown(config.provider_label)}</b></div><span className="small mono muted" style={{overflowWrap:'anywhere'}}>{shown(config.base_url)}</span></div>
   <div><span className="small muted">实际转录模型</span><div className="mono" style={{overflowWrap:'anywhere'}}><b>{shown(config.upstream_model)}</b></div><span className="small muted">{config.key_configured?'独立 Key 已加密配置'+(config.key_hint?' '+config.key_hint:''):'未配置独立 Key'} · {config.compatible_confirmed?'协议已由管理员确认':'协议待明确确认'}</span></div>
   <div><span className="small muted">独立计费（平台积分 / 分钟）</span><div><b>{config.price_per_minute||'—'}</b> {config.price_per_minute?'积分 / 分钟':''}</div><span className="small muted">按录音时长计费，与配音次数、Tokens 无关</span></div>
  </div><p className="small muted" style={{margin:'8px 0 0',overflowWrap:'anywhere'}}>部署允许的 HTTPS 主机：{config.allowed_hosts.join('、')||'暂未配置'}。需调整主机请联系部署人员。</p></>:null}
  {loadError&&<Notice error>未确认配置状态。{loadError}</Notice>}
  {notice&&<Notice error={notice.error}>{!notice.error&&<CheckCircle2 size={14} style={{verticalAlign:'middle',marginRight:4}}/>}{notice.text}</Notice>}
  {open&&form&&config?<div data-testid="kaka-asr-settings"><Modal open title="配置独立语音转文字（kaka-asr）" width={690} onClose={close} footer={<><Button variant="outline" disabled={saving||loading} onClick={close}>取消</Button><Button icon={Save} loading={saving} disabled={loading} onClick={save}>保存语音转文字配置</Button></>}>
    <div className="stack" style={{gap:12}}>
      <Notice><b>独立 ASR 语音转文字通道</b><br/>只接受实际开通的 OpenAI-compatible multipart <code>/audio/transcriptions</code> 接口。请自行核实供应商和真实 Model ID；这里不会自动识别、试调用、启用其他模型或修改默认聊天。</Notice>
      {error?<div className="login-err" role="alert">{error}</div>:null}
      <div className="form-grid">
        <Field label="独立供应商名称" required hint="仅用于显示实际供应商，不共享其他模型的凭据。"><Input aria-label="ASR 供应商名称" maxLength={80} value={form.provider_label} disabled={saving||loading} onChange={e=>change('provider_label',e.target.value)} placeholder="例如：OpenAI 兼容语音供应商"/></Field>
        <Field label="独立 Key 状态" hint="Key 仅由服务端加密保存，不会回显。"><Input value={config.key_configured?'已加密保存'+(config.key_hint?' '+config.key_hint:''):'未配置 API Key'} disabled aria-label="ASR 已保存凭据状态"/></Field>
        <Field label="OpenAI-compatible Base URL" required className="span2" hint={`基础地址（不含 /audio/transcriptions、查询参数或账号密码）；只允许部署白名单中的 HTTPS 主机（默认443端口）。允许主机：${config.allowed_hosts.join('、')||'暂无'}。修改地址必须重新填写 API Key。${config.test_loopback_allowed?'当前测试环境允许显式本机回环地址。':''}`}><Input aria-label="ASR Base URL" disabled={saving||loading} value={form.base_url} onChange={e=>change('base_url',e.target.value)} placeholder="https://api.openai.com/v1"/></Field>
        <Field label="独立 API Key" hint={config.key_configured?'仅在地址保持不变时留空复用旧 Key；更改地址必须重新输入。':'输入真实开通的 Key，服务端加密保存，不回显。'}><Input aria-label="ASR API Key" type="password" autoComplete="new-password" spellCheck={false} disabled={saving||loading||form.clearKey} value={form.api_key} onChange={e=>change('api_key',e.target.value)} placeholder={config.key_configured?'留空保留已保存 Key':'粘贴该独立 ASR Key'}/></Field>
        <Field label="实际转录 Model ID" required hint="手动填写供应商明确支持的转录 ID。不要填语音合成、普通 Chat、Embedding 或自行猜测的 ID。"><Input aria-label="ASR 实际转录模型" maxLength={80} value={form.upstream_model} disabled={saving||loading} onChange={e=>change('upstream_model',e.target.value)} placeholder="例如：已开通的 transcription model ID"/></Field>
        <span className="small muted span2">{config.price_per_minute?config.price_per_minute+' 积分 / 分钟，可在「积分计费」修改。':'可先保存未启用的绑定。启用前请到「积分计费」设置每分钟积分。'}</span>
      </div>
      {config.key_configured&&<Check label="清除已保存的 ASR Key（同时停用）" checked={form.clearKey} disabled={saving||loading} onChange={v=>change('clearKey',v)} hint="仅影响独立语音转文字服务；不会清除其他模型 Key。"/>}
      <Check label="确认 ASR 协议兼容" checked={form.confirmCompatible} disabled={saving||loading||form.clearKey} onChange={v=>change('confirmCompatible',v)} hint="我已核实该真实模型支持 OpenAI-compatible multipart audio/transcriptions（音频输入、文字输出）；不只是根据模型名称猜测。绑定或新 Key 变更后必须重新确认。"/>
      <Check label="启用 kaka-asr" checked={form.enabled} disabled={saving||loading||form.clearKey} onChange={v=>change('enabled',v)} hint="默认停用。新绑定、改地址、改实际模型、换 Key 会取消待启用状态，只有你明确勾选后保存才可启用。保存配置不代表真实效果已经验证。"/>
    </div>
  </Modal></div>:null}
 </section>;
}
