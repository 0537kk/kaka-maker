import React,{useEffect,useRef,useState} from 'react';
import {Info,RefreshCw,Smartphone} from 'lucide-react';
import {api} from '../api.js';
import {Badge,Button} from '../components.jsx';
import {ADMIN_SMS_STATUS,adminSmsState,parseSmsStatus} from './sms-reset.js';
const variables=['KAKA_SMS_MODE','KAKA_SMS_SECRET_ID','KAKA_SMS_SECRET_KEY','KAKA_SMS_SDK_APP_ID','KAKA_SMS_REGION','KAKA_SMS_SIGN_NAME','KAKA_SMS_RESET_TEMPLATE_ID','KAKA_SMS_BIND_TEMPLATE_ID','KAKA_SMS_OTP_SECRET'];
const limitLabels={phone_per_day:'手机号每日上限',phone_interval_seconds:'同手机号发送间隔（秒）',ip_per_10_minutes:'IP 每10分钟上限',ip_per_day:'IP 每日上限',global_per_minute:'平台每分钟上限',global_per_day:'平台每日上限',attempts_per_code:'验证码最大尝试次数'};
export default function SmsStatusPanel({refreshNonce=0}){
 const [state,setState]=useState(null),[loading,setLoading]=useState(true),[error,setError]=useState(false);const alive=useRef(true),seq=useRef(0);
 async function refresh(){const n=++seq.current;setLoading(true);setError(false);setState(null);try{const actual=parseSmsStatus(await api(ADMIN_SMS_STATUS),{admin:true});if(alive.current&&seq.current===n)setState(actual);}catch{if(alive.current&&seq.current===n)setError(true);}finally{if(alive.current&&seq.current===n)setLoading(false);}}
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;seq.current++;};},[]);useEffect(()=>{void refresh();},[refreshNonce]);
 const st=loading?{label:'正在核对短信状态…',tone:'gray'}:adminSmsState(state);
 return <section className="card" data-testid="sms-status-panel" style={{marginTop:14,padding:15,border:'1px solid #dbe7ff',background:'#f8fbff'}}>
  <div className="row between wrap" style={{gap:8}}><div className="row" style={{gap:7}}><Smartphone size={18}/><b>短信与验证码</b><Badge dot tone={st.tone}>{st.label}</Badge></div><Button type="button" variant="outline" icon={RefreshCw} loading={loading} onClick={refresh}>刷新短信状态</Button></div>
  {error&&<div className="notice warn" role="alert" style={{marginTop:9}}>无法读取服务器短信状态。不会将未确认配置视为已启用。</div>}
  {state&&<div className="grid g3" style={{gap:10,marginTop:10}}><div><span className="small muted">密码重置</span><b className="block">{state.reset_available?'可发起验证请求':'暂不可用'}</b></div><div><span className="small muted">手机号换绑</span><b className="block">{state.bind_available?'可发起验证请求':'暂不可用'}</b></div><div><span className="small muted">验证码时效</span><b className="block">{state.expires_in} 秒</b></div></div>}
  {state&&Object.keys(state.limits).length>0&&<div className="row wrap" style={{gap:10,marginTop:10,fontSize:12}}>{Object.entries(state.limits).map(([key,v])=><span key={key} className="muted">{limitLabels[key]}：<b>{v}</b></span>)}</div>}
  <div className="notice info" style={{margin:'12px 0',alignItems:'flex-start'}}><Info size={15}/><span>这是服务器去敏配置状态。配置就绪不代表已经验证真实短信发送或送达。开发演示不会发送短信；生产未配置时停用。后台不提供明文密钥输入、试发或伪启用功能。</span></div>
  <details><summary style={{cursor:'pointer',fontWeight:600}}>部署人员配置说明（只读）</summary><p className="small muted" style={{lineHeight:1.7}}>请部署人员在服务端安全配置环境变量，设置 <code>KAKA_SMS_MODE=tencent</code>，配置受审核的密码重置及手机号换绑模板（各一个六位验证码变量、五分钟有效）；<code>KAKA_SMS_OTP_SECRET</code> 使用独立且至少32字符的密钥。完成部署并重启服务后刷新此处。显式非生产开发环境才允许 <code>KAKA_SMS_MODE=dev</code>。</p><div className="row wrap" style={{gap:6}}>{variables.map(k=><span key={k} className="badge gray mono" style={{overflowWrap:'anywhere'}}>{k}</span>)}</div><p className="small muted" style={{marginTop:7}}>仅展示环境变量名称，不读取、展示或写入任何密钥值。</p></details>
 </section>;
}
