import React,{useEffect,useRef,useState} from 'react';
import QRCode from 'qrcode';
import {AlertTriangle,CheckCircle2,Clock,Copy,Info,RefreshCw,Wallet} from 'lucide-react';
import {Badge,Button,Modal} from '../components.jsx';
import {fmtMoney,fmtNum,fmtTime} from '../api.js';
import {safeWechatPayUrl,channelLabel,orderStateLabel,canMockSimulate,verifiedCredit} from './recharge-policy.js';
import {INVOICE_LABELS} from './invoice-policy.js';
import {refundGate,refundStatusLabel} from './refund-policy.js';

export function PaymentStatus({status,loading,error,onRefresh}){
 const real=status?.mode==='wechat'&&status.available===true,dev=status?.mode==='dev'&&status.available===true&&status.simulation_allowed===true;
 const label=loading?'正在核对支付通道…':error||!status?'支付状态未确认 · 禁止新建':real?'微信 Native · 真实支付':dev?'开发演示 · 不真实收款':'未配置支付 · 禁止新建';
 return <div className="card" data-testid="payment-status" style={{padding:13,marginBottom:14,background:'#f8fbff',border:'1px solid #dbe7ff'}}><div className="row between wrap" style={{gap:8}}><div className="row wrap" style={{gap:8}}><Wallet size={18}/><b>支付通道</b><Badge dot tone={real?'green':dev?'amber':'gray'}>{label}</Badge>{status&&<Badge tone={refundGate(status)?'green':'gray'}>{refundGate(status)?'全额原路退款已开放':'暂未开放新退款'}</Badge>}</div><Button type="button" variant="outline" size="sm" icon={RefreshCw} loading={loading} onClick={onRefresh}>刷新支付状态</Button></div><p className="small muted" style={{margin:'8px 0 0'}}>{real?'仅支持真实微信 Native 扫码，创建订单不会扣款。请在微信核对名称及金额后自主支付；积分仅依据服务端可信核验结果入账。':dev?'仅开发演示允许模拟支付，不发起真实扣款。':loading?'请等待真实服务端状态。':'支付服务尚不可用或状态无法核对，请联系平台管理员；仍可查看已有订单。'}</p></div>;
}
export function OrderStatus({order}){
 const label=orderStateLabel(order),verifiedPaid=verifiedCredit(order),mock=order.channel==='mock';
 return <div><Badge dot tone={verifiedPaid?'green':order.status==='pending'||order.payment_state==='review_required'||order.provider_trade_state==='REFUND'?'amber':'gray'}>{verifiedPaid?(mock?'模拟已入账':'已核验支付成功'):label}</Badge>{order.payment_state==='legacy_unverified'&&order.status==='paid'?<span className="small muted"> 历史状态：已支付</span>:null}{order.refund_status&&<div className="small muted" style={{marginTop:4}}>退款：{refundStatusLabel({status:order.refund_status})}</div>}{order.invoice_status&&<div className="small muted" style={{marginTop:4}}>发票：{INVOICE_LABELS[order.invoice_status]||'状态未确认'}</div>}</div>;
}
function LocalQr({url}){
 const safe=safeWechatPayUrl(url),[image,setImage]=useState(null),[failed,setFailed]=useState(false),seq=useRef(0);
 useEffect(()=>{const n=++seq.current;setImage(null);setFailed(false);if(safe){QRCode.toDataURL(safe,{width:264,margin:4,errorCorrectionLevel:'M',color:{dark:'#101010',light:'#ffffff'}}).then(value=>{if(seq.current===n&&/^data:image\/png;base64,/.test(value))setImage({url:safe,src:value});}).catch(()=>{if(seq.current===n)setFailed(true);});}return()=>{seq.current++;};},[safe]);
 if(!safe)return null;
 return image?.url===safe?<img data-testid="wechat-pay-qr" src={image.src} alt="微信 Native 真实支付二维码" width={264} height={264} style={{display:'block',margin:'0 auto',maxWidth:'100%',height:'auto',imageRendering:'pixelated',border:'1px solid #e4e8f0',borderRadius:8}}/>:<div className="small muted" role="status" style={{padding:14}}>{failed?'本地二维码生成失败，请使用复制链接或重新查询。':'正在本地生成微信支付二维码…'}</div>;
}
export function RechargeOrderModal({order,paymentStatus,busy,onClose,onReconcile,onRetry,onSimulate,notify}){
 const real=order?.channel==='wechat',mock=order?.channel==='mock',pending=order?.status==='pending',verifiedPaid=verifiedCredit(order);const url=real&&pending&&order.payment_state==='awaiting_payment'?safeWechatPayUrl(order.code_url):null;
 const canReconcile=real&&order?.can_reconcile,canRetry=real&&pending&&order?.can_retry,canSimulate=canMockSimulate(order,paymentStatus);
 async function copy(){if(!url||busy)return;try{await navigator.clipboard.writeText(url);notify?.('已复制微信支付链接，仅当前订单。','success');}catch{notify?.('未能复制支付链接，请使用真实二维码或查询。','error');}}
 return <Modal open={Boolean(order)} title={real?'微信支付订单':mock?'模拟支付订单':'充值订单（未核验）'} width={490} onClose={onClose} footer={order?<><Button type="button" variant="outline" disabled={Boolean(busy)} onClick={onClose}>{pending?'稍后支付':'完成'}</Button>{canReconcile?<Button type="button" data-testid="wechat-reconcile" icon={RefreshCw} loading={busy==='reconcile'} disabled={Boolean(busy)} onClick={()=>onReconcile(order)}>查询支付状态</Button>:null}{canSimulate?<Button type="button" data-testid="recharge-simulate" icon={CheckCircle2} loading={busy==='simulate'} disabled={Boolean(busy)} onClick={()=>onSimulate(order)}>模拟支付（仅开发）</Button>:null}</>:null}>
  {order&&<><div style={{textAlign:'center'}}>{url&&<><LocalQr url={url}/><p className="small muted" style={{margin:'7px 0'}}>请打开微信扫一扫，确认实际订单金额后自主支付。</p><Button variant="outline" size="sm" type="button" icon={Copy} disabled={Boolean(busy)} onClick={copy}>复制微信支付链接</Button></>}
    {!url&&real&&pending&&<div className="notice warn" style={{textAlign:'left'}}><AlertTriangle size={15}/><span>二维码尚未返回或当前不可展示。请查询原订单的真实支付状态；仅服务端确认可恢复时才允许请求原订单二维码。</span></div>}
    {mock&&pending&&<div className="notice warn" style={{textAlign:'left'}}><Info size={15}/><span>开发演示 · 非真实收款。不会显示真实付款二维码；仅可在明确开发模式下使用模拟按钮。</span></div>}
    {real&&order.provider_trade_state==='REFUND'&&<div className="notice warn" role="status">{order.refund_status==='completed'?'原充值的关联退款已核验完成，积分状态见退款记录。':'微信报告退款状态，需人工核对。本页面未发起退款，积分未自动扣回。'}</div>}
    {verifiedPaid&&<div className="notice info" role="status"><CheckCircle2 size={15}/><span>{mock?'模拟已入账（没有真实收款）':(order.refund_status?`原充值支付已核验。当前退款：${refundStatusLabel({status:order.refund_status})}；积分以退款记录和实际余额为准。`:'已核验支付成功，到账积分以服务端订单为准。')}</span></div>}
    <div style={{fontSize:26,fontWeight:800,marginTop:10}}>{fmtMoney(order.amount)}</div><div className="small muted">订单锁定积分 <b>{fmtNum(order.points)}</b> · <OrderStatus order={order}/></div>
   </div><div className="pay-order-box mt12"><div><div className="po-k">商户订单号</div><div className="po-v mono" style={{overflowWrap:'anywhere'}}>{order.out_trade_no}</div></div><div><div className="po-k">支付方式</div><div className="po-v">{channelLabel(order)}</div></div><div><div className="po-k">创建时间</div><div className="po-v">{fmtTime(order.created_at)}</div></div><div><div className="po-k">核验状态</div><div className="po-v">{orderStateLabel(order)}{order.provider_trade_state?` · ${order.provider_trade_state}`:''}</div></div></div>
   {canRetry&&<div className="notice info mt12" style={{display:'block'}}><p>服务端允许恢复原订单。不会生成新的商户订单号；仅在可信查询确认不存在原支付单时请求二维码。</p><Button variant="outline" type="button" loading={busy==='retry'} disabled={Boolean(busy)} onClick={()=>onRetry(order)}>恢复支付二维码</Button></div>}
   {real&&pending&&<div className="notice info mt12"><Clock size={15}/><span>点击查询仅核验支付状态，不会模拟支付或自动付款。请勿因页面未到账而重复新建订单。</span></div>}
  </>}
 </Modal>;
}
