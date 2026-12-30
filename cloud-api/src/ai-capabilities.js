// A change to credentials, a binding and a tariff have different scopes.
// Each operation accepts only its own fields, and never chooses a model from a directory.
import {row,rows,run,tx,now,parseJson} from './db.js';
import {HttpError} from './crud.js';
import {auditAction} from './permissions.js';
import {guard} from './auth.js';
import {saveAsrConfig} from './asr-service.js';
import {encryptSecret,validateApiKey,normalizeBaseUrl,getProviderState,publicProviderConfig} from './ai-provider.js';
import {isValidCatalogModelId,visionModelCompatibility,chatModelCompatibility,isValidProvider} from './ai-provider-catalog.js';
import {approvedConnection,customProvider} from './ai-connection-policy.js';

const definitions = {
  'kaka-chat': ['chat','deepseek',0],
  'kaka-image': ['image','doubao',8],
  'kaka-video': ['video','doubao',50],
  'kaka-podcast': ['audio','doubao',0],
  'kaka-voice': ['audio','doubao',4],
  'kaka-realtime': ['realtime',null,0],
};
const fail = (message, code='invalid_capability') => { throw new HttpError(400,message,code); };
const integer = (x,min,max) => Number.isSafeInteger(x) && x>=min && x<=max;
const shortText = x => typeof x==='string' && x.length<=48 && /^[\p{L}\p{N}_. -]+$/u.test(x) && x.trim()!=='';
const validators = {
  'kaka-chat': {vision:x=>typeof x==='boolean',reasoning_effort:x=>['none','minimal','low','medium','high','xhigh'].includes(x)},
  'kaka-image': {size:x=>typeof x==='string' && /^(?:[124]K|[1-9]\d{2,3}x[1-9]\d{2,3})$/i.test(x)},
  'kaka-video': {duration:x=>integer(x,2,15)},
  'kaka-podcast': {speakers:x=>[1,2].includes(x),duration:x=>integer(x,1,30)},
  'kaka-voice': {voice:shortText,speed:x=>Number.isFinite(x)&&x>=0.5&&x<=2},
  'kaka-realtime': {voice:x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,40}$/.test(x)},
};
function fields(body,allowed) {
  if (!body || Array.isArray(body) || typeof body!=='object' || Object.keys(body).some(k=>!allowed.includes(k))) fail('请只提交本次操作允许的字段');
}
function existing(db,name) {
  if (!Object.hasOwn(definitions,name)) fail('请选择有效的内置能力');
  const m=row(db,'SELECT * FROM ai_models WHERE name=?',[name]);
  if (!m || m.modality!==definitions[name][0]) throw new HttpError(409,'模型标识与原有配置冲突，请核对历史数据','capability_conflict');
  return m;
}
function savePrice(db,name,body) {
  if(name==='kaka-asr'){
    fields(body,['revision','price_per_minute']);
    if(!integer(body.price_per_minute,1,1000000))fail('听写每分钟积分须为 1–1000000 的整数');
    return saveAsrConfig(db,body);
  }
  const m=existing(db,name);
  if (m.modality==='chat') {
    fields(body,['input_price','output_price']);
    if (![body.input_price,body.output_price].every(n=>Number.isFinite(n)&&n>=0&&n<=1000000)) fail('输入和输出价格须在 0 到 1000000 之间');
    run(db,'UPDATE ai_models SET input_price=?,output_price=? WHERE id=?',[body.input_price,body.output_price,m.id]);
  } else {
    fields(body,['price_per_call']);
    if (!integer(body.price_per_call,1,1000000)) fail('积分单价须为 1–1000000 的整数');
    run(db,'UPDATE ai_models SET price_per_call=? WHERE id=?',[body.price_per_call,m.id]);
  }
  return existing(db,name);
}
function saveBinding(db,name,body) {
  const m=existing(db,name);
  fields(body,['provider','upstream_model','enabled','options']);
  if (typeof body.enabled!=='boolean') fail('请选择启用状态');
  if (!body.enabled && Object.keys(body).length===1) {
    run(db,'UPDATE ai_models SET enabled=0 WHERE id=?',[m.id]);
    return existing(db,name);
  }
  const provider=body.provider??m.provider;
  const upstream=body.upstream_model??m.upstream_model;
  if(!isValidCatalogModelId(upstream) || (provider!==m.provider&&!body.upstream_model)) fail('请明确指定上游模型');
  const p=getProviderState(db,provider);
  const opts=body.options===undefined?parseJson(m.options_json,{}):body.options;
  fields(opts,Object.keys(validators[name]));
  for(const [key,value] of Object.entries(opts)) if(!validators[name][key](value))fail('模型参数无效，请核对 '+key);
  const isChat=m.modality==='chat';
  if (m.modality==='realtime') {
    if(!customProvider(provider)||p.protocol!=='openai')fail('语音对话需要支持音频输入输出的 OpenAI 兼容连接');
  } else if (!isChat && p.protocol!=='ark')fail('图片、视频、播客及配音需要方舟兼容连接');
  if (body.enabled) {
    if(!p.enabled || !p.apiKey || p.keyError)fail('请先启用连接并保存有效凭据','provider_not_configured');
    if(!isChat&&!integer(m.price_per_call,1,1000000))fail('请先在积分计费中设置有效单价','price_required');
  }
  if(isChat){
    const catalog=parseJson(p.available_models_json,[]);
    const entry=(Array.isArray(catalog) && catalog.find(v=>v?.id===upstream)) || {id:upstream};
    if(chatModelCompatibility(entry)==='incompatible')fail('所选模型不支持对话');
    if(opts.vision && visionModelCompatibility(entry)==='incompatible')fail('该模型不支持图片输入');
  }
  run(db,'UPDATE ai_models SET provider=?,base_url=?,upstream_model=?,enabled=?,options_json=? WHERE id=?',
    [provider,p.base_url,upstream,Number(body.enabled),JSON.stringify(opts),m.id]);
  if(isChat){
    run(db,"UPDATE ai_providers SET default_model='kaka-chat',upstream_model=?,model_mapping_json=json_set(CASE WHEN json_valid(model_mapping_json) THEN model_mapping_json ELSE '{}' END,'$.kaka-chat',?) WHERE provider=?",[upstream,upstream,provider]);
    run(db,"INSERT INTO platform_settings(key,value_json,updated_at) VALUES('ai.provider',?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at",[JSON.stringify(provider),now()]);
  }
  return existing(db,name);
}
function saveConnection(db,id,b) {
  fields(b,['label','protocol','base_url','api_key','clear_key','enabled','confirm_shared_provider_change']);
  if(!isValidProvider(id)&&!customProvider(id))fail('连接标识不合法','invalid_provider');
  const old=row(db,'SELECT * FROM ai_providers WHERE provider=?',[id]);
  const protocol=b.protocol??old?.protocol??(id==='doubao'?'ark':'openai');
  if(!['ark','openai'].includes(protocol)||id==='doubao'&&protocol!=='ark'||id==='deepseek'&&protocol!=='openai'||old?.protocol&&old.protocol!==protocol)fail('已创建的连接不能更改协议，请添加独立连接');
  const label=b.label??old?.label??(id==='doubao'?'豆包':id==='deepseek'?'DeepSeek':'');
  if(!shortText(label)||typeof b.enabled!=='boolean'||b.clear_key!==undefined&&typeof b.clear_key!=='boolean')fail('请核对供应商名称和启用状态');
  const base=normalizeBaseUrl(b.base_url??old?.base_url);
  if(b.api_key!==undefined&&typeof b.api_key!=='string')fail('密钥格式不合法');
  const supplied=b.api_key?.trim();
  if(supplied&&b.clear_key)fail('不能同时更换与清除密钥');
  const addressChanged=old&&old.base_url!==base;
  if(!old||addressChanged||supplied||b.enabled)approvedConnection(base,id);
  if(addressChanged&&old.api_key_enc&&!supplied&&!b.clear_key)fail('更改地址须重新填写密钥或清除旧密钥','api_key_required');
  const key=supplied?validateApiKey(supplied):null;
  const enc=key?encryptSecret(key):b.clear_key?null:old?.api_key_enc??null;
  const last=key?key.slice(-4):b.clear_key?null:old?.key_last4??null;
  if(b.enabled&&!enc)fail('启用连接前须保存密钥','api_key_required');
  const changed=!!(addressChanged||key||b.clear_key);
  const related=rows(db,"SELECT name FROM ai_models WHERE provider=? AND (enabled=1 OR COALESCE(upstream_model,'')<>'')",[id]);
  if(old && (changed || Boolean(old.enabled)!==b.enabled) && related.length && b.confirm_shared_provider_change!==true)
    throw new HttpError(409,'请确认共用此连接的模型受到的影响','shared_provider_change_requires_confirmation');
  run(db,`INSERT INTO ai_providers(provider,label,protocol,base_url,api_key_enc,key_last4,enabled,upstream_model,updated_at)
    VALUES (?,?,?,?,?,?,?,NULL,?) ON CONFLICT(provider) DO UPDATE SET label=excluded.label,protocol=excluded.protocol,
    base_url=excluded.base_url,api_key_enc=excluded.api_key_enc,key_last4=excluded.key_last4,enabled=excluded.enabled,updated_at=excluded.updated_at`,
    [id,label.trim(),protocol,base,enc,last,Number(b.enabled),now()]);
  if(changed)run(db,"UPDATE ai_providers SET available_models_json='[]',last_test_status='untested',last_tested_at=NULL,last_test_message=NULL WHERE provider=?",[id]);
  if(addressChanged)run(db,'UPDATE ai_models SET base_url=? WHERE provider=?',[base,id]);
  // Configuring a key for the first time must not activate dormant seed bindings.
  if(!b.enabled || !old?.enabled || !old.api_key_enc)run(db,'UPDATE ai_models SET enabled=0 WHERE provider=?',[id]);
  return publicProviderConfig(db);
}
export function registerCapabilities(app,db){
  // A production bootstrap can have no seed data. Preserve any existing row, even a disabled one.
  for(const [name,[kind,provider,price]] of Object.entries(definitions)){
    run(db,`INSERT OR IGNORE INTO ai_models(name,provider,modality,enabled,is_default,input_price,output_price,price_per_call,base_url)
      VALUES(?,?,?,0,?,?,?,?,(SELECT base_url FROM ai_providers WHERE provider=?))`,
      [name,provider,kind,Number(kind==='chat'),kind==='chat'?1:0,kind==='chat'?2:0,price,provider]);
  }
  const ai=guard(db,['platform_admin'],'ai.manage');
  const billing=guard(db,['platform_admin'],'billing.manage');
  app.get('/api/admin/ai-capabilities',{preHandler:ai},async()=>{
    const names=Object.keys(definitions);
    return {data:rows(db,'SELECT * FROM ai_models WHERE name IN ('+names.map(()=>'?').join(',')+')',names)};
  });
  const route=(path,handler,action,preHandler)=>app.put('/api/admin/'+path,{preHandler,logLevel:'silent',bodyLimit:8192},async req=>{
    const id=req.params.name??req.params.provider;
    const write=()=>handler(db,id,req.body);
    const data=id==='kaka-asr'&&handler===savePrice?write():tx(db,write);
    auditAction(db,req,{action,target_type:handler===saveConnection?'provider':'model',target_id:id});
    return {data};
  });
  route('ai-capabilities/:name',saveBinding,'ai.model.update',ai);
  route('ai-capabilities/:name/price',savePrice,'ai.price.update',billing);
  route('ai-connections/:provider',saveConnection,'ai.provider.update',ai);
}
