import React, { useState } from 'react';
import { AlertTriangle, Save } from 'lucide-react';
import { api } from '../api.js';
import { Button, Field, Input, Modal, Select } from '../components.jsx';
import {
  acceptsProvider, bindingBody, connectionBody, impacts, impactLabel, keyStatus, parsePrice,
  preview, priceBody, protocolOf, readOptions, studentWarning,
} from './ai-capabilities.js';
import { parseAsrConfig } from './asr-config.js';

function Warning({children}) {
  return <div className="notice warn"><AlertTriangle size={15}/><span>{children}</span></div>;
}
function Check({checked,onChange,children}) {
  return <label className="ai-check"><input type="checkbox" checked={checked} onChange={e=>onChange(e.target.checked)}/>{children}</label>;
}
function Editor({title,onClose,submit,saveLabel,children,disabled}) {
  const [busy,setBusy] = useState(false), [error,setError] = useState('');
  async function save() {
    if (busy || disabled) return;
    setBusy(true); setError('');
    try { await submit(); } catch (e) { setError(e.message || '保存未确认，请刷新后重试。'); }
    finally { setBusy(false); }
  }
  return <Modal open width={590} title={title} onClose={()=>!busy && onClose()}
    footer={<><Button variant="outline" disabled={busy} onClick={onClose}>取消</Button>
      <Button icon={Save} loading={busy} disabled={disabled} onClick={save}>{saveLabel}</Button></>}>
    <fieldset disabled={busy} className="ai-fields stack" onChange={()=>setError('')}>
      {children}
      {error && <div role="alert" className="login-err">{error}</div>}
    </fieldset>
  </Modal>;
}

function Options({row,options,onChange}) {
  const field = (key,label,props={}) => <Field label={label}><Input aria-label={label} value={options[key]??''} placeholder="使用供应商默认值" {...props} onChange={e=>onChange(key,e.target.value)}/></Field>;
  switch (row.name) {
    case 'kaka-chat': return <>
      <Field label="推理强度" hint="仅支持带思考开关的 DeepSeek 模型。桌面端的选择优先。">
        <Select aria-label="推理强度" value={options.reasoning_effort??''} onChange={e=>onChange('reasoning_effort',e.target.value)}
          options={[['','供应商默认'],['none','关闭'],['minimal','极低'],['low','低'],['medium','中'],['high','高'],['xhigh','极高']]}/>
      </Field>
      <Check checked={!!options.vision} onChange={v=>onChange('vision',v)}>允许对话接收图片输入，已核实模型支持看图</Check>
    </>;
    case 'kaka-image': return field('size','图片尺寸',{placeholder:'例如 2K 或 1024x1024'});
    case 'kaka-video': return field('duration','视频时长（2–15 秒）',{type:'number',min:2,max:15});
    case 'kaka-podcast': return <div className="form-grid">
      <Field label="主播人数"><Select aria-label="主播人数" value={options.speakers??''} onChange={e=>onChange('speakers',e.target.value)} options={[['','供应商默认'],[1,'单人'],[2,'双人']]}/></Field>
      {field('duration','播客时长（1–30 分钟）',{type:'number',min:1,max:30})}
    </div>;
    case 'kaka-voice': return <div className="form-grid">{field('voice','音色 ID',{maxLength:48})}{field('speed','语速（0.5–2 倍）',{type:'number',min:0.5,max:2,step:0.1})}</div>;
    case 'kaka-realtime': return field('voice','语音对话音色 ID',{maxLength:40,placeholder:'默认 alloy'});
    default: return null;
  }
}

export function BindingEditor({row,providers,goTo,token,onClose,onDone}) {
  const choices = providers.filter(p=>acceptsProvider(row.name,p));
  const [form,setForm] = useState(()=>({
    provider:choices.some(p=>p.provider===row.provider)?row.provider:'',
    upstream_model:row.upstream_model || '',enabled:row.enabled && row.ready,options:readOptions(row),
  }));
  const profile = choices.find(p=>p.provider===form.provider);
  const candidates = (profile?.model_catalog || []).filter(m=>m.id &&
    (m.capability===row.modality || (row.name==='kaka-realtime' && m.capability==='audio') || m.capability===row.name.slice(5) || !m.capability || m.capability==='unknown' || m.capability==='other'));
  const connected = profile?.enabled && profile.key_configured && !profile.key_error;
  const help = row.name==='kaka-realtime' ? '面向教师和机构管理员，逐轮录音和语音回复。需支持音频输入输出的 OpenAI 兼容连接，按输入时长计费。' :
    row.name==='kaka-chat' ? '支持 OpenAI 或方舟兼容连接。编程创作需模型支持工具调用。' :
    row.name==='kaka-podcast' ? '需支持音频节目生成的方舟兼容模型。主播人数和时长为生成目标，实际效果由模型决定。' : '需方舟兼容连接。';
  async function save() {
    const body = bindingBody(row,form,profile);
    const {data} = await api('/admin/ai-capabilities/'+row.name,{method:'PUT',body,expectedToken:token});
    if (data?.name!==row.name || data.provider!==body.provider || data.upstream_model!==body.upstream_model || Boolean(data.enabled)!==body.enabled) {
      throw Error('保存结果未确认，请刷新核对。');
    }
    onDone(row.label+'配置已保存');
  }
  return <Editor title={'配置'+row.label+' · '+row.name} onClose={onClose} submit={save} saveLabel="保存配置" disabled={!form.options || !choices.length}>
    <Field label="供应商" required hint={help}>
      <Select aria-label="供应商" value={form.provider} placeholder="选择供应商"
        options={choices.map(p=>[p.provider,p.label+(p.enabled&&p.key_configured?'':'（连接未就绪）')])}
        onChange={e=>setForm({...form,provider:e.target.value,upstream_model:'',enabled:false,options:{}})}/>
    </Field>
    {(!choices.length || (profile && !connected)) && <div className="row wrap small">
      需先配置可用的供应商连接。<Button variant="outline" size="sm" onClick={()=>goTo('providers')}>前往供应商管理</Button>
    </div>}
    <Field label="真实模型 ID" required hint="手动输入或从已读目录选择。更换模型后需要重新启用。">
      <Input aria-label="真实模型 ID" disabled={!profile} placeholder="填写 Model ID 或 Endpoint ID" list="ai-directory"
        value={form.upstream_model} onChange={e=>setForm({...form,upstream_model:e.target.value,enabled:false})}/>
      <datalist id="ai-directory">{candidates.map(m=><option key={m.id} value={m.id}/>)}</datalist>
    </Field>
    {form.options ? <Options row={row} options={form.options} onChange={(key,value)=>setForm({...form,options:{...form.options,[key]:value}})}/>
      : <Warning>无法读取原有模型参数，请核实后再修改。</Warning>}
    {!row.priced && <Warning>可先保存停用的绑定。启用前请到「积分计费」设置单价。</Warning>}
    <Check checked={form.enabled} onChange={enabled=>setForm({...form,enabled})}>启用{row.label}</Check>
    {row.studentMedia && <Warning>{studentWarning}</Warning>}
  </Editor>;
}

export function ConnectionEditor({profile,data,token,onClose,onDone}) {
  const related = profile ? impacts(profile,data.models) : [];
  const [form,setForm] = useState({
    provider:profile?.provider || 'custom-', label:profile?.label || '', base_url:profile?.base_url || '',
    protocol:profile ? protocolOf(profile) : 'openai', api_key:'', enabled:!!profile?.enabled, clear_key:false, confirmed:false,
  });
  function update(next) { setForm({...form,confirmed:false,...next}); }
  function field(key) { return {value:form[key],onChange:e=>update({[key]:e.target.value})}; }
  async function save() {
    const body = connectionBody(form,profile,data.providers,related);
    const id = form.provider.trim();
    let reply;
    try { reply = await api('/admin/ai-connections/'+encodeURIComponent(id),{method:'PUT',body,privateRequest:true,expectedToken:token}); }
    catch (e) {
      update({api_key:''});
      const hints = {
        unapproved_ai_host:'该主机未获部署许可，请核对 HTTPS 地址或联系部署人员。',
        api_key_required:'请重新填写密钥。',
        shared_provider_change_requires_confirmation:'关联能力已变化，请关闭窗口并刷新后重新确认。',
        secure_transport_required:'请通过 HTTPS 或本机安全连接操作。',
        invalid_capability:'请核对名称、地址、密钥与连接协议。',
      };
      throw Error(hints[e.code] || '未能确认保存结果，请刷新后核对连接状态。');
    }
    const actual = reply?.data?.providers?.find(p=>p.provider===id);
    if (!actual || actual.enabled!==form.enabled || (body.api_key && !actual.key_configured) || (body.clear_key && actual.key_configured)) {
      update({api_key:''});
      throw Error('未能核对供应商回执，请关闭并刷新。');
    }
    onDone('供应商连接已保存');
  }
  return <Editor title={profile?'编辑供应商 · '+profile.label:'添加供应商'} onClose={onClose} submit={save} saveLabel="保存连接">
    <div className="form-grid">
      <Field label="供应商名称" required><Input aria-label="供应商名称" maxLength={48} {...field('label')}/></Field>
      <Field label="连接标识" required hint="创建后不能修改"><Input aria-label="连接标识" disabled={!!profile} maxLength={39} {...field('provider')}/></Field>
      <Field label="连接协议" className="span2" hint="OpenAI 兼容连接支持对话及语音对话，方舟兼容连接支持对话及媒体生成。">
        <Select aria-label="连接协议" disabled={!!profile} options={[['openai','OpenAI 兼容'],['ark','方舟兼容']]} {...field('protocol')}/>
      </Field>
      <Field label="Base URL" className="span2" required hint="仅限部署允许的 HTTPS 主机。更换地址后必须重新填写密钥。">
        <Input aria-label="Base URL" value={form.base_url} onChange={e=>update({base_url:e.target.value,api_key:''})} placeholder="https://api.openai.com/v1"/>
      </Field>
      <Field label="API Key" className="span2" hint={profile?.key_configured?'已保存 '+keyStatus(profile)+'，地址不变时可留空保留。':'密钥在服务端加密保存，仅显示掩码。'}>
        <Input aria-label="API Key" autoComplete="new-password" type="password" spellCheck={false} disabled={form.clear_key} {...field('api_key')}/>
      </Field>
    </div>
    <div className="row wrap">
      <Check checked={form.enabled} onChange={enabled=>update({enabled,clear_key:false})}>启用连接</Check>
      {(profile?.key_configured || profile?.key_error) && <Check checked={form.clear_key} onChange={clear_key=>update({clear_key,api_key:'',enabled:false})}>清除密钥并停用</Check>}
    </div>
    {(related.length>0 || form.clear_key) && <>
      <Warning>影响范围为{impactLabel(related)}。停用或清除密钥会停用全部关联模型。重新启用连接后，需逐一启用模型。
        {related.some(id=>['kaka-image','kaka-voice'].includes(id)) && studentWarning}
      </Warning>
      <Check checked={form.confirmed} onChange={confirmed=>update({confirmed})}>我已核对并确认本次修改的影响</Check>
    </>}
  </Editor>;
}

export function PriceEditor({row,token,onClose,onDone}) {
  const [draft,setDraft] = useState({...row});
  const chat = row.modality === 'chat', asr = row.modality === 'asr';
  function field(key,label) {
    return <Field label={label} required><Input type="number" min={chat?0:1} max={1000000} step={chat?'any':1}
      aria-label={label} value={draft[key]??''} onChange={e=>setDraft({...draft,[key]:e.target.value})}/></Field>;
  }
  let estimate;
  try { estimate = preview(row,draft); } catch { /* The draft is incomplete. */ }
  async function save() {
    const body = priceBody(row,draft);
    const {data} = await api('/admin/ai-capabilities/'+row.name+'/price',{method:'PUT',body,expectedToken:token});
    if (asr) {
      const actual = parseAsrConfig(data);
      if (actual.revision <= row.revision || actual.price_per_minute !== body.price_per_minute) throw Error('听写单价未核对，请刷新。');
    } else if (data?.name!==row.name || Object.keys(body).some(k=>data[k]!==body[k])) throw Error('保存结果未确认，请刷新单价。');
    onDone(row.label+'单价已保存');
  }
  return <Editor title={'修改单价 · '+row.label} onClose={onClose} submit={save} saveLabel="保存单价">
    {chat ? <div className="form-grid">{field('input_price','输入积分 / 千 Token')}{field('output_price','输出积分 / 千 Token')}</div> :
      field(asr?'price_per_minute':'price_per_call',row.unit==='分钟'?'每分钟积分':'每次积分')}
    <div className="notice info">{estimate ? '扣费预览 · '+estimate[0]+' ≈ '+estimate[1]+' 积分' : '请输入有效单价查看扣费预览。'}</div>
    {row.studentMedia && <Warning>{studentWarning}</Warning>}
  </Editor>;
}

export function ExchangeEditor({rate,token,onClose,onDone}) {
  const [value,setValue] = useState(rate??'');
  async function save() {
    const amount = parsePrice(value);
    const {data} = await api('/admin/settings',{method:'PUT',body:{settings:{'billing.points_per_yuan':amount}},expectedToken:token});
    if (data?.['billing.points_per_yuan']!==amount) throw Error('保存结果未确认，请刷新兑换比例。');
    onDone('积分兑换比例已保存');
  }
  return <Editor title="修改兑换比例" onClose={onClose} submit={save} saveLabel="保存兑换比例">
    <Field label="每元兑换积分" required hint="只影响后续充值订单，已有积分和模型单价保持不变。">
      <Input aria-label="每元兑换积分" type="number" min={1} max={1000000} value={value} onChange={e=>setValue(e.target.value)}/>
    </Field>
  </Editor>;
}

export function Directory({profile,onClose}) {
  const [query,setQuery] = useState('');
  const ids = profile.model_catalog.map(m=>m.id).filter(id=>id.toLowerCase().includes(query.toLowerCase()));
  return <Modal open title={profile.label+' · 模型目录'} onClose={onClose}>
    <p className="small muted mb12">本次读取仅供选择，未修改任何绑定。请在「模型管理」核对实际能力后配置。</p>
    <Input aria-label="搜索模型目录" value={query} onChange={e=>setQuery(e.target.value)} placeholder="按模型 ID 搜索"/>
    <div className="ai-directory">{ids.length ? ids.map(id=><div key={id} className="mono">{id}</div>) : '没有符合条件的模型'}</div>
  </Modal>;
}
