export const ORG_RATE_CODE='org_rate_limited';
export function rateWaitSeconds(value){return Number.isSafeInteger(value)&&value>0&&value<=86400?value:null;}
export function orgRateMessage(code,seconds){
 if(code!==ORG_RATE_CODE)return null;
 const wait=rateWaitSeconds(seconds);
 return '本机构该类操作过于频繁，当前请求未完成。'+(wait===null?'请稍后手动重试。':'请等待 '+wait+' 秒后手动重试。');
}
export function cloudResponseError(reply,fallback='云端请求没有成功。'){
 const code=reply?.error?.code||reply?.code||'request_failed',retryAfter=rateWaitSeconds(reply?.retry_after??reply?.error?.retry_after);
 const original=typeof reply?.error==='string'?reply.error:reply?.error?.message;
 const error=Object.assign(Error(orgRateMessage(code,retryAfter)||original||fallback),{code,status:reply?.status});
 if(retryAfter!==null)error.retryAfter=retryAfter;
 return error;
}
