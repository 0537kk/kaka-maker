const CODE='org_rate_limited';
function waitSeconds(v){return Number.isSafeInteger(v)&&v>=1&&v<=86400?v:null;}
function retryHeaderSeconds(value){return typeof value==='string'&&/^\d{1,5}$/.test(value)?waitSeconds(Number(value)):null;}
function message(seconds){const wait=waitSeconds(seconds);return '本机构该类操作过于频繁，当前请求未完成。'+(wait===null?'请稍后手动重试。':'请等待 '+wait+' 秒后手动重试。');}
// Gateway structured events may retain a business code and explicit retry
// interval. Only that known code is recognized, never generated model text.
function gatewayRateError(payload){
 const nested=payload?.error;
 const code=payload?.code??nested?.code;
 const text=typeof payload?.message==='string'?payload.message.slice(0,600):typeof nested?.message==='string'?nested.message.slice(0,600):'';
 // Some SDKs wrap the exact server JSON error in a 429 exception string.
 // Only accept the fixed business code plus exact server wait wording, and
 // only within a gateway error event; model message.delta is never classified.
 const fixed=/本机构该范围访问频率已达上限，请等待 ([1-9]\d{0,4}) 秒后重试/.exec(text);
 const wrapped=code===undefined&&/429/.test(text)&&/['"]code['"]\s*:\s*['"]org_rate_limited['"]/.test(text)&&Boolean(fixed);
 if(code!==CODE&&!wrapped)return null;
 if(payload?.status!==undefined&&payload.status!==429)return null;
 const wait=waitSeconds(payload?.retry_after??nested?.retry_after)??(fixed?waitSeconds(Number(fixed[1])):null);
 return {code:CODE,message:message(wait),...(wait===null?{}:{retry_after:wait})};
}
module.exports={ORG_RATE_CODE:CODE,retryHeaderSeconds,orgRateMessage:message,gatewayRateError};
