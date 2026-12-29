// Reserved code-slot configuration is independent of the legacy four-slot flow.
// Only the actual provider connection (Key/Base URL) is shared by provider.
export const CODE_MODEL='kaka-code';
export const VISION_MODEL='kaka-vision';
const INDEPENDENT_SLOTS={
 [CODE_MODEL]:'code',[VISION_MODEL]:'vision',
};
export const INDEPENDENT_MODEL_NAMES=Object.freeze(Object.keys(INDEPENDENT_SLOTS));
export const CODE_PROVIDER_OPTIONS=[{value:'deepseek',label:'DeepSeek'},{value:'doubao',label:'豆包'}];
const DEFAULTS={deepseek:'https://api.deepseek.com',doubao:'https://ark.cn-beijing.volces.com/api/v3'};
const list=value=>Array.isArray(value)?value:[];
const bool=value=>value===true||value===1||value==='1';
const validProvider=p=>Object.hasOwn(DEFAULTS,p);
const modelId=s=>typeof s==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(s);
export function codeProfile(config,provider){
 return list(config?.providers).find(p=>p?.provider===provider)||(config?.provider===provider?config:null);
}
function independentModel(config,name){return list(config?.independent_models).find(m=>m?.name===name&&m.modality===INDEPENDENT_SLOTS[name])||null;}
export function independentModelRow(models,config,name){
 return list(models).find(m=>m?.name===name&&m.modality===INDEPENDENT_SLOTS[name])||independentModel(config,name);
}
export function codeModelRow(models,config){return independentModelRow(models,config,CODE_MODEL);}
export function codeModelStatus(model,config){return independentModelStatus(model,config,CODE_MODEL);}
export function independentModelStatus(model,config,name){
 if(!model)return {label:'独立模型槽未读取',tone:'gray'};
 const enabled=bool(model.enabled),id=String(model.upstream_model||'').trim();
 if(!id)return enabled?{label:'配置异常 · 未绑定真实模型',tone:'amber'}:{label:'未配置 · 已停用',tone:'gray'};
 if(!enabled)return {label:'已绑定 · 已停用',tone:'gray'};
 const independent=independentModel(config,name),profile=codeProfile(config,model.provider);
 const consistent=independent&&String(independent.id)===String(model.id)&&independent.provider===model.provider&&independent.upstream_model===model.upstream_model&&bool(independent.enabled);
 if(consistent&&independent.ready===true&&independent.key_configured!==false&&!independent.key_error)return {label:'已启用 · 配置就绪',tone:'green'};
 if(independent?.key_error||profile?.key_error)return {label:'凭据待修复 · 不可用',tone:'amber'};
 if(consistent&&independent.key_configured===false||profile&&profile.key_configured===false)return {label:'待配置 API Key · 不可用',tone:'amber'};
 if(consistent&&independent.ready===false)return {label:'已启用 · 配置未就绪',tone:'amber'};
 return {label:'已启用 · 就绪状态待确认',tone:'amber'};
}
const modelText=value=>typeof value==='string'?value.toLowerCase():'';
function blockedModel(id,entry){
 const lower=modelText(id),task=[entry?.domain,entry?.task_type,entry?.type].map(modelText).join(' ').replace(/[_-]+/g,' ');
 const outputs=list(entry?.output_modalities).map(modelText);
 if(['image','video','audio','embedding','asr','rerank','speech'].includes(entry?.capability))return true;
 if(outputs.some(v=>/(image|video|audio|speech|mask)/.test(v))||outputs.length&&!outputs.some(v=>v==='text'||v==='string'))return true;
 if(/(?:embedding|embed|rerank|moderation|(?:^|[-_/:\s])asr(?:$|[-_/:\s]))/.test(lower+' '+task))return true;
 if(/(?:seedream|seededit|seedance|seed[-_]?audio|dall.?e|stable.?diffusion|cosyvoice|(?:^|[-_/])(tts|voice|speech|audio|video|image)(?:$|[-_/])|image[-_]?gen|video[-_]?gen)/.test(lower))return true;
 return /(?:image generation|image editing|video generation|audio generation|speech synthesis|text to (image|video|speech)|image to video|(^|\s)(t2v|i2v|tts)(\s|$))/.test(task);
}
export function codeCandidateKind(id,catalog){
 if(!modelId(id))return 'invalid';
 const entry=list(catalog).find(m=>m?.id===id);
 if(blockedModel(id,entry))return 'blocked';
 if(entry?.capability==='chat')return 'chat';
 return 'unknown';
}
export function codeCandidateOptions(catalog){
 const seen=new Set(),out=[];
 for(const entry of list(catalog)){
   const id=entry?.id;if(seen.has(id)||codeCandidateKind(id,catalog)!=='chat')continue;
   seen.add(id);out.push({value:id,label:id});
 }
 return out;
}
export function initialCodeForm(model,config){return initialIndependentForm(model,config,'deepseek',codeCandidateOptions);}
export function initialIndependentForm(model,config,defaultProvider,candidateOptions){
 const provider=validProvider(model?.provider)?model.provider:defaultProvider,profile=codeProfile(config,provider);
 const upstream_model=String(model?.upstream_model||'').trim(),catalog=list(profile?.model_catalog);
 return {provider,base_url:profile?.base_url||model?.base_url||DEFAULTS[provider],api_key:'',upstream_model,catalog,catalogDiscovered:false,
   manual:Boolean(upstream_model&&!candidateOptions(catalog).some(x=>x.value===upstream_model)),confirmCompatible:false,confirmShared:false,
   enabled:bool(model?.enabled)&&Boolean(upstream_model),input_price:model?.input_price??2,output_price:model?.output_price??3};
}
export function changeCodeProvider(form,provider,config){
 if(!validProvider(provider)||provider===form.provider)return form;
 const p=codeProfile(config,provider);
 return {...form,provider,base_url:p?.base_url||DEFAULTS[provider],api_key:'',upstream_model:'',catalog:list(p?.model_catalog),catalogDiscovered:false,manual:false,confirmCompatible:false,confirmShared:false,enabled:false};
}
function baseValue(value){
 const raw=String(value||'').trim().replace(/\/+$/,'');
 let url;try{url=new URL(raw);}catch{return null;}
 if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.search||url.hash||raw.length>280)return null;
 return raw;
}
function boundOtherModels(models,config,provider,editingName){
 // Include the server's independent inventory even when a paginated generic
 // model listing does not contain one of the reserved slots.
 const named=INDEPENDENT_MODEL_NAMES.map(name=>independentModelRow(models,config,name)).filter(Boolean);
 return [...list(models),...named].filter(m=>m?.name!==editingName&&m?.provider===provider&&String(m?.upstream_model||'').trim()).map(m=>String(m.name||'模型'));
}
export function sharedProviderChange(form,config,models,editingName=CODE_MODEL){
 const profile=codeProfile(config,form.provider);
 const affected=[...new Set(boundOtherModels(models,config,form.provider,editingName))];
 const urlChanged=Boolean(profile?.base_url&&baseValue(form.base_url)!==baseValue(profile.base_url));
 const keyChanged=Boolean(String(form.api_key||'').trim());
 return {affected,urlChanged,keyChanged,requires:Boolean((affected.length&&(urlChanged||keyChanged))||(profile?.key_configured&&(urlChanged||keyChanged)))};
}
export function legacySharedIndependentChanges(form,config,models){
 const profile=codeProfile(config,form?.provider);
 const changed=String(form?.api_key||'').trim()||form?.clear_key||profile?.base_url&&baseValue(form?.base_url)!==baseValue(profile.base_url)||profile&&!bool(profile.enabled);
 if(!changed)return [];
 return INDEPENDENT_MODEL_NAMES.filter(name=>{const m=independentModelRow(models,config,name);return m?.upstream_model&&m.provider===form?.provider;});
}
export function legacyChangesSharedCode(form,config,models){return legacySharedIndependentChanges(form,config,models).includes(CODE_MODEL);}
function price(value,label){
 if(value===''||value===null||value===undefined||!Number.isFinite(Number(value))||Number(value)<0||Number(value)>1000000)throw new Error(label+'单价必须是 0–1000000 的有限数字。');
 return Number(value);
}
const CODE_SPEC={name:CODE_MODEL,modality:'code',label:'代码模型',candidateKind:codeCandidateKind,confirmedField:'code_compatibility_confirmed',confirmField:'confirm_chat_compatible',
 blockedError:'不支持媒体、语音/ASR、Embedding 或其他非对话能力模型。',compatibilityError:'未识别的模型必须确认 Chat-compatible（OpenAI Chat Completions 兼容）。'};
export function buildCodeBinding(args){return buildIndependentBinding(args,CODE_SPEC);}
export function buildIndependentBinding({model,config,models,form,serverConflict=false,serverCompatibilityRequired=false},spec){
 if(model?.name!==spec.name||model.modality!==spec.modality||!validProvider(form.provider))throw new Error('请先读取有效的独立'+spec.label+'槽。');
 const base_url=baseValue(form.base_url);if(!base_url)throw new Error('请填写有效的 HTTP(S) Base URL（不能含凭据、查询参数或锚点）。');
 const api_key=String(form.api_key||'').trim(),profile=codeProfile(config,form.provider);
 if(api_key&&(api_key.length<8||api_key.length>256||!/^[\x21-\x7e]+$/.test(api_key)))throw new Error('API Key 应为 8–256 位可见字符，不能含空格。');
 const upstream_model=String(form.upstream_model||'').trim();
 if((form.enabled||model.upstream_model&&form.provider!==model.provider)&&!upstream_model)throw new Error('启用或更换'+spec.label+'供应商前，请明确选择实际调用模型。');
 if(form.enabled&&!api_key&&(!profile?.key_configured||profile?.key_error))throw new Error('启用'+spec.label+'前，请配置可用的供应商 API Key。');
 const kind=upstream_model?spec.candidateKind(upstream_model,form.catalog):null;
 if(kind==='invalid')throw new Error('真实模型标识格式不正确。');
 if(kind==='blocked')throw new Error(spec.blockedError);
 const unchanged=form.provider===model.provider&&upstream_model===String(model.upstream_model||'').trim();
 const alreadyConfirmed=unchanged&&(model[spec.confirmedField]===undefined||bool(model[spec.confirmedField]));
 const needsCompatibility=serverCompatibilityRequired||kind==='unknown'&&!alreadyConfirmed;
 if(needsCompatibility&&!form.confirmCompatible)throw new Error(spec.compatibilityError);
 const shared=sharedProviderChange(form,config,models,spec.name);
 if(shared.urlChanged&&profile?.key_configured&&!api_key)throw new Error('修改已配置 Key 的 Base URL 时，必须重新明确填写 API Key。');
 if((shared.requires||serverConflict)&&!form.confirmShared)throw new Error('请明确确认修改该供应商的共用连接，其他使用它的模型可能受到影响。');
 const body={provider:form.provider,base_url,upstream_model,enabled:Boolean(form.enabled),input_price:price(form.input_price,'输入'),output_price:price(form.output_price,'输出'),auto_fill:false};
 if(api_key)body.api_key=api_key;
 if(needsCompatibility&&form.confirmCompatible)body[spec.confirmField]=true;
 if((shared.requires||serverConflict)&&form.confirmShared)body.confirm_shared_provider_change=true;
 // A directory from persisted profile is only a choice hint. Send new metadata
 // only after the user explicitly discovered it against this very connection.
 if(form.catalogDiscovered)body.model_catalog=list(form.catalog);
 return body;
}
export function redactCodeError(error,apiKey=''){
 let message=typeof error==='string'?error:error?.message||'操作未完成，请重试。';
 const key=String(apiKey||'').trim();if(key)message=message.split(key).join('[密钥已隐藏]');
 return message.slice(0,1000);
}
