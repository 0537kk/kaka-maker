import React from 'react';
import {Badge,Field,Input,Select} from '../components.jsx';
import {ACCOUNT_EXPIRY_HINT,accountExpiryView,accountExpiryDraft} from './account-expiry.js';

export function AccountExpiryControls({draft,onChange}) {
 const preserving=draft?.mode==='preserve'||(!draft?.creating&&accountExpiryDraft(draft?.original).mode==='preserve');
 return <div className="stack" style={{gap:7}}>
  <Select aria-label="账号有效期设置" value={draft?.mode||'preserve'} onChange={e=>onChange({...draft,mode:e.target.value})}
   options={[...(preserving?[{value:'preserve',label:'保留原记录（需核对）'}]:[]),{value:'unlimited',label:'无限期'},{value:'limited',label:'指定到期时间'}]}/>
  {draft?.mode==='limited'?<Input aria-label="账号到期时间（北京时间）" type="datetime-local" step="0.001" value={draft.local||''} onChange={e=>onChange({...draft,local:e.target.value})}/>:null}
  {draft?.mode==='preserve'?<span className="small muted">原有效期未获核对或配置异常。保留原记录不会改变有效期；请选择明确的新设置才能修复。</span>:null}
 </div>;
}
export function AccountExpiryField({draft,onChange,className=''}){return <Field label="账号有效期" hint={ACCOUNT_EXPIRY_HINT} className={className}><AccountExpiryControls draft={draft} onChange={onChange}/></Field>;}
export function AccountExpiryBadge({value}) {
 const v=accountExpiryView(value);
 return <div className="stack" style={{gap:4,minWidth:112}}><span><Badge tone={v.tone}>{v.label}</Badge></span>{v.time?<span className="small muted">{v.time}</span>:null}</div>;
}
