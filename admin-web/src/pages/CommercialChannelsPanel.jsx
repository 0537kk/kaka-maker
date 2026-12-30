import React,{useEffect,useRef,useState} from 'react';
import {api,auth,useAuth} from '../api.js';
import {Badge,Button} from '../components.jsx';
import {can} from '../permissions.js';
const yes=v=>typeof v==='boolean';
function parse(d){
 const s=d?.sms,p=d?.payment;
 if(d?.external_verification!=='not_performed'||!s||!p||!['disabled','dev','tencent'].includes(s.mode)||![s.configuration_ready,s.reset_available,s.bind_available].every(yes)||!['disabled','dev','wechat'].includes(p.mode)||![p.configuration_ready,p.payment_available,p.refunds_enabled,p.simulation_allowed].every(yes)||s.configuration_ready!==(s.mode==='tencent')||p.configuration_ready&&p.mode!=='wechat'||p.refunds_enabled&&p.mode!=='wechat'||p.simulation_allowed!==(p.mode==='dev'))throw Error();
 return {sms:{mode:s.mode,ready:s.configuration_ready},payment:{mode:p.mode,ready:p.configuration_ready,refunds:p.refunds_enabled}};
}
export default function CommercialChannelsPanel(){
 const {user}=useAuth()||{},allowed=user?.role==='platform_admin'&&can(user,'platform.manage');
 const [state,setState]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(false),token=auth.token;
 const active=useRef(false),owner=useRef(token);owner.current=token;
 useEffect(()=>{active.current=true;setState(null);setError(false);return()=>{active.current=false;};},[token]);
 async function refresh(){if(!allowed||busy||!token)return;setBusy(true);setError(false);setState(null);try{const r=await api('/admin/commercial/channels/status',{privateRequest:true,expectedToken:token});if(active.current&&owner.current===token&&auth.token===token)setState(parse(r.data));}catch{if(active.current&&owner.current===token)setError(true);}finally{if(active.current)setBusy(false);}}
 if(!allowed)return null;return <section className="card" data-testid="commercial-channel-readiness" style={{padding:16,marginTop:12}}><div className="row between"><b>商业通道配置就绪核对</b><Button size="sm" variant="outline" loading={busy} onClick={refresh}>核对已配置通道</Button></div>
 <p className="small muted">只读取服务端实际部署配置的脱敏状态，不测试真实短信、商户、支付或退款。配置就绪≠外部实际交付验证，正式凭据应由获授权的部署人员离线保管。</p>
 {error&&<p className="small muted">配置状态无法核对。</p>}{state&&<div className="stack">
 {[['腾讯云短信',state.sms.ready?'配置就绪 · 未实测':state.sms.mode==='dev'?'仅开发演示':'未开通或未就绪',state.sms.ready],['微信 Native 充值',state.payment.ready?'配置就绪 · 未实测':state.payment.mode==='dev'?'仅开发模拟':'未开通或未就绪',state.payment.ready],['微信退款',state.payment.refunds?'显式启用 · 未实测':'未启用',state.payment.refunds]].map(([label,text,ok])=><div key={label} className="row between"><span>{label}</span><Badge tone={ok?'green':'gray'}>{text}</Badge></div>)}
 </div>}</section>;
}
