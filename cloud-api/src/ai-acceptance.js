// Deliberately offline acceptance planning: no provider request, credential
// disclosure, reservation, account creation, settlement, or recorded proof.
import {row,parseJson} from './db.js';import {HttpError} from './crud.js';import {orgServiceError} from './org-service-window.js';import {isValidCatalogModelId,normalizeCatalog,chatModelCompatibility,visionModelCompatibility} from './ai-provider-catalog.js';
const SLOTS=Object.freeze({'kaka-chat':'chat','kaka-code':'code','kaka-vision':'vision','kaka-image':'image','kaka-video':'video','kaka-voice':'audio','kaka-asr':'asr'});
const CLASSES={chat:'合成短文本',code:'无害 HTML 纯文本练习',vision:'合成几何图片和简短问题',image:'合成几何图形',video:'合成几何短动画',audio:'单句普通中文',asr:'合成语音或音调 WAV'};
const priced=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1000000;
function normalizedHost(s){try{const u=new URL(s);return u.protocol==='https:'&&!u.username&&!u.password&&!u.search&&!u.hash?u.host:null;}catch{return null;}}
function stamp(s){if(!s)return null;const t=Date.parse(s);return Number.isFinite(t)?new Date(t).toISOString():null;}
function configured(db,name,kind){
 const model=row(db,'SELECT * FROM ai_models WHERE name=?',[name]);
 if(kind==='asr'){const c=row(db,'SELECT * FROM asr_config WHERE id=1');const ready=Boolean(c?.enabled&&c?.compatible_confirmed&&c?.api_key_enc&&isValidCatalogModelId(c.upstream_model)&&normalizedHost(c.base_url)&&Number.isSafeInteger(c.price_per_minute)&&c.price_per_minute>0&&c.price_per_minute<=1000000);return {slot:name,modality:kind,configured_shape:ready,enabled:Boolean(c?.enabled),provider:'openai-compatible-asr',upstream_model:ready?c.upstream_model:null,provider_host:ready?normalizedHost(c.base_url):null,stored_directory_test:'not_applicable',last_directory_test_at:null,price_unit:'points_per_minute',price:ready?c.price_per_minute:null};}
 const provider=['deepseek','doubao'].includes(model?.provider)?row(db,'SELECT * FROM ai_providers WHERE provider=?',[model.provider]):null;
 const token=['chat','code','vision'].includes(kind),prices=token?priced(model?.input_price)&&priced(model?.output_price):Number.isSafeInteger(model?.price_per_call)&&model.price_per_call>0&&model.price_per_call<=1000000;
 const candidate=normalizeCatalog(parseJson(provider?.available_models_json,[])).find(x=>x.id===model?.upstream_model)||{id:model?.upstream_model};const evidence=kind==='vision'?visionModelCompatibility(candidate):kind==='code'?chatModelCompatibility(candidate):'compatible';const compatible=evidence==='compatible'||evidence==='unknown'&&Number(model?.[kind+'_compatibility_confirmed'])===1;
 const legacy=['chat','image','video','audio'].includes(kind),selected=parseJson(row(db,"SELECT value_json FROM platform_settings WHERE key='ai.provider'")?.value_json,'deepseek'),validKind=model?.modality===kind&&(!['image','video','audio'].includes(kind)||model?.provider==='doubao');
 // Shape not credential validity or generation readiness. For automatic
 // compatibility metadata, leave unknown rather than guessing from names.
 const ready=Boolean(provider?.api_key_enc&&normalizedHost(provider.base_url)&&model?.enabled&&validKind&&isValidCatalogModelId(model.upstream_model)&&prices&&(!legacy||provider.enabled)&&(kind!=='chat'||model.provider===selected)&&compatible);
 return {slot:name,modality:kind,configured_shape:ready,enabled:Boolean(model?.enabled),provider:model?.provider==='deepseek'||model?.provider==='doubao'?model.provider:null,upstream_model:isValidCatalogModelId(model?.upstream_model)?model.upstream_model:null,provider_host:normalizedHost(provider?.base_url),stored_directory_test:['ok','error'].includes(provider?.last_test_status)?provider.last_test_status:'untested',last_directory_test_at:stamp(provider?.last_tested_at),price_unit:token?'points_per_1k_tokens':'points_per_call',price:prices?(token?{input:model.input_price,output:model.output_price}:model.price_per_call):null};
}
export function acceptanceSnapshot(db){const models=Object.entries(SLOTS).map(([name,kind])=>configured(db,name,kind));return{mode:'offline_configuration_check',provider_requests:0,actual_supplier_billing_verified:false,actual_generation_verified:false,models};}
const int=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
function bad(){throw new HttpError(400,'请选择合法的独立机构、模型和明确的验收积分上限','invalid_acceptance_plan');}
export function acceptancePlan(db,body){
 if(!body||Object.keys(body).sort().join(',')!=='confirm_plan_only,max_points,org_id,slots'||body.confirm_plan_only!==true||!int(body.org_id,1,Number.MAX_SAFE_INTEGER)||!int(body.max_points,1,1000000)||!Array.isArray(body.slots)||body.slots.length<1||body.slots.length>7||new Set(body.slots).size!==body.slots.length||!body.slots.every(x=>Object.hasOwn(SLOTS,x)))bad();
 const org=row(db,'SELECT * FROM orgs WHERE id=?',[body.org_id]);if(!org)throw new HttpError(404,'机构不存在','org_not_found');
 const active=org.status==='active'&&!orgServiceError(org),balance=Number(org.balance_points)||0;
 const steps=body.slots.map(name=>{const c=configured(db,name,SLOTS[name]);let points=null,assumed=null;if(c.configured_shape){if(c.price_unit==='points_per_1k_tokens'){assumed={input_tokens:1000,output_tokens:256};points=Math.max(1,Math.ceil(c.price.input+c.price.output*.256));}else if(c.price_unit==='points_per_minute'){assumed={seconds:10};points=Math.max(1,Math.ceil(c.price/6));}else{assumed={calls:1};points=c.price;}}return{...c,fixture:CLASSES[c.modality],assumed,estimated_points:points,actual_supplier_cost:null,action:'manual_separate_authorization'};});
 const unknown=steps.some(x=>x.estimated_points===null),total=unknown?null:steps.reduce((n,x)=>n+x.estimated_points,0);
 return{mode:'plan_only',org_id:org.id,org_active:active,balance_points:balance,requested_limit_points:body.max_points,estimated_total_points:total,within_local_estimate:active&&total!==null&&total<=body.max_points&&total<=balance,steps,provider_requests:0,budget_reserved:false,guaranteed_provider_cap:false,actual_supplier_billing_verified:false,actual_generation_verified:false,requires_separate_confirmation:true};
}
