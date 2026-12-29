export const ASR_CONFIG_PATH='/admin/asr-config';
export const ASR_NAME='kaka-asr';
const MODEL=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
const KEY=/^[\x21-\x7e]{8,256}$/;
const LABEL=/^[^\u0000-\u001f\u007f]{1,80}$/;
const HOST=/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;
const numberIn=(value,min,max)=>Number.isSafeInteger(value)&&value>=min&&value<=max;
const asText=v=>typeof v==='string'?v:'';
const cleanBase=v=>asText(v).trim().replace(/\/+$/,'');
export function parseAsrConfig(reply){
 const d=reply?.data??reply;
 if(!d||d.id!==ASR_NAME||d.provider!=='openai-compatible-asr'||!['provider_label','base_url','upstream_model'].every(k=>typeof d[k]==='string')||!['enabled','compatible_confirmed','key_configured','ready'].every(k=>typeof d[k]==='boolean')||!numberIn(d.revision,1,Number.MAX_SAFE_INTEGER)||!numberIn(d.price_per_minute,0,1000000)||!Array.isArray(d.allowed_hosts)||d.allowed_hosts.some(x=>typeof x!=='string'||!HOST.test(x.toLowerCase())))throw Error('无法核对语音转文字配置状态，请刷新。');
 return {id:ASR_NAME,provider:d.provider,provider_label:d.provider_label,base_url:d.base_url,upstream_model:d.upstream_model,enabled:d.enabled,compatible_confirmed:d.compatible_confirmed,price_per_minute:d.price_per_minute,key_configured:d.key_configured,key_hint:typeof d.key_hint==='string'&&/^[•*]{4,12}[A-Za-z0-9._:-]{0,4}$/.test(d.key_hint)?d.key_hint:null,ready:d.ready,revision:d.revision,allowed_hosts:[...new Set(d.allowed_hosts.map(h=>h.toLowerCase()))],test_loopback_allowed:d.test_loopback_allowed===true};
}
export function validateAsrBase(input,config){
 const raw=asText(input).trim();
 // The address is a base URL, not the full transcription endpoint. Reject
 // alternate ports, ambiguous escapes, credentials and arbitrary paths.
 if(!/^https?:\/\/[A-Za-z0-9.-]+(?::[0-9]+)?(?:\/[A-Za-z0-9._~-]+)*\/?$/.test(raw)||raw.includes('..')||/\/(?:\.|\.\.)(?:\/|$)/.test(raw)||/\/audio\/transcriptions\/?$/i.test(raw))throw Error('请填写合法的 ASR Base URL（不含完整 /audio/transcriptions 路径、查询参数或凭据）。');
 let url;try{url=new URL(raw);}catch{throw Error('ASR Base URL 格式不正确。');}
 const production=url.protocol==='https:'&&!url.port&&config.allowed_hosts.includes(url.hostname.toLowerCase());
 const fixture=config.test_loopback_allowed===true&&url.protocol==='http:'&&url.hostname==='127.0.0.1'&&Boolean(url.port);
 if(!production&&!fixture)throw Error('ASR 地址须使用部署允许的 HTTPS 主机及默认443端口。请联系部署人员配置允许主机。');
 return url.origin+url.pathname.replace(/\/+$/,'');
}
export function initialAsrForm(config){return {provider_label:config.provider_label,base_url:config.base_url,upstream_model:config.upstream_model,price_per_minute:String(config.price_per_minute||''),enabled:config.enabled,api_key:'',clearKey:false,confirmCompatible:false};}
export function changeAsrField(form,field,value){
 if(form[field]===value)return form;
 const next={...form,[field]:value};
 if(['provider_label','base_url','upstream_model','api_key'].includes(field)){next.enabled=false;next.confirmCompatible=false;next.clearKey=false;if(field==='base_url')next.api_key='';}
 if(field==='clearKey'&&value){next.enabled=false;next.api_key='';next.confirmCompatible=false;}
 return next;
}
export function buildAsrConfig(config,form,{forceConfirmation=false}={}){
 const label=asText(form.provider_label).trim(),model=asText(form.upstream_model).trim(),key=asText(form.api_key).trim(),rawBase=cleanBase(form.base_url),baseChanged=rawBase!==cleanBase(config.base_url),bindingChanged=baseChanged||label!==config.provider_label||model!==config.upstream_model;
 const enabled=form.enabled===true;
 if(form.clearKey){if(enabled||key||bindingChanged||Number(form.price_per_minute||0)!==config.price_per_minute)throw Error('清除凭据时必须停用且保持原绑定和单价；新地址须重新填写 Key。');return {revision:config.revision,enabled:false,clear_api_key:true};}
 if(!enabled&&!bindingChanged&&!label&&!model&&!rawBase&&!key&&!form.price_per_minute)return {revision:config.revision,enabled:false};
 if(!LABEL.test(label))throw Error('请输入 1–80 字的独立供应商名称。');
 if(!MODEL.test(model))throw Error('请输入实际转录 Model ID（1–80 个字母、数字及 . _ : -）。');
 const base=validateAsrBase(form.base_url,config),price=Number(form.price_per_minute);
 if(!String(form.price_per_minute).trim()||!numberIn(price,1,1000000))throw Error('每分钟积分必须为 1–1,000,000 的整数。');
 if(key&&!KEY.test(key))throw Error('API Key 须为 8–256 个可见 ASCII 字符，不含空格。');
 if(baseChanged&&!key)throw Error('修改 ASR 地址后必须重新填写 API Key，不会把旧 Key 发送给新主机。');
 if(!config.key_configured&&!key)throw Error('请填写该独立服务实际开通的 API Key。');
 const confirmationNeeded=bindingChanged||Boolean(key)||!config.compatible_confirmed||forceConfirmation;
 if(confirmationNeeded&&!form.confirmCompatible)throw Error('请明确确认所填实际模型支持 OpenAI-compatible multipart audio/transcriptions 协议。');
 return {revision:config.revision,enabled,provider_label:label,base_url:base,upstream_model:model,price_per_minute:price,...(key?{api_key:key}:{}),...(form.confirmCompatible?{confirm_asr_compatible:true}:{})};
}
export function asrStatus(config){
 if(!config)return {label:'未确认配置状态',tone:'amber'};
 if(!config.provider_label||!config.base_url||!config.upstream_model)return {label:config.enabled?'已启用 · 配置不完整':'未配置 · 已停用',tone:config.enabled?'amber':'gray'};
 if(!config.enabled)return {label:'已绑定 · 已停用',tone:'gray'};
 let endpointValid=false;try{validateAsrBase(config.base_url,config);endpointValid=true;}catch{}
 if(config.ready&&config.key_configured&&config.compatible_confirmed&&numberIn(config.price_per_minute,1,1000000)&&LABEL.test(config.provider_label)&&MODEL.test(config.upstream_model)&&endpointValid)return {label:'已启用 · 配置就绪',tone:'green'};
 return {label:'已启用 · 配置待修复',tone:'amber'};
}
export function verifyAsrSave(reply,body){
 const c=parseAsrConfig(reply);
 if(c.revision<=body.revision||c.enabled!==body.enabled||(Object.hasOwn(body,'provider_label')&&c.provider_label!==body.provider_label)||(Object.hasOwn(body,'base_url')&&cleanBase(c.base_url)!==cleanBase(body.base_url))||(Object.hasOwn(body,'upstream_model')&&c.upstream_model!==body.upstream_model)||(Object.hasOwn(body,'price_per_minute')&&c.price_per_minute!==body.price_per_minute)||(body.api_key&&!c.key_configured)||(body.clear_api_key&&c.key_configured)||(body.confirm_asr_compatible&&!c.compatible_confirmed))throw Error('保存回执未能完整核对，请刷新实际配置。');
 return c;
}
